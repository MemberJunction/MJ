/**
 * @fileoverview Generalized server-side user-scoped graph operations inside MJ's single
 * Graph Engine (`@memberjunction/core-entities-server`).
 *
 * A user's personal graph is simply a user-scoped `MJ: Graphs` record
 * (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`, `LoadMode = 'OnDemand'`).
 * This service centralizes provisioning, dynamic contributor derived-edge-provider
 * attachment, concept/edge upserts, concept search, and structured provenance retraction
 * so `CoreActions`, `inbox-server`, `meeting-providers` / Notetaker, and all future apps
 * delegate to one canonical engine with zero duplication and zero extra packages/tables.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    BaseGraphEdgeProvider,
    EvaluateStructuredEdgeProvenanceRemoval,
    ExtractAllProvenanceAccountIds,
    GraphContributorRegistry,
    GraphEngine,
    InboxEntityLinkEdgeProvider,
    IsPersonalGraphOwner,
    IsPersonalUserGraph,
    PERSONAL_GRAPH_NAME_PREFIX,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    PERSONAL_GRAPH_TYPE_NAME,
    ResolveUsersEntityID,
    type GraphContributorDerivedEdgeProviderSpec,
    type GraphNodeRef,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeProviderEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { BaseSingleton, EscapeSQLString, MJGlobal, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_TYPES_ENTITY = 'MJ: Graph Types';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';
const GRAPH_EDGE_PROVIDERS_ENTITY = 'MJ: Graph Edge Providers';

const CONCEPT_SEARCH_PAGE_SIZE = 250; // Paginated sweep size to exhaust matching user concepts before relevance ranking
const MAX_CONCEPT_SEARCH_TERMS = 6; // Caps tokenized keyword fan-out to keep SQL LIKE predicate selective
const MIN_CONCEPT_SEARCH_TERM_LEN = 3; // Ignores 1-2 character noise tokens during lexical concept lookup
const MAX_CONCEPT_SEARCH_SEEDS = 5; // Top-K concept seeds fed into bounded subgraph traversal
const DEFAULT_CONCEPT_TYPE_FETCH_ROWS = 50; // Upper bound when resolving an active MJ: Graph Concept Types row

/** Options for {@link UpsertUserGraphConcept}. */
export interface UpsertUserGraphConceptInput {
    readonly Name: string;
    readonly Description?: string | null;
    readonly ConceptTypeName?: string | null;
    readonly Specification?: string | null;
    readonly Synonyms?: string | null;
    readonly Status?: MJGraphConceptEntity['Status'];
    readonly Origin?: MJGraphConceptEntity['Origin'];
}

/** Result of {@link UpsertUserGraphConcept}. */
export interface UpsertUserGraphConceptResult {
    readonly ConceptID: string | null;
    readonly Created?: boolean;
    readonly ErrorMessage?: string;
}

/** Options for {@link UpsertUserGraphOutboundEdge}. */
export interface UpsertUserGraphOutboundEdgeInput {
    readonly SourceEntityName?: string | null;
    readonly SourceRecordID?: string | null;
    readonly SourceConceptID?: string | null;
    readonly TargetEntityName: string;
    readonly TargetRecordID: string;
    readonly EdgeTypeName: string;
    readonly Description?: string | null;
    readonly Weight?: number;
    readonly Confidence?: number | null;
    readonly Origin?: MJGraphEdgeEntity['Origin'];
    readonly Status?: MJGraphEdgeEntity['Status'];
    readonly Attributes?: Record<string, unknown> | string | null;
    /** When true, updates an existing edge matching the unique `(GraphID, EdgeTypeID, Source, Target)` key. */
    readonly UpsertExisting?: boolean;
}

/** Result of {@link UpsertUserGraphOutboundEdge}. */
export interface UpsertUserGraphOutboundEdgeResult {
    readonly EdgeID: string | null;
    readonly Created?: boolean;
    readonly ErrorMessage?: string;
}

/** Live access verification outcome passed by app-specific retraction callers (fail-safe on indeterminate). */
export interface ProvenanceLiveAccessVerdict {
    readonly Allowed: boolean;
    readonly Indeterminate?: boolean;
    readonly Reason?: string;
}

/** Input options for {@link RetractUserGraphProvenance}. */
export interface RetractUserGraphProvenanceInput {
    readonly SourceEntityID?: string | null;
    readonly SourceRecordID?: string | null;
    readonly RevokedAccountID?: string | null;
    readonly RevokedGraphID?: string | null;
    readonly ReconcileLiveAccess?: boolean;
    /** Optional app callback checking live target-record visibility (e.g., RLS/FLS check). */
    readonly VerifyLiveTargetAccess?: (
        targetEntityId: string,
        targetRecordId: string,
    ) => Promise<ProvenanceLiveAccessVerdict>;
    /** Optional app callback checking whether a batch of referenced account IDs remain accessible. */
    readonly VerifyAccountAccessBatch?: (
        accountIds: readonly string[],
    ) => Promise<{ Success: boolean; AllowedAccountIDs: UUIDSet; ErrorMessage?: string }>;
}

/** Outcome of {@link RetractUserGraphProvenance}. */
export interface RetractUserGraphProvenanceResult {
    readonly RetractedCount: number;
    readonly Success: boolean;
    readonly ErrorMessage?: string;
}

/**
 * Generalized server service managing user-scoped `MJ: Graphs` partitions
 * (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`).
 */
export class UserScopedGraphService extends BaseSingleton<UserScopedGraphService> {
    private engineRefreshInFlight: Promise<void> | null = null;
    private engineRefreshRequestedGen = 0;
    private engineRefreshCompletedGen = 0;

    public constructor() {
        super();
    }

    public static get Instance(): UserScopedGraphService {
        return UserScopedGraphService.getInstance<UserScopedGraphService>();
    }

    /**
     * Resolves `user`'s active user-scoped graph (`ScopeEntityID = 'MJ: Users'`,
     * `ScopeRecordID = user.ID`) via live RLS-checked `RunView` as `user`.
     */
    public async ResolveUserGraphForUser(
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<MJGraphEntity | null> {
        const usersEntityId = ResolveUsersEntityID(provider);
        if (!usersEntityId || !user?.ID) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJGraphEntity>(
            {
                EntityName: GRAPHS_ENTITY,
                ExtraFilter:
                    `ScopeEntityID = '${EscapeSQLString(usersEntityId)}' AND ` +
                    `LOWER(ScopeRecordID) = LOWER('${EscapeSQLString(user.ID)}') AND Status = 'Active'`,
                OrderBy: '__mj_CreatedAt ASC',
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return null;
        }
        return (
            res.Results.find((g) => IsPersonalUserGraph(g, provider) && IsPersonalGraphOwner(g, user, provider)) ??
            null
        );
    }

    /**
     * Resolves or provisions `user`'s user-scoped graph (`LoadMode = 'OnDemand'`, strictly scoped to
     * `MJ: Users` / `user.ID`) and attaches every registered contributor derived edge provider.
     */
    public async EnsureUserGraphForUser(
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{ Graph: MJGraphEntity | null; ErrorMessage?: string }> {
        const existing = await this.ResolveUserGraphForUser(provider, user);
        if (existing) {
            const attached = await this.EnsureEdgeProvidersReady(provider, user, existing.ID, true);
            if (!attached.Ok) {
                return {
                    Graph: null,
                    ErrorMessage: attached.ErrorMessage ?? 'Failed ensuring active user graph edge provider registration.',
                };
            }
            return { Graph: existing };
        }

        const created = await this.createUserScopedGraph(provider, user);
        if (!created.Graph) {
            return created;
        }
        const attached = await this.EnsureEdgeProvidersReady(provider, user, created.Graph.ID, true);
        if (!attached.Ok) {
            return {
                Graph: null,
                ErrorMessage:
                    attached.ErrorMessage ??
                    'User graph created, but failed to attach active derived edge providers.',
            };
        }
        return { Graph: created.Graph };
    }

    /**
     * Ensures every derived edge provider declared by {@link GraphContributorRegistry} is
     * persisted active in `MJ: Graph Edge Providers`, resolvable via `ClassFactory`, and loaded
     * in `GraphEngine.Instance.EdgeProviders`.
     */
    public async EnsureEdgeProvidersReady(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        verifiedPersonalGraphOwner = false,
    ): Promise<{ Ok: boolean; Changed: boolean; ErrorMessage?: string }> {
        const specs = GraphContributorRegistry.Instance.GetDerivedEdgeProviderSpecs();
        let anyChanged = false;
        const requiredReadyDrivers: string[] = [];

        // `MJ: Graph Edge Providers` is admin-managed metadata (the UI role intentionally has
        // CanCreate/CanUpdate = false so regular users cannot attach arbitrary providers to shared
        // graphs). Only after verifying `graphId` is `user`'s own active personal graph may we
        // attach the server-registered contributor specs using the verified System user.
        let canUseSystemWriter = verifiedPersonalGraphOwner;
        if (!canUseSystemWriter) {
            const ownGraph = await this.ResolveUserGraphForUser(provider, user);
            canUseSystemWriter = Boolean(ownGraph && UUIDsEqual(ownGraph.ID, graphId));
        }
        const edgeProviderWriter = canUseSystemWriter
            ? await this.resolveSystemUser(provider, user)
            : user;

        for (const spec of specs) {
            const driverCheck = this.verifyEdgeProviderDriverRegistered(spec);
            if (!driverCheck.Registered) {
                if (spec.Required) {
                    return {
                        Ok: false,
                        Changed: anyChanged,
                        ErrorMessage: driverCheck.ErrorMessage,
                    };
                }
                continue;
            }
            const attachRes = await this.ensureSingleEdgeProviderRow(provider, edgeProviderWriter, graphId, spec);
            if (!attachRes.Ok) {
                if (spec.Required) {
                    return {
                        Ok: false,
                        Changed: anyChanged || Boolean(attachRes.Changed),
                        ErrorMessage: attachRes.ErrorMessage,
                    };
                }
                continue;
            }
            if (attachRes.Changed) {
                anyChanged = true;
            }
            if (spec.Required) {
                requiredReadyDrivers.push(spec.DriverClass);
            }
        }

        const missingInEngine = () =>
            requiredReadyDrivers.filter((driver) => !this.isDriverLoadedInEngine(graphId, driver));
        if (anyChanged || missingInEngine().length > 0) {
            await this.refreshGraphEngineSerialized(provider, user);
        }
        const stillMissing = missingInEngine();
        if (stillMissing.length > 0) {
            return {
                Ok: false,
                Changed: anyChanged,
                ErrorMessage: `Active ${stillMissing.join(', ')} registration for graph '${graphId}' is not present in GraphEngine.Instance.EdgeProviders after refresh.`,
            };
        }
        return { Ok: true, Changed: anyChanged };
    }

    /** Creates or updates a concept inside `graphId` as `user`. */
    public async UpsertConcept(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        input: UpsertUserGraphConceptInput,
    ): Promise<UpsertUserGraphConceptResult> {
        const trimmedName = input.Name.trim();
        if (!trimmedName) {
            return { ConceptID: null, ErrorMessage: 'Concept Name is required.' };
        }
        const rv = RunView.FromMetadataProvider(provider);
        const existing = await rv.RunView<MJGraphConceptEntity>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `GraphID = '${EscapeSQLString(graphId)}' AND LOWER(Name) = LOWER('${EscapeSQLString(trimmedName)}')`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!existing.Success) {
            return {
                ConceptID: null,
                ErrorMessage: existing.ErrorMessage || 'Failed querying existing user graph concepts.',
            };
        }
        if (existing.Results.length > 0) {
            return this.updateExistingConcept(existing.Results[0]!, input, user.ID);
        }

        const conceptTypeId = await this.resolveConceptTypeId(provider, user, input.ConceptTypeName);
        if (!conceptTypeId) {
            const msg = input.ConceptTypeName?.trim()
                ? `Active Graph Concept Type '${input.ConceptTypeName.trim()}' not found in metadata.`
                : 'No active Graph Concept Type found in metadata.';
            return { ConceptID: null, ErrorMessage: msg };
        }

        const concept = await provider.GetEntityObject<MJGraphConceptEntity>(GRAPH_CONCEPTS_ENTITY, user);
        concept.GraphID = graphId;
        concept.ConceptTypeID = conceptTypeId;
        concept.Name = trimmedName;
        concept.Description = input.Description?.trim() || null;
        if (input.Specification !== undefined) {
            concept.Specification = input.Specification;
        }
        if (input.Synonyms !== undefined) {
            concept.Synonyms = input.Synonyms;
        }
        concept.Status = input.Status ?? 'Approved';
        concept.Origin = input.Origin ?? 'Declared';

        const saved = await concept.Save();
        if (!saved) {
            return { ConceptID: null, ErrorMessage: concept.LatestResult?.CompleteMessage };
        }
        GraphEngine.Instance.InvalidateUserGraphCaches(user.ID);
        return { ConceptID: concept.ID, Created: true };
    }

    /** Creates (or upserts when `UpsertExisting` is set) a directed outbound edge inside `graphId`. */
    public async UpsertOutboundEdge(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        input: UpsertUserGraphOutboundEdgeInput,
    ): Promise<UpsertUserGraphOutboundEdgeResult> {
        const targetEntity = provider.EntityByName(input.TargetEntityName);
        if (!targetEntity) {
            return { EdgeID: null, ErrorMessage: `Target entity '${input.TargetEntityName}' not found in metadata.` };
        }
        const resolvedSource = this.resolveSourceEndpoint(provider, user, input);
        if (!resolvedSource) {
            return { EdgeID: null, ErrorMessage: 'Could not resolve source entity metadata for user graph edge.' };
        }
        const edgeType = await this.resolveStoredEdgeType(provider, user, graphId, input.EdgeTypeName);
        if (!edgeType) {
            return { EdgeID: null, ErrorMessage: `Stored edge type '${input.EdgeTypeName}' not found.` };
        }

        const targetRecordId = input.TargetRecordID.trim();
        let edge: MJGraphEdgeEntity | null = null;
        let created = true;
        if (input.UpsertExisting) {
            edge = await this.findExistingEdge(
                provider,
                user,
                graphId,
                edgeType.ID,
                resolvedSource.EntityID,
                resolvedSource.RecordID,
                targetEntity.ID,
                targetRecordId,
            );
            if (edge) {
                created = false;
            }
        }
        if (!edge) {
            edge = await provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, user);
            edge.GraphID = graphId;
            edge.EdgeTypeID = edgeType.ID;
            edge.SourceEntityID = resolvedSource.EntityID;
            edge.SourceRecordID = resolvedSource.RecordID;
            edge.TargetEntityID = targetEntity.ID;
            edge.TargetRecordID = targetRecordId;
        }

        this.applyEdgeFields(edge, input, created);
        const saved = await edge.Save();
        if (!saved) {
            return { EdgeID: null, ErrorMessage: edge.LatestResult?.CompleteMessage };
        }
        GraphEngine.Instance.InvalidateUserGraphCaches(user.ID);
        return { EdgeID: edge.ID, Created: created };
    }

    /** Searches non-deprecated concepts inside `graphId` matching `question` keywords. */
    public async FindMatchingConcepts(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        question: string,
    ): Promise<GraphNodeRef[]> {
        const terms = question
            .trim()
            .toLowerCase()
            .split(/[^a-z0-9_-]+/i)
            .filter((t) => t.length >= MIN_CONCEPT_SEARCH_TERM_LEN)
            .slice(0, MAX_CONCEPT_SEARCH_TERMS);
        if (terms.length === 0 || !provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
            return [];
        }
        const collected = await this.loadMatchingConceptPages(provider, user, graphId, terms);
        if (collected.length === 0) {
            return [];
        }
        const normalizedQuestion = question.trim().toLowerCase();
        return collected
            .map((row) => {
                const nameLower = (row.Name ?? '').toLowerCase();
                const haystack = `${nameLower} ${row.Description ?? ''} ${row.Synonyms ?? ''}`.toLowerCase();
                const hits = terms.filter((t) => haystack.includes(t)).length;
                const exactBonus =
                    nameLower === normalizedQuestion ? 2 : nameLower.includes(normalizedQuestion) ? 1 : 0;
                return { row, hits, exactBonus };
            })
            .filter((entry) => entry.hits > 0)
            .sort(
                (a, b) =>
                    b.hits - a.hits ||
                    b.exactBonus - a.exactBonus ||
                    (a.row.Name ?? '').localeCompare(b.row.Name ?? ''),
            )
            .slice(0, MAX_CONCEPT_SEARCH_SEEDS)
            .map((entry) => ({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: entry.row.ID }));
    }

    /**
     * Retracts or prunes `Inferred` edges inside `user`'s user-scoped graphs whose provenance
     * references a revoked source record, external account/space, shared graph, or target record
     * that is no longer accessible to `user`. Preserves edges on indeterminate lookup failures so
     * callers can safely retry without losing valid evidence.
     */
    public async RetractProvenance(
        provider: IMetadataProvider,
        user: UserInfo,
        input: RetractUserGraphProvenanceInput,
    ): Promise<RetractUserGraphProvenanceResult> {
        try {
            const usersEntity = provider.EntityByName(PERSONAL_GRAPH_SCOPE_ENTITY_NAME);
            const graphsEntity = provider.EntityByName(GRAPHS_ENTITY);
            const conceptsEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
            const edgesEntity = provider.EntityByName(GRAPH_EDGES_ENTITY);
            if (!usersEntity || !graphsEntity || !edgesEntity) {
                return { RetractedCount: 0, Success: true };
            }

            const graphIdsRes = await this.loadAllUserGraphIds(provider, user, usersEntity.ID);
            if (!graphIdsRes.Success) {
                return { RetractedCount: 0, Success: false, ErrorMessage: graphIdsRes.ErrorMessage };
            }
            if (graphIdsRes.GraphIDs.length === 0) {
                return { RetractedCount: 0, Success: true };
            }

            const revokedConceptsRes = await this.loadRevokedGraphConceptIds(
                provider,
                user,
                input.RevokedGraphID ?? null,
                Boolean(conceptsEntity),
            );
            if (!revokedConceptsRes.Success) {
                return { RetractedCount: 0, Success: false, ErrorMessage: revokedConceptsRes.ErrorMessage };
            }

            const edgesRes = await this.loadInferredEdgesForGraphs(provider, user, graphIdsRes.GraphIDs);
            if (!edgesRes.Success) {
                return { RetractedCount: 0, Success: false, ErrorMessage: edgesRes.ErrorMessage };
            }

            const outcome = await this.processRetractionEdges(
                edgesRes.Edges,
                user,
                input,
                {
                    UsersEntityID: usersEntity.ID,
                    GraphsEntityID: graphsEntity.ID,
                    ConceptsEntityID: conceptsEntity?.ID ?? null,
                    RevokedConceptIDs: revokedConceptsRes.ConceptIDs,
                },
            );
            if (outcome.RetractedCount > 0) {
                GraphEngine.Instance.InvalidateUserGraphCaches(user.ID);
            }
            return outcome;
        } catch (err: unknown) {
            return {
                RetractedCount: 0,
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async createUserScopedGraph(
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{ Graph: MJGraphEntity | null; ErrorMessage?: string }> {
        const usersEntityId = ResolveUsersEntityID(provider);
        if (!usersEntityId) {
            return {
                Graph: null,
                ErrorMessage: `Entity '${PERSONAL_GRAPH_SCOPE_ENTITY_NAME}' is not available in metadata.`,
            };
        }
        const graphTypeId = await this.resolvePersonalGraphTypeId(provider, user);
        if (!graphTypeId) {
            return { Graph: null, ErrorMessage: 'No active Graph Type found for provisioning a Personal Graph.' };
        }

        const graph = await provider.GetEntityObject<MJGraphEntity>(GRAPHS_ENTITY, user);
        graph.Name = `${PERSONAL_GRAPH_NAME_PREFIX} (${user.Name || user.Email || user.ID.slice(0, 8)})`;
        graph.Description = 'User-scoped personal context graph (strictly private, outbound-only edges).';
        graph.GraphTypeID = graphTypeId;
        graph.LoadMode = 'OnDemand';
        graph.Status = 'Active';
        graph.ScopeEntityID = usersEntityId;
        graph.ScopeRecordID = user.ID.trim().toLowerCase();

        const saved = await graph.Save();
        if (!saved) {
            return {
                Graph: null,
                ErrorMessage: graph.LatestResult?.CompleteMessage ?? 'Failed to provision Personal Graph.',
            };
        }
        return { Graph: graph };
    }

    private async resolvePersonalGraphTypeId(provider: IMetadataProvider, user: UserInfo): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: GRAPH_TYPES_ENTITY,
                ExtraFilter: `Status = 'Active' AND Name IN ('${EscapeSQLString(PERSONAL_GRAPH_TYPE_NAME)}', 'Custom', 'Network')`,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return null;
        }
        const personal = res.Results.find((r) => r.Name.toLowerCase() === PERSONAL_GRAPH_TYPE_NAME.toLowerCase());
        if (personal) return personal.ID;
        const custom = res.Results.find((r) => r.Name.toLowerCase() === 'custom');
        return custom?.ID ?? res.Results[0]?.ID ?? null;
    }

    private verifyEdgeProviderDriverRegistered(
        spec: GraphContributorDerivedEdgeProviderSpec,
    ): { Registered: boolean; ErrorMessage?: string } {
        // Retain built-in InboxEntityLinkEdgeProvider against tree-shaking so ClassFactory always has it.
        void InboxEntityLinkEdgeProvider;
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphEdgeProvider, spec.DriverClass);
        const instance = reg
            ? MJGlobal.Instance.ClassFactory.CreateInstance<BaseGraphEdgeProvider>(
                  BaseGraphEdgeProvider,
                  spec.DriverClass,
              )
            : null;
        if (
            !instance ||
            (spec.DriverClass === 'InboxEntityLinkEdgeProvider' && !(instance instanceof InboxEntityLinkEdgeProvider))
        ) {
            return {
                Registered: false,
                ErrorMessage: `Derived edge provider driver '${spec.DriverClass}' is not registered in ClassFactory.`,
            };
        }
        return { Registered: true };
    }

    private isDriverLoadedInEngine(graphId: string, driverClass: string): boolean {
        const target = driverClass.trim();
        return (GraphEngine.Instance.EdgeProviders ?? []).some(
            (ep) =>
                ep.IsActive !== false &&
                UUIDsEqual(ep.GraphID, graphId) &&
                ep.DriverClass?.trim() === target,
        );
    }

    private async ensureSingleEdgeProviderRow(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        spec: GraphContributorDerivedEdgeProviderSpec,
    ): Promise<{ Ok: boolean; Changed?: boolean; ErrorMessage?: string }> {
        if (!provider.EntityByName(GRAPH_EDGE_PROVIDERS_ENTITY)) {
            return { Ok: false, ErrorMessage: 'MJ: Graph Edge Providers metadata is unavailable.' };
        }
        const rv = RunView.FromMetadataProvider(provider);
        const existing = await rv.RunView<{ ID: string; IsActive?: boolean }>(
            {
                EntityName: GRAPH_EDGE_PROVIDERS_ENTITY,
                ExtraFilter: `GraphID = '${EscapeSQLString(graphId)}' AND DriverClass = '${EscapeSQLString(spec.DriverClass)}'`,
                Fields: ['ID', 'IsActive'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!existing.Success) {
            return { Ok: false, ErrorMessage: existing.ErrorMessage || 'Failed querying MJ: Graph Edge Providers.' };
        }
        if (Array.isArray(existing.Results) && existing.Results.length > 0) {
            return this.reactivateEdgeProviderIfNeeded(provider, user, existing.Results[0]!, spec.DriverClass);
        }
        const row = await provider.GetEntityObject<MJGraphEdgeProviderEntity>(GRAPH_EDGE_PROVIDERS_ENTITY, user);
        row.GraphID = graphId;
        row.Name = spec.Name;
        row.Description = spec.Description;
        row.DriverClass = spec.DriverClass;
        row.Configuration = JSON.stringify(spec.DefaultConfiguration);
        row.Sequence = spec.Sequence;
        row.IsActive = true;
        const saved = await row.Save();
        if (!saved) {
            return {
                Ok: false,
                ErrorMessage: row.LatestResult?.CompleteMessage ?? `Failed saving ${spec.DriverClass} registration.`,
            };
        }
        return { Ok: true, Changed: true };
    }

    private async reactivateEdgeProviderIfNeeded(
        provider: IMetadataProvider,
        user: UserInfo,
        found: { ID: string; IsActive?: boolean },
        driverClass: string,
    ): Promise<{ Ok: boolean; Changed?: boolean; ErrorMessage?: string }> {
        if (found.IsActive !== false) {
            return { Ok: true, Changed: false };
        }
        const existingEntity = await provider.GetEntityObject<MJGraphEdgeProviderEntity>(
            GRAPH_EDGE_PROVIDERS_ENTITY,
            user,
        );
        const loaded = await existingEntity.Load(found.ID);
        if (!loaded) {
            return {
                Ok: false,
                ErrorMessage: `Could not load inactive ${driverClass} registration (${found.ID}).`,
            };
        }
        existingEntity.IsActive = true;
        const reactivated = await existingEntity.Save();
        if (!reactivated) {
            return {
                Ok: false,
                ErrorMessage: existingEntity.LatestResult?.CompleteMessage ?? `Failed reactivating ${driverClass}.`,
            };
        }
        return { Ok: true, Changed: true };
    }

    private async updateExistingConcept(
        row: MJGraphConceptEntity,
        input: UpsertUserGraphConceptInput,
        userId: string,
    ): Promise<UpsertUserGraphConceptResult> {
        let dirty = false;
        if (input.Description && input.Description.trim()) {
            row.Description = input.Description.trim();
            dirty = true;
        }
        if (input.Specification !== undefined && input.Specification !== row.Specification) {
            row.Specification = input.Specification;
            dirty = true;
        }
        if (input.Synonyms !== undefined && input.Synonyms !== row.Synonyms) {
            row.Synonyms = input.Synonyms;
            dirty = true;
        }
        if (dirty) {
            const ok = await row.Save();
            if (!ok) {
                return { ConceptID: null, ErrorMessage: row.LatestResult?.CompleteMessage };
            }
            GraphEngine.Instance.InvalidateUserGraphCaches(userId);
        }
        return { ConceptID: row.ID, Created: false };
    }

    private async resolveConceptTypeId(
        provider: IMetadataProvider,
        user: UserInfo,
        preferredName: string | null | undefined,
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
                ExtraFilter: `Status = 'Active'`,
                OrderBy: 'Rank ASC, Name ASC',
                Fields: ['ID', 'Name'],
                MaxRows: DEFAULT_CONCEPT_TYPE_FETCH_ROWS,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return null;
        }
        if (preferredName?.trim()) {
            const target = preferredName.trim().toLowerCase();
            const match = res.Results.find((r) => r.Name?.trim().toLowerCase() === target);
            return match ? match.ID : null;
        }
        return res.Results[0]?.ID ?? null;
    }

    private resolveSourceEndpoint(
        provider: IMetadataProvider,
        user: UserInfo,
        input: UpsertUserGraphOutboundEdgeInput,
    ): { EntityID: string; RecordID: string } | null {
        if (input.SourceEntityName && input.SourceRecordID?.trim()) {
            const ent = provider.EntityByName(input.SourceEntityName);
            return ent ? { EntityID: ent.ID, RecordID: input.SourceRecordID.trim() } : null;
        }
        if (input.SourceConceptID?.trim()) {
            const ent = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
            return ent ? { EntityID: ent.ID, RecordID: input.SourceConceptID.trim() } : null;
        }
        const ent = provider.EntityByName(PERSONAL_GRAPH_SCOPE_ENTITY_NAME);
        return ent ? { EntityID: ent.ID, RecordID: user.ID } : null;
    }

    private async resolveStoredEdgeType(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        edgeTypeName: string,
    ): Promise<{ ID: string; Name: string; GraphID: string | null } | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string; GraphID: string | null }>(
            {
                EntityName: GRAPH_EDGE_TYPES_ENTITY,
                ExtraFilter:
                    `LOWER(Name) = LOWER('${EscapeSQLString(edgeTypeName)}') AND AllowStored = 1 AND ` +
                    `(GraphID IS NULL OR GraphID = '${EscapeSQLString(graphId)}')`,
                Fields: ['ID', 'Name', 'GraphID'],
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        return (
            res.Results.find((et) => et.GraphID !== null && UUIDsEqual(et.GraphID, graphId)) ??
            res.Results.find((et) => et.GraphID === null) ??
            null
        );
    }

    private async findExistingEdge(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        edgeTypeId: string,
        sourceEntityId: string,
        sourceRecordId: string,
        targetEntityId: string,
        targetRecordId: string,
    ): Promise<MJGraphEdgeEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                ExtraFilter:
                    `GraphID = '${EscapeSQLString(graphId)}' AND ` +
                    `EdgeTypeID = '${EscapeSQLString(edgeTypeId)}' AND ` +
                    `SourceEntityID = '${EscapeSQLString(sourceEntityId)}' AND ` +
                    `LOWER(SourceRecordID) = LOWER('${EscapeSQLString(sourceRecordId)}') AND ` +
                    `TargetEntityID = '${EscapeSQLString(targetEntityId)}' AND ` +
                    `LOWER(TargetRecordID) = LOWER('${EscapeSQLString(targetRecordId)}')`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            user,
        );
        return res.Success && res.Results.length > 0 ? res.Results[0]! : null;
    }

    private applyEdgeFields(
        edge: MJGraphEdgeEntity,
        input: UpsertUserGraphOutboundEdgeInput,
        isCreate: boolean,
    ): void {
        if (typeof input.Weight === 'number' && Number.isFinite(input.Weight)) {
            edge.Weight = Math.max(0, Math.min(1, input.Weight));
        }
        if (input.Confidence !== undefined) {
            edge.Confidence = input.Confidence;
        }
        if (input.Description !== undefined) {
            edge.Description = input.Description;
        }
        if (input.Attributes !== undefined) {
            edge.Attributes =
                input.Attributes === null
                    ? null
                    : typeof input.Attributes === 'string'
                      ? input.Attributes
                      : JSON.stringify(input.Attributes);
        }
        if (input.Origin !== undefined) {
            edge.Origin = input.Origin;
        } else if (isCreate) {
            edge.Origin = 'Declared';
        }
        if (input.Status !== undefined) {
            edge.Status = input.Status;
        } else if (isCreate) {
            edge.Status = 'Approved';
        }
    }

    /**
     * Serializes `GraphEngine.Instance.Config(true)` refreshes under the verified System user
     * (falling back to `user` in isolated mock-provider tests where no System user exists),
     * coalescing concurrent first-time provisioning calls so one user's RLS view never clobbers another's.
     */
    private async refreshGraphEngineSerialized(provider: IMetadataProvider, user: UserInfo): Promise<void> {
        const myGen = ++this.engineRefreshRequestedGen;
        while (this.engineRefreshCompletedGen < myGen) {
            if (this.engineRefreshInFlight) {
                await this.engineRefreshInFlight;
                continue;
            }
            const targetGen = this.engineRefreshRequestedGen;
            const promise = (async () => {
                const refreshPrincipal = await this.resolveSystemUser(provider, user);
                await GraphEngine.Instance.Config(true, refreshPrincipal, provider);
                this.engineRefreshCompletedGen = Math.max(this.engineRefreshCompletedGen, targetGen);
            })().finally(() => {
                if (this.engineRefreshInFlight === promise) {
                    this.engineRefreshInFlight = null;
                }
            });
            this.engineRefreshInFlight = promise;
            await promise;
        }
    }

    private async loadMatchingConceptPages(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        terms: readonly string[],
    ): Promise<Array<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'Description' | 'Synonyms'>>> {
        const termPredicates = terms
            .map((t) => {
                const esc = EscapeSQLString(t);
                return `(LOWER(Name) LIKE '%${esc}%' OR LOWER(COALESCE(Description, '')) LIKE '%${esc}%' OR LOWER(COALESCE(Synonyms, '')) LIKE '%${esc}%')`;
            })
            .join(' OR ');
        const rv = RunView.FromMetadataProvider(provider);
        const collected: Array<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'Description' | 'Synonyms'>> = [];
        for (let page = 0; ; page++) {
            const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'Description' | 'Synonyms'>>(
                {
                    EntityName: GRAPH_CONCEPTS_ENTITY,
                    ExtraFilter: `GraphID = '${EscapeSQLString(graphId)}' AND Status <> 'Deprecated' AND (${termPredicates})`,
                    Fields: ['ID', 'Name', 'Description', 'Synonyms'],
                    OrderBy: 'ID ASC',
                    StartRow: page * CONCEPT_SEARCH_PAGE_SIZE,
                    MaxRows: CONCEPT_SEARCH_PAGE_SIZE,
                    ResultType: 'simple',
                },
                user,
            );
            if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
                break;
            }
            collected.push(...res.Results);
            if (res.Results.length < CONCEPT_SEARCH_PAGE_SIZE) {
                break;
            }
        }
        return collected;
    }

    private async loadAllUserGraphIds(
        provider: IMetadataProvider,
        user: UserInfo,
        usersEntityId: string,
    ): Promise<{ Success: boolean; GraphIDs: string[]; ErrorMessage?: string }> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJGraphEntity>(
            {
                EntityName: GRAPHS_ENTITY,
                ExtraFilter:
                    `ScopeEntityID = '${EscapeSQLString(usersEntityId)}' AND ` +
                    `LOWER(ScopeRecordID) = LOWER('${EscapeSQLString(user.ID)}')`,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!res.Success) {
            return {
                Success: false,
                GraphIDs: [],
                ErrorMessage: res.ErrorMessage || 'Failed loading user Personal Graphs for revocation.',
            };
        }
        return { Success: true, GraphIDs: res.Results.map((g) => g.ID) };
    }

    private async loadRevokedGraphConceptIds(
        provider: IMetadataProvider,
        user: UserInfo,
        revokedGraphId: string | null,
        hasConceptsEntity: boolean,
    ): Promise<{ Success: boolean; ConceptIDs: UUIDSet; ErrorMessage?: string }> {
        const ids = new UUIDSet();
        if (!revokedGraphId || !hasConceptsEntity) {
            return { Success: true, ConceptIDs: ids };
        }
        const sysUser = await this.resolveSystemUser(provider, user);
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `GraphID = '${EscapeSQLString(revokedGraphId)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            sysUser,
        );
        if (!res.Success) {
            return {
                Success: false,
                ConceptIDs: ids,
                ErrorMessage:
                    res.ErrorMessage ||
                    `Failed loading Graph Concepts for revoked graph '${revokedGraphId}'; preserving retry.`,
            };
        }
        for (const c of res.Results ?? []) {
            if (c.ID) {
                ids.Add(c.ID);
            }
        }
        return { Success: true, ConceptIDs: ids };
    }

    private async loadInferredEdgesForGraphs(
        provider: IMetadataProvider,
        user: UserInfo,
        graphIds: readonly string[],
    ): Promise<{ Success: boolean; Edges: MJGraphEdgeEntity[]; ErrorMessage?: string }> {
        const idList = graphIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                ExtraFilter: `GraphID IN (${idList}) AND Origin = 'Inferred'`,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!res.Success) {
            return {
                Success: false,
                Edges: [],
                ErrorMessage: res.ErrorMessage || 'Failed querying Personal Graph Inferred edges for revocation.',
            };
        }
        return { Success: true, Edges: res.Results };
    }

    private async processRetractionEdges(
        edges: readonly MJGraphEdgeEntity[],
        user: UserInfo,
        input: RetractUserGraphProvenanceInput,
        ids: {
            UsersEntityID: string;
            GraphsEntityID: string;
            ConceptsEntityID: string | null;
            RevokedConceptIDs: UUIDSet;
        },
    ): Promise<RetractUserGraphProvenanceResult> {
        let retracted = 0;
        const errors: string[] = [];

        for (const edge of edges) {
            const decision = await this.evaluateSingleEdgeRetraction(edge, user, input, ids);
            if (decision.ErrorMessage) {
                errors.push(decision.ErrorMessage);
                continue;
            }
            if (decision.Action === 'none') {
                continue;
            }
            if (decision.Action === 'update' && decision.UpdatedAttributesJSON) {
                edge.Attributes = decision.UpdatedAttributesJSON;
                const updated = await edge.Save();
                if (updated) {
                    retracted++;
                } else {
                    errors.push(
                        edge.LatestResult?.CompleteMessage ??
                            `Failed pruning withdrawn provenance on Personal Graph edge '${edge.ID}'.`,
                    );
                }
                continue;
            }
            const deleted = await edge.Delete();
            if (deleted) {
                retracted++;
            } else {
                errors.push(
                    edge.LatestResult?.CompleteMessage ??
                        `Failed deleting Personal Graph edge '${edge.ID}'.`,
                );
            }
        }

        return {
            RetractedCount: retracted,
            Success: errors.length === 0,
            ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
        };
    }

    private async evaluateSingleEdgeRetraction(
        edge: MJGraphEdgeEntity,
        user: UserInfo,
        input: RetractUserGraphProvenanceInput,
        ids: {
            UsersEntityID: string;
            GraphsEntityID: string;
            ConceptsEntityID: string | null;
            RevokedConceptIDs: UUIDSet;
        },
    ): Promise<{ Action: 'none' | 'update' | 'delete'; UpdatedAttributesJSON?: string; ErrorMessage?: string }> {
        const directEndpointMatch = this.matchesDirectSourceEndpoint(
            edge,
            input.SourceEntityID ?? null,
            input.SourceRecordID ?? null,
        );
        const revokedGraphMatch = this.matchesRevokedGraphEndpoint(
            edge,
            input.RevokedGraphID ?? null,
            ids.GraphsEntityID,
            ids.ConceptsEntityID,
            ids.RevokedConceptIDs,
        );
        if (directEndpointMatch || revokedGraphMatch) {
            return { Action: 'delete' };
        }

        const baseOutcome = EvaluateStructuredEdgeProvenanceRemoval(edge.Attributes, {
            SourceEntityID: input.SourceEntityID ?? null,
            SourceRecordID: input.SourceRecordID ?? null,
            RevokedAccountID: input.RevokedAccountID ?? null,
            RevokedGraphID: input.RevokedGraphID ?? null,
            RevokedConceptIDs: ids.RevokedConceptIDs,
            ConceptsEntityID: ids.ConceptsEntityID,
            GraphsEntityID: ids.GraphsEntityID,
        });
        if (baseOutcome.Action !== 'none') {
            return baseOutcome;
        }

        if (!input.ReconcileLiveAccess) {
            return { Action: 'none' };
        }

        const acctOutcome = await this.reconcileAccountProvenance(edge, input, ids);
        if (acctOutcome.ErrorMessage || acctOutcome.Action !== 'none') {
            return acctOutcome;
        }

        return this.reconcileLiveTargetAccess(edge, user, input, ids.UsersEntityID);
    }

    private matchesDirectSourceEndpoint(
        edge: MJGraphEdgeEntity,
        sourceEntityId: string | null,
        sourceRecordId: string | null,
    ): boolean {
        if (!sourceEntityId || !sourceRecordId) {
            return false;
        }
        const targetRecLower = sourceRecordId.trim().toLowerCase();
        return (
            (UUIDsEqual(edge.SourceEntityID, sourceEntityId) &&
                edge.SourceRecordID.trim().toLowerCase() === targetRecLower) ||
            (UUIDsEqual(edge.TargetEntityID, sourceEntityId) &&
                edge.TargetRecordID.trim().toLowerCase() === targetRecLower)
        );
    }

    private matchesRevokedGraphEndpoint(
        edge: MJGraphEdgeEntity,
        revokedGraphId: string | null,
        graphsEntityId: string,
        conceptsEntityId: string | null,
        revokedConceptIds: UUIDSet,
    ): boolean {
        if (!revokedGraphId) {
            return false;
        }
        const hitsGraph =
            (UUIDsEqual(edge.SourceEntityID, graphsEntityId) && UUIDsEqual(edge.SourceRecordID, revokedGraphId)) ||
            (UUIDsEqual(edge.TargetEntityID, graphsEntityId) && UUIDsEqual(edge.TargetRecordID, revokedGraphId));
        if (hitsGraph) {
            return true;
        }
        return Boolean(
            conceptsEntityId &&
                ((UUIDsEqual(edge.SourceEntityID, conceptsEntityId) && revokedConceptIds.Has(edge.SourceRecordID)) ||
                    (UUIDsEqual(edge.TargetEntityID, conceptsEntityId) && revokedConceptIds.Has(edge.TargetRecordID))),
        );
    }

    private async reconcileAccountProvenance(
        edge: MJGraphEdgeEntity,
        input: RetractUserGraphProvenanceInput,
        ids: { GraphsEntityID: string; ConceptsEntityID: string | null },
    ): Promise<{ Action: 'none' | 'update' | 'delete'; UpdatedAttributesJSON?: string; ErrorMessage?: string }> {
        if (!edge.Attributes || !input.VerifyAccountAccessBatch) {
            return { Action: 'none' };
        }
        const referencedAccountIds = ExtractAllProvenanceAccountIds(edge.Attributes);
        if (referencedAccountIds.length === 0) {
            return { Action: 'none' };
        }
        const batchRes = await input.VerifyAccountAccessBatch(referencedAccountIds);
        if (!batchRes.Success) {
            return {
                Action: 'none',
                ErrorMessage:
                    batchRes.ErrorMessage ||
                    `Failed verifying provenance account access for edge '${edge.ID}'; deferring retraction.`,
            };
        }
        let workingAttrs: string | null | undefined = edge.Attributes;
        let anyPruned = false;
        for (const acctId of referencedAccountIds) {
            if (batchRes.AllowedAccountIDs.Has(acctId)) {
                continue;
            }
            const subOutcome = EvaluateStructuredEdgeProvenanceRemoval(workingAttrs, {
                SourceEntityID: null,
                SourceRecordID: null,
                RevokedAccountID: acctId,
                RevokedGraphID: null,
                RevokedConceptIDs: new UUIDSet(),
                ConceptsEntityID: ids.ConceptsEntityID,
                GraphsEntityID: ids.GraphsEntityID,
            });
            if (subOutcome.Action === 'delete') {
                return { Action: 'delete' };
            }
            if (subOutcome.Action === 'update' && subOutcome.UpdatedAttributesJSON) {
                anyPruned = true;
                workingAttrs = subOutcome.UpdatedAttributesJSON;
            }
        }
        return anyPruned && workingAttrs ? { Action: 'update', UpdatedAttributesJSON: workingAttrs } : { Action: 'none' };
    }

    private async reconcileLiveTargetAccess(
        edge: MJGraphEdgeEntity,
        user: UserInfo,
        input: RetractUserGraphProvenanceInput,
        usersEntityId: string,
    ): Promise<{ Action: 'none' | 'delete'; ErrorMessage?: string }> {
        if (!input.VerifyLiveTargetAccess || !edge.TargetEntityID || !edge.TargetRecordID) {
            return { Action: 'none' };
        }
        const isSelfUser =
            UUIDsEqual(edge.TargetEntityID, usersEntityId) && UUIDsEqual(edge.TargetRecordID, user.ID);
        if (isSelfUser) {
            return { Action: 'none' };
        }
        try {
            const verdict = await input.VerifyLiveTargetAccess(edge.TargetEntityID, edge.TargetRecordID);
            if (verdict.Indeterminate) {
                return {
                    Action: 'none',
                    ErrorMessage:
                        verdict.Reason ||
                        `Indeterminate live access verification for target '${edge.TargetEntityID}/${edge.TargetRecordID}'; preserving edge.`,
                };
            }
            return verdict.Allowed ? { Action: 'none' } : { Action: 'delete' };
        } catch (err: unknown) {
            return {
                Action: 'none',
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async resolveSystemUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
        const cached = UserCache.Instance?.GetSystemUser?.();
        if (cached) {
            return cached;
        }
        return WellKnownUserSource.Instance.GetSystemUserOr(provider, fallback);
    }
}

/** Resolves `user`'s active user-scoped graph (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`). */
export function ResolveUserGraphForUser(
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<MJGraphEntity | null> {
    return UserScopedGraphService.Instance.ResolveUserGraphForUser(provider, user);
}

/** Provisions or resolves `user`'s user-scoped graph and attaches all registered contributor edge providers. */
export function EnsureUserGraphForUser(
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ Graph: MJGraphEntity | null; ErrorMessage?: string }> {
    return UserScopedGraphService.Instance.EnsureUserGraphForUser(provider, user);
}

/** Ensures all contributor derived edge providers are persisted active and loaded in `GraphEngine`. */
export function EnsureUserGraphEdgeProvidersReady(
    provider: IMetadataProvider,
    user: UserInfo,
    graphId: string,
): Promise<{ Ok: boolean; Changed: boolean; ErrorMessage?: string }> {
    return UserScopedGraphService.Instance.EnsureEdgeProvidersReady(provider, user, graphId);
}

/** Creates or updates a concept inside `graphId` as `user`. */
export function UpsertUserGraphConcept(
    provider: IMetadataProvider,
    user: UserInfo,
    graphId: string,
    input: UpsertUserGraphConceptInput,
): Promise<UpsertUserGraphConceptResult> {
    return UserScopedGraphService.Instance.UpsertConcept(provider, user, graphId, input);
}

/** Creates or upserts a directed outbound edge inside `graphId` as `user`. */
export function UpsertUserGraphOutboundEdge(
    provider: IMetadataProvider,
    user: UserInfo,
    graphId: string,
    input: UpsertUserGraphOutboundEdgeInput,
): Promise<UpsertUserGraphOutboundEdgeResult> {
    return UserScopedGraphService.Instance.UpsertOutboundEdge(provider, user, graphId, input);
}

/** Finds non-deprecated concepts inside `graphId` matching `question` keywords. */
export function FindMatchingUserGraphConcepts(
    provider: IMetadataProvider,
    user: UserInfo,
    graphId: string,
    question: string,
): Promise<GraphNodeRef[]> {
    return UserScopedGraphService.Instance.FindMatchingConcepts(provider, user, graphId, question);
}

/** Retracts or prunes `Inferred` edges inside `user`'s user-scoped graphs matching revoked provenance. */
export function RetractUserGraphProvenance(
    provider: IMetadataProvider,
    user: UserInfo,
    input: RetractUserGraphProvenanceInput,
): Promise<RetractUserGraphProvenanceResult> {
    return UserScopedGraphService.Instance.RetractProvenance(provider, user, input);
}
