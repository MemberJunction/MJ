/**
 * @fileoverview Production {@link IGraphOverlayStore} implementation backed by MemberJunction
 * entity objects (`MJ: Graph Concepts`, `MJ: Graph Edges`, `MJ: Graph Concept Types`,
 * `MJ: Graph Authority Tiers`, `MJ: Graph Edge Types`) and batched `RunView` queries.
 *
 * Used automatically by {@link GraphStage} when no custom store is injected and `!context.IsTest`.
 *
 * @module @memberjunction/content-pipeline
 */

import { CompositeKey, IMetadataProvider, LogError, LogStatus, RunView, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import {
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GraphEdgeEndpointAllows,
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
} from '@memberjunction/core-entities';
import { IndexByUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    ExistingGraphConceptSeed,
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
import { type ConceptReadabilityMemo, LoadConceptsReadableByItemReaders } from './EntityConceptReadabilityReader.js';
import { LoadGroundingTargetsReadableByEveryContentReader } from './EntityGroundingTargetReader.js';
import type { GraphStageUpsertStatus, IGraphOverlayStore } from './GraphStage.js';

/** Candidate edges checked for an existing row per read. */
const EDGE_EXISTS_BATCH_SIZE = 200; // Two IN lists of this size stay well inside statement limits

/** The columns of `UQ_GraphEdge`: one edge of the graph. */
type GraphEdgeKey = Record<'GraphID' | 'EdgeTypeID' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID', string>;

function edgeSignature(key: GraphEdgeKey): string {
    return JSON.stringify([key.GraphID, key.EdgeTypeID, key.SourceEntityID, key.SourceRecordID, key.TargetEntityID, key.TargetRecordID].map((v) => v.trim().toLowerCase()));
}

/**
 * Strongly-typed entity-backed {@link IGraphOverlayStore} for persisting and loading
 * `MJ: Graph Concepts` and `MJ: Graph Edges` during Content Pipeline `GraphStage` runs.
 */
export class EntityGraphOverlayStore implements IGraphOverlayStore {
    private conceptTypesCache: GraphConceptTypeDescriptor[] | null = null;
    private authorityTiersCache: GraphAuthorityTierDescriptor[] | null = null;
    private edgeTypesByNameCache = new Map<string, string>();
    private edgeTypeMetaCache: Array<{ ID: string; Name: string; IsDirected: boolean }> = [];
    private edgeTypeEndpoints: GraphEdgeEndpointRule[] = [];
    private edgeTypesLoaded = false;
    private conceptIDByNameCache = new Map<string, string>();
    private rejectedEdgeCount = 0;

    /**
     * Synthesized edges this store refused to write because they break the edge-type contract: an
     * edge type with no `MJ: Graph Edge Types` row, an endpoint entity not in metadata, or an endpoint
     * entity the type's `MJ: Graph Edge Type Endpoints` rows do not allow. Each refusal is also logged.
     */
    public get RejectedEdgeCount(): number {
        return this.rejectedEdgeCount;
    }

    public async LoadExistingConcepts(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<MJGraphConceptEntity>(
            {
                EntityName: 'MJ: Graph Concepts',
                // Names, synonyms and status only: these pick and bind candidates (finding 83). The
                // text of the few concepts a section may see is read by FilterConceptsReadableByItemReaders.
                Fields: ['ID', 'Name', 'ConceptType', 'ConceptTypeID', 'Synonyms', 'AuthorityTier', 'AuthorityTierID', 'Status'],
                ExtraFilter: WhereEqual({ GraphID: graphID }),
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!result.Success) {
            // Finding 109: with no list every returned name would look new, so the item is retried instead.
            const message = `EntityGraphOverlayStore.LoadExistingConcepts failed for GraphID '${graphID}': ${result.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }

        const tiers = await this.LoadAuthorityTiers(contextUser, provider);
        const tierNameByID = new Map<string, GraphAuthorityTier>(tiers.map((t) => [t.ID.toLowerCase(), t.Name]));

        const seeds: ExistingGraphConceptSeed[] = [];
        for (const row of result.Results ?? []) {
            const parsedSynonyms = row.Synonyms ? (SafeJSONParse<string[]>(row.Synonyms) ?? []) : [];
            const tierName = (row.AuthorityTierID ? tierNameByID.get(row.AuthorityTierID.toLowerCase()) : undefined) ?? row.AuthorityTier ?? undefined;
            seeds.push({
                ConceptID: row.ID,
                Name: row.Name,
                ConceptType: (row.ConceptType ?? 'Term') as GraphConceptType,
                ConceptTypeID: row.ConceptTypeID,
                Synonyms: Array.isArray(parsedSynonyms) ? parsedSynonyms : [],
                AuthorityTier: tierName,
                AuthorityTierID: row.AuthorityTierID,
                Status: row.Status,
            });
        }
        return seeds;
    }

    /**
     * Of `concepts`, the ones every reader of `contentItemID` may already read (finding 82), with their
     * `Description` and `Specification`. Throws when a read fails (finding 109). See
     * {@link LoadConceptsReadableByItemReaders}.
     */
    public FilterConceptsReadableByItemReaders(
        graphID: string,
        isCanonGraph: boolean,
        contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        memo?: ConceptReadabilityMemo,
    ): Promise<ExistingGraphConceptSeed[]> {
        return LoadConceptsReadableByItemReaders(graphID, isCanonGraph, contentItemID, concepts, contextUser, provider, memo);
    }

    /**
     * The `MJ: Graph Types` row of the graph, with its overlay defaults. Returns `null` when the graph
     * or its type cannot be read. Two plain reads rather than one subquery, so the filter stays
     * dialect-neutral.
     */
    public async LoadGraphType(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphTypeDescriptor | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const graphResult = await rv.RunView<MJGraphEntity>(
            { EntityName: 'MJ: Graphs', Fields: ['ID', 'GraphTypeID'], ExtraFilter: WhereEqual({ ID: graphID }), ResultType: 'simple', MaxRows: 1 },
            contextUser,
        );
        const graphTypeID = graphResult.Success ? graphResult.Results?.[0]?.GraphTypeID : undefined;
        if (!graphTypeID) {
            LogError(`EntityGraphOverlayStore.LoadGraphType: graph '${graphID}' could not be read: ${graphResult.ErrorMessage ?? 'not found'}`);
            return null;
        }
        const typeResult = await rv.RunView<MJGraphTypeEntity>(
            { EntityName: 'MJ: Graph Types', ExtraFilter: WhereEqual({ ID: graphTypeID }), ResultType: 'simple', MaxRows: 1 },
            contextUser,
        );
        const row = typeResult.Success ? typeResult.Results?.[0] : undefined;
        if (!row) {
            LogError(`EntityGraphOverlayStore.LoadGraphType: graph type '${graphTypeID}' could not be read: ${typeResult.ErrorMessage ?? 'not found'}`);
            return null;
        }
        return {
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
            LogError(`EntityGraphOverlayStore.LoadConceptTypes failed: ${result.ErrorMessage}`);
            return [];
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
            LogError(`EntityGraphOverlayStore.LoadAuthorityTiers failed: ${result.ErrorMessage}`);
            return [];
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
     * The grounding targets every reader of content may see (finding 105); see
     * {@link LoadGroundingTargetsReadableByEveryContentReader}. Throws when a read fails.
     */
    public LoadGroundingTargets(
        groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SchemaGroundingTarget[]> {
        return LoadGroundingTargetsReadableByEveryContentReader(groundingMode, contextUser, provider);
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
            this.conceptIDByNameCache.set(`${graphID.toLowerCase()}::${entity.Name.trim().toLowerCase()}`, entity.ID);
            return entity.ID;
        }

        entity.NewRecord();
        entity.GraphID = graphID;
        entity.Status = status;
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

        const saved = await this.saveEntityUnderPipelinePolicy(entity, 'MJ: Graph Concepts', contextUser);
        if (!saved) {
            throw new Error(
                `Failed to save MJ: Graph Concepts '${concept.Name}': ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }

        this.conceptIDByNameCache.set(`${graphID.toLowerCase()}::${entity.Name.trim().toLowerCase()}`, entity.ID);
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
        await this.ensureEdgeTypesLoaded(graphID, contextUser, provider);
        const candidates: Array<{ Edge: SynthesizedGraphEdge; Key: GraphEdgeKey }> = [];
        for (const edge of edges) {
            const contract = this.checkEdgeContract(edge, provider);
            if (typeof contract === 'string') {
                this.rejectEdge(edge, contract);
                continue;
            }
            const sourceRecordID = this.resolveEndpointRecordID(graphID, edge.SourceRecordID);
            const targetRecordID = this.resolveEndpointRecordID(graphID, edge.TargetRecordID);
            if (!sourceRecordID || !targetRecordID) {
                continue;
            }
            candidates.push({
                Edge: edge,
                Key: { GraphID: graphID, EdgeTypeID: contract.EdgeTypeID, SourceEntityID: contract.SourceEntityID, SourceRecordID: sourceRecordID, TargetEntityID: contract.TargetEntityID, TargetRecordID: targetRecordID },
            });
        }
        // Finding 114: one read for every candidate edge, instead of one per edge.
        const existing = await this.loadExistingEdgeSignatures(graphID, candidates.map((c) => c.Key), contextUser, provider);
        let savedCount = 0;
        for (const { Edge: edge, Key: edgeKey } of candidates) {
            const signature = edgeSignature(edgeKey);
            if (existing === null || existing.has(signature)) {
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
            edgeEntity.Status = edge.EdgeTypeName === 'Contradicts' ? 'Proposed' : status;
            edgeEntity.Description = edge.Description;
            edgeEntity.Attributes = edge.Attributes ? JSON.stringify(edge.Attributes) : null;

            if (await this.saveEntityUnderPipelinePolicy(edgeEntity, 'MJ: Graph Edges', contextUser)) {
                savedCount++;
            } else {
                LogError(
                    `EntityGraphOverlayStore.UpsertEdges failed to save '${edge.EdgeTypeName}' edge: ${edgeEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }

        return savedCount;
    }

    /**
     * Signatures of the edges among `keys` the graph already has (the columns of `UQ_GraphEdge`), read in
     * one query per batch of endpoints. `null` when a read fails: nothing is then written on a guess, and
     * the failure is logged.
     */
    private async loadExistingEdgeSignatures(
        graphID: string,
        keys: readonly GraphEdgeKey[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Set<string> | null> {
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
                LogError(`EntityGraphOverlayStore: could not check for existing edges, not writing them: ${res.ErrorMessage}`);
                return null;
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
        edge: SynthesizedGraphEdge,
        provider: IMetadataProvider,
    ): { EdgeTypeID: string; SourceEntityID: string; TargetEntityID: string } | string {
        const edgeTypeID = this.resolveEdgeTypeID(edge.EdgeTypeName);
        if (!edgeTypeID) {
            return `edge type '${edge.EdgeTypeName}' has no MJ: Graph Edge Types row`;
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
        this.rejectedEdgeCount++;
        LogStatus(
            `EntityGraphOverlayStore: not writing '${edge.EdgeTypeName}' edge ` +
                `${edge.SourceEntityName} '${edge.SourceRecordID}' -> ${edge.TargetEntityName} '${edge.TargetRecordID}': ${reason}.`,
        );
    }

    /**
     * Saves a newly synthesized graph concept or edge inside {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION},
     * bound to the run's user and the single target entity (`'MJ: Graph Concepts'` or `'MJ: Graph Edges'`).
     * The row's `Approved` status comes from the content source's `GraphOverlay` policy rather than the
     * triggering user's own `Graph: Approve Edges` grant. Client CRUD boundaries mask this scope, and
     * entity-server validation rejects anything except newly created policy-approved rows.
     */
    private saveEntityUnderPipelinePolicy(
        entity: MJGraphConceptEntity | MJGraphEdgeEntity,
        entityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges',
        contextUser: UserInfo,
    ): Promise<boolean> {
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [entityName],
                userId: contextUser.ID,
            },
            () => entity.Save(),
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

    /** Load `MJ: Graph Edge Types` and `MJ: Graph Edge Type Endpoints` rules for validation and prompt hints. */
    public async LoadEdgeTypeRules(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphExtractionEdgeTypeRule[]> {
        await this.ensureEdgeTypesLoaded(graphID, contextUser, provider);
        const rules: GraphExtractionEdgeTypeRule[] = [];
        for (const meta of this.edgeTypeMetaCache) {
            const allowedSources = this.collectAllowedEndpointNames(meta.ID, 'Source', provider);
            const allowedTargets = this.collectAllowedEndpointNames(meta.ID, 'Target', provider);
            rules.push({
                EdgeTypeName: meta.Name,
                IsDirected: meta.IsDirected,
                AllowedSources: allowedSources,
                AllowedTargets: allowedTargets,
            });
        }
        return rules;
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

        let entity: MJContentItemAttributeEntity;
        if (existingRes.Success && Array.isArray(existingRes.Results) && existingRes.Results.length > 0) {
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
            LogError(
                `EntityGraphOverlayStore.SaveExtractionSectionHashes failed for ContentItem '${contentItemID}': ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    private async ensureEdgeTypesLoaded(
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (this.edgeTypesLoaded) {
            return;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const [types, endpoints] = await rv.RunViews(
            [
                { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name', 'GraphID', 'IsDirected'], ResultType: 'simple' },
                { EntityName: 'MJ: Graph Edge Type Endpoints', Fields: ['EdgeTypeID', 'Side', 'EntityID'], ResultType: 'simple' },
            ],
            contextUser,
        );
        if (!types?.Success) {
            // With no edge types every edge is refused as unknown; log it and try again on the next call.
            LogError(`EntityGraphOverlayStore.ensureEdgeTypesLoaded failed: ${types?.ErrorMessage || 'no result'}`);
            return;
        }
        this.edgeTypeMetaCache = [];
        for (const row of (types.Results ?? []) as Array<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected'>>) {
            if (!row.GraphID || UUIDsEqual(row.GraphID, graphID)) {
                this.edgeTypesByNameCache.set(NormalizeGraphEdgeTypeName(row.Name), row.ID);
                this.edgeTypeMetaCache.push({
                    ID: row.ID,
                    Name: row.Name,
                    IsDirected: row.IsDirected !== false,
                });
            }
        }
        if (!endpoints?.Success) {
            // Edges are then checked by type only here; MJGraphEdgeEntityServer still refuses one that
            // breaks its endpoint rows when it is saved. Try the endpoint rows again on the next call.
            LogError(`EntityGraphOverlayStore.ensureEdgeTypesLoaded could not read MJ: Graph Edge Type Endpoints: ${endpoints?.ErrorMessage || 'no result'}`);
            return;
        }
        this.edgeTypeEndpoints = (endpoints.Results ?? []) as GraphEdgeEndpointRule[];
        this.edgeTypesLoaded = true;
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

    private resolveEdgeTypeID(edgeTypeName: string): string | null {
        return this.edgeTypesByNameCache.get(NormalizeGraphEdgeTypeName(edgeTypeName)) ?? null;
    }

    private resolveEndpointRecordID(graphID: string, rawID: string): string | null {
        if (!rawID.startsWith('concept:')) {
            return rawID;
        }
        const conceptName = rawID.slice('concept:'.length).trim().toLowerCase();
        return this.conceptIDByNameCache.get(`${graphID.toLowerCase()}::${conceptName}`) ?? null;
    }
}

function buildGraphHashAttributeName(graphID: string): string {
    return `GraphHash:${graphID.trim().toLowerCase()}`;
}
