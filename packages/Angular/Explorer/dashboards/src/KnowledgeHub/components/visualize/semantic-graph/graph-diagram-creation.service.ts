/**
 * Source-bound Knowledge Hub service that reauthorizes the selected visible graph projection,
 * converts it via `@memberjunction/ng-graph-view` / `@memberjunction/display-core` into a
 * canonical MJ Diagram v2 document, creates the native Library artifact via
 * `LibraryCreationService.CreateCustomTextArtifact`, and opens it in Diagrams Studio via
 * `NavigationService` with safe navigation retries (§5.8, PR3-S07).
 */

import { Injectable, inject } from '@angular/core';
import { IMetadataProvider, Metadata, RunView } from '@memberjunction/core';
import { MJEnvironmentEntityExtended } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { LibraryCreationService } from '@memberjunction/ng-conversations';
import {
    ConvertAllowlistedGraphToDiagramJson,
    type GraphDiagramEdgeDto,
    type GraphDiagramNodeDto,
    type GraphDiagramScopeKind,
    type GraphDiagramScopePreview,
} from '@memberjunction/ng-graph-view';
import type { NavigationService } from '@memberjunction/ng-shared';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNTHETIC_NODE_CATEGORIES: ReadonlySet<string> = new Set(['grounding', 'chunk']);

function normalizeEndpointKey(id: string): string {
    const trimmed = id.trim();
    return UUID_REGEX.test(trimmed) ? NormalizeUUID(trimmed) : trimmed;
}

function expandEndpointSqlVariants(ids: readonly string[]): string[] {
    const variants = new Set<string>();
    for (const raw of ids) {
        const trimmed = raw.trim();
        if (!trimmed) {
            continue;
        }
        variants.add(trimmed);
        if (UUID_REGEX.test(trimmed)) {
            variants.add(trimmed.toLowerCase());
            variants.add(trimmed.toUpperCase());
        }
    }
    return Array.from(variants);
}

function buildCountMismatchNotice(
    title: string,
    previewNodeCount: number,
    createdNodeCount: number,
    previewEdgeCount: number,
    createdEdgeCount: number,
): string | null {
    if (createdNodeCount === previewNodeCount && createdEdgeCount === previewEdgeCount) {
        return null;
    }
    return (
        `Created "${title}" with ${createdNodeCount} of ${previewNodeCount} previewed ` +
        `${previewNodeCount === 1 ? 'node' : 'nodes'} and ${createdEdgeCount} of ${previewEdgeCount} ` +
        `${previewEdgeCount === 1 ? 'edge' : 'edges'} because some items were no longer readable.`
    );
}

/** Explicit error thrown when source graph or node read access was revoked prior to diagram creation. */
export class GraphDiagramAuthorizationError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'GraphDiagramAuthorizationError';
    }
}

/** Input contract for creating an editable Library Diagram artifact from a Knowledge Graph subset (§5.8). */
export interface CreateDiagramFromGraphSubsetOptions {
    Preview: GraphDiagramScopePreview;
    Title?: string;
    SourceGraphID?: string | null;
    SourceGraphName?: string | null;
    IsSample?: boolean;
    CollectionID?: string | null;
    EnvironmentID?: string | null;
    Direction?: 'horizontal' | 'vertical';
    Provider?: IMetadataProvider | null;
}

/** Immutable receipt returned once a Diagram artifact and v1 have been persisted in Library. */
export interface CreatedGraphDiagramReceipt {
    ArtifactID: string;
    VersionID: string;
    VersionNumber: number;
    Title: string;
    Scope: GraphDiagramScopeKind;
    CollectionID: string | null;
    EnvironmentID: string;
    NodeCount: number;
    EdgeCount: number;
    ClusterCount: number;
    OmittedEdgeCount: number;
    RequestedNodeCount?: number;
    RequestedEdgeCount?: number;
    CountMismatchNotice?: string | null;
}

/** Minimal navigation interface required to deep-link into Library without coupling to Angular Router. */
export type LibraryDiagramNavigator = Partial<
    Pick<NavigationService, 'SwitchToApp' | 'OpenNavItemByName' | 'OpenArtifact'>
>;

/**
 * Builds the canonical Library deep-link query parameters consumed by `LibraryResource`
 * (`artifactId`, `version`, `canvas=1`, and optional `collectionId`).
 */
export function BuildLibraryDiagramQueryParams(
    receipt: CreatedGraphDiagramReceipt,
): Record<string, string> {
    const params: Record<string, string> = {
        artifactId: receipt.ArtifactID,
        version: String(receipt.VersionNumber),
        canvas: '1',
    };
    if (receipt.CollectionID) {
        params['collectionId'] = receipt.CollectionID;
    }
    return params;
}

/**
 * Navigates to the newly created Diagram artifact & version in Library via `NavigationService`.
 * Returns `true` on confirmed navigation, or `false` if navigation failed so the caller can
 * retry opening the exact same `ArtifactID` without creating a duplicate artifact (§5.8).
 */
export async function OpenCreatedDiagramInLibrary(
    navigator: LibraryDiagramNavigator | null | undefined,
    receipt: CreatedGraphDiagramReceipt,
    provider?: IMetadataProvider | null,
): Promise<boolean> {
    if (!navigator) {
        return false;
    }
    const queryParams = BuildLibraryDiagramQueryParams(receipt);
    const apps = provider?.Applications ?? [];
    const libraryApp = apps.find((a) => {
        const name = (a.Name ?? '').trim().toLowerCase();
        const path = (a.Path ?? '').trim().toLowerCase();
        return name === 'library' || path === 'library';
    });

    try {
        if (libraryApp?.ID && typeof navigator.SwitchToApp === 'function') {
            const switched = await navigator.SwitchToApp(libraryApp.ID, 'Library', queryParams);
            if (switched) {
                return true;
            }
        }
        if (typeof navigator.OpenNavItemByName === 'function') {
            const tabId = await navigator.OpenNavItemByName(
                'Library',
                {
                    artifactId: receipt.ArtifactID,
                    versionNumber: receipt.VersionNumber,
                    collectionId: receipt.CollectionID,
                    environmentId: receipt.EnvironmentID,
                },
                libraryApp?.ID,
                { queryParams },
            );
            if (tabId) {
                return true;
            }
        }
        if (typeof navigator.OpenArtifact === 'function') {
            const tabId = navigator.OpenArtifact(receipt.ArtifactID, receipt.Title, { queryParams });
            if (tabId) {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Thin Explorer host service coordinating reauthorization, pure L0/L1A graph-to-diagram conversion,
 * single-flight double-click protection, and `LibraryCreationService.CreateCustomTextArtifact`.
 */
@Injectable({
    providedIn: 'root',
})
export class GraphDiagramCreationService {
    private readonly libraryCreation = inject(LibraryCreationService);
    private readonly inFlightRequests = new Map<string, Promise<CreatedGraphDiagramReceipt>>();

    /** True while a creation request for the given graph/key is currently in flight. */
    public IsInFlight(sourceGraphId?: string | null): boolean {
        if (!sourceGraphId) {
            return this.inFlightRequests.size > 0;
        }
        const key = this.buildRequestKey(sourceGraphId);
        return this.inFlightRequests.has(key);
    }

    /**
     * Reauthorizes the selected visible graph projection under the active provider and user,
     * converts it to a canonical MJ Diagram v2 JSON document, and creates a new Library artifact
     * via `LibraryCreationService.CreateCustomTextArtifact`.
     *
     * Concurrent duplicate calls for the same graph coalesce onto the single in-flight promise
     * to prevent duplicate artifacts on double-click (§5.8).
     */
    public CreateDiagramFromGraphSubset(
        options: CreateDiagramFromGraphSubsetOptions,
    ): Promise<CreatedGraphDiagramReceipt> {
        const requestKey = this.buildRequestKey(options.SourceGraphID);
        const existing = this.inFlightRequests.get(requestKey);
        if (existing) {
            return existing;
        }

        const work = this.executeCreation(options).finally(() => {
            this.inFlightRequests.delete(requestKey);
        });
        this.inFlightRequests.set(requestKey, work);
        return work;
    }

    private async executeCreation(
        options: CreateDiagramFromGraphSubsetOptions,
    ): Promise<CreatedGraphDiagramReceipt> {
        const provider = options.Provider ?? Metadata.Provider;
        const user = provider?.CurrentUser;
        if (!user?.ID) {
            throw new GraphDiagramAuthorizationError('An authenticated MemberJunction user is required to create a Library diagram.');
        }

        const reauthorized = await this.reauthorizeProjection(options, provider);
        if (reauthorized.Nodes.length === 0) {
            throw new GraphDiagramAuthorizationError('No authorized graph nodes remain in the selected subgraph.');
        }

        const requestedTitle = (options.Title ?? options.Preview.Title ?? '').trim() || 'Knowledge Graph Diagram';
        const converted = ConvertAllowlistedGraphToDiagramJson(
            reauthorized.Nodes,
            reauthorized.Edges,
            {
                Title: requestedTitle,
                Direction: options.Direction ?? 'horizontal',
                ScopeOverride: options.Preview.Scope,
                OmittedEdgeCountOffset: options.Preview.OmittedEdgeCount + reauthorized.RevokedEdgeCount,
            },
        );

        const types = await this.libraryCreation.LoadEnabledArtifactTypes(user, provider);
        const diagramType = this.libraryCreation.FindStarterArtifactType('diagram', types);
        if (!diagramType) {
            throw new Error('The Diagram artifact type is not registered or enabled in this environment.');
        }

        const resolvedEnvironmentId =
            (options.EnvironmentID && options.EnvironmentID.trim()) ||
            MJEnvironmentEntityExtended.DefaultEnvironmentID;
        const resolvedCollectionId =
            options.CollectionID && options.CollectionID.trim().length > 0
                ? options.CollectionID.trim()
                : null;
        const sourceLabel = options.SourceGraphName?.trim() || 'Knowledge Graph';
        const description =
            `Created from ${sourceLabel} (${options.Preview.ScopeLabel}: ` +
            `${converted.NodeCount} nodes, ${converted.EdgeCount} edges, ${converted.ClusterCount} clusters).`;

        const created = await this.libraryCreation.CreateCustomTextArtifact({
            Title: converted.Title,
            Description: description,
            Content: converted.DocumentJson,
            ArtifactTypeID: diagramType.ID,
            CollectionID: resolvedCollectionId,
            EnvironmentID: resolvedEnvironmentId,
            CurrentUser: user,
            Provider: provider,
        });

        const resolvedTitle = created.Artifact.Name || converted.Title;
        const countMismatchNotice = buildCountMismatchNotice(
            resolvedTitle,
            options.Preview.NodeCount,
            converted.NodeCount,
            options.Preview.EdgeCount,
            converted.EdgeCount,
        );

        return {
            ArtifactID: created.Artifact.ID,
            VersionID: created.Version.ID,
            VersionNumber: created.Version.VersionNumber ?? 1,
            Title: resolvedTitle,
            Scope: converted.Scope,
            CollectionID: resolvedCollectionId,
            EnvironmentID: resolvedEnvironmentId,
            NodeCount: converted.NodeCount,
            EdgeCount: converted.EdgeCount,
            ClusterCount: converted.ClusterCount,
            OmittedEdgeCount: converted.OmittedEdgeCount,
            RequestedNodeCount: options.Preview.NodeCount,
            RequestedEdgeCount: options.Preview.EdgeCount,
            CountMismatchNotice: countMismatchNotice,
        };
    }

    private async reauthorizeProjection(
        options: CreateDiagramFromGraphSubsetOptions,
        provider: IMetadataProvider,
    ): Promise<{ Nodes: GraphDiagramNodeDto[]; Edges: GraphDiagramEdgeDto[]; RevokedEdgeCount: number }> {
        const previewNodes = options.Preview.Nodes ?? [];
        const previewEdges = options.Preview.Edges ?? [];

        if (options.IsSample || !options.SourceGraphID) {
            return { Nodes: [...previewNodes], Edges: [...previewEdges], RevokedEdgeCount: 0 };
        }

        const rawGraphId = options.SourceGraphID.trim();
        if (!UUID_REGEX.test(rawGraphId)) {
            throw new GraphDiagramAuthorizationError(`Invalid source Graph ID "${rawGraphId}".`);
        }

        const normalizedGraphId = NormalizeUUID(rawGraphId);
        const queryPlan = this.buildReauthorizationQueryPlan(normalizedGraphId, previewNodes, previewEdges);
        const rv = RunView.FromMetadataProvider(provider);
        const results = await rv.RunViews(queryPlan.Views, provider.CurrentUser);
        const verified = this.parseReauthorizationResults(results, queryPlan);
        return this.filterAuthorizedProjection(previewNodes, previewEdges, verified);
    }

    private buildReauthorizationQueryPlan(
        normalizedGraphId: string,
        previewNodes: readonly GraphDiagramNodeDto[],
        previewEdges: readonly GraphDiagramEdgeDto[],
    ): {
        Views: Array<{
            EntityName: string;
            ExtraFilter: string;
            Fields: string[];
            ResultType: 'simple';
            IgnoreMaxRows?: boolean;
        }>;
        ConceptsIndex: number;
        EdgesIndex: number;
    } {
        const conceptIds = previewNodes
            .filter((n) => !SYNTHETIC_NODE_CATEGORIES.has((n.Category ?? '').toLowerCase()) && UUID_REGEX.test(n.ID))
            .map((n) => NormalizeUUID(n.ID));
        const syntheticIds = previewNodes
            .filter((n) => SYNTHETIC_NODE_CATEGORIES.has((n.Category ?? '').toLowerCase()) && n.ID.trim().length > 0)
            .map((n) => n.ID.trim());
        const edgeIds = previewEdges
            .filter((e) => UUID_REGEX.test(e.ID))
            .map((e) => NormalizeUUID(e.ID));

        const views: Array<{
            EntityName: string;
            ExtraFilter: string;
            Fields: string[];
            ResultType: 'simple';
            IgnoreMaxRows?: boolean;
        }> = [
            {
                EntityName: 'MJ: Graphs',
                ExtraFilter: `ID = '${EscapeSQLString(normalizedGraphId)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
        ];

        const conceptsIndex = conceptIds.length > 0 ? views.length : -1;
        if (conceptsIndex >= 0) {
            const conceptIn = conceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            views.push({
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND ID IN (${conceptIn})`,
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            });
        }

        const edgePredicates: string[] = [];
        if (edgeIds.length > 0) {
            const edgeIn = edgeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            edgePredicates.push(`ID IN (${edgeIn})`);
        }
        const syntheticSqlVariants = expandEndpointSqlVariants(syntheticIds);
        if (syntheticSqlVariants.length > 0) {
            const synthIn = syntheticSqlVariants.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            edgePredicates.push(`SourceRecordID IN (${synthIn})`);
            edgePredicates.push(`TargetRecordID IN (${synthIn})`);
        }

        const edgesIndex = edgePredicates.length > 0 ? views.length : -1;
        if (edgesIndex >= 0) {
            views.push({
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND (${edgePredicates.join(' OR ')})`,
                Fields: ['ID', 'SourceRecordID', 'TargetRecordID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            });
        }

        return { Views: views, ConceptsIndex: conceptsIndex, EdgesIndex: edgesIndex };
    }

    private parseReauthorizationResults(
        results: ReadonlyArray<{ Success?: boolean; ErrorMessage?: string; Results?: unknown[] } | undefined>,
        plan: { ConceptsIndex: number; EdgesIndex: number },
    ): {
        AuthorizedConceptIds: UUIDSet;
        AuthorizedEdgeIds: UUIDSet;
        AuthorizedSyntheticEndpoints: Set<string>;
    } {
        const graphRes = results[0];
        if (!graphRes || !graphRes.Success) {
            const detail = graphRes?.ErrorMessage?.trim() || 'Unknown query error';
            throw new Error(`Failed to verify source graph access (${detail}). Please retry.`);
        }
        if (!Array.isArray(graphRes.Results) || graphRes.Results.length === 0) {
            throw new GraphDiagramAuthorizationError('Access to the source graph was revoked or the graph is no longer readable.');
        }

        const authorizedConceptIds = new UUIDSet();
        if (plan.ConceptsIndex >= 0) {
            const conceptsRes = results[plan.ConceptsIndex];
            if (!conceptsRes || !conceptsRes.Success) {
                const detail = conceptsRes?.ErrorMessage?.trim() || 'Unknown query error';
                throw new Error(`Failed to verify readable graph concepts (${detail}). Please retry.`);
            }
            for (const row of (conceptsRes.Results ?? []) as Array<{ ID?: string }>) {
                if (typeof row?.ID === 'string') {
                    authorizedConceptIds.Add(row.ID);
                }
            }
        }

        const authorizedEdgeIds = new UUIDSet();
        const authorizedSyntheticEndpoints = new Set<string>();
        if (plan.EdgesIndex >= 0) {
            const edgesRes = results[plan.EdgesIndex];
            if (!edgesRes || !edgesRes.Success) {
                const detail = edgesRes?.ErrorMessage?.trim() || 'Unknown query error';
                throw new Error(`Failed to verify readable graph edges (${detail}). Please retry.`);
            }
            for (const row of (edgesRes.Results ?? []) as Array<{ ID?: string; SourceRecordID?: string; TargetRecordID?: string }>) {
                if (typeof row?.ID === 'string') {
                    authorizedEdgeIds.Add(row.ID);
                }
                if (typeof row?.SourceRecordID === 'string' && row.SourceRecordID.trim().length > 0) {
                    authorizedSyntheticEndpoints.add(normalizeEndpointKey(row.SourceRecordID));
                }
                if (typeof row?.TargetRecordID === 'string' && row.TargetRecordID.trim().length > 0) {
                    authorizedSyntheticEndpoints.add(normalizeEndpointKey(row.TargetRecordID));
                }
            }
        }

        return {
            AuthorizedConceptIds: authorizedConceptIds,
            AuthorizedEdgeIds: authorizedEdgeIds,
            AuthorizedSyntheticEndpoints: authorizedSyntheticEndpoints,
        };
    }

    private filterAuthorizedProjection(
        previewNodes: readonly GraphDiagramNodeDto[],
        previewEdges: readonly GraphDiagramEdgeDto[],
        verified: {
            AuthorizedConceptIds: UUIDSet;
            AuthorizedEdgeIds: UUIDSet;
            AuthorizedSyntheticEndpoints: ReadonlySet<string>;
        },
    ): { Nodes: GraphDiagramNodeDto[]; Edges: GraphDiagramEdgeDto[]; RevokedEdgeCount: number } {
        const authorizedNodes = previewNodes.filter((n) => {
            const isSynthetic = SYNTHETIC_NODE_CATEGORIES.has((n.Category ?? '').toLowerCase());
            if (isSynthetic) {
                return n.ID.trim().length > 0 && verified.AuthorizedSyntheticEndpoints.has(normalizeEndpointKey(n.ID));
            }
            return UUID_REGEX.test(n.ID) && verified.AuthorizedConceptIds.Has(n.ID);
        });

        const keptNodeKeys = new Set(authorizedNodes.map((n) => normalizeEndpointKey(n.ID)));
        let revokedEdgeCount = 0;
        const authorizedEdges = previewEdges.filter((e) => {
            const allowed =
                UUID_REGEX.test(e.ID) &&
                verified.AuthorizedEdgeIds.Has(e.ID) &&
                keptNodeKeys.has(normalizeEndpointKey(e.SourceID)) &&
                keptNodeKeys.has(normalizeEndpointKey(e.TargetID));
            if (!allowed) {
                revokedEdgeCount++;
            }
            return allowed;
        });

        return { Nodes: authorizedNodes, Edges: authorizedEdges, RevokedEdgeCount: revokedEdgeCount };
    }

    private buildRequestKey(sourceGraphId?: string | null): string {
        if (sourceGraphId && UUID_REGEX.test(sourceGraphId.trim())) {
            return NormalizeUUID(sourceGraphId.trim());
        }
        return (sourceGraphId ?? 'default-graph').trim().toLowerCase() || 'default-graph';
    }
}

export function MatchesCreatedDiagramReceipt(
    receipt: CreatedGraphDiagramReceipt | null,
    artifactId: string,
): boolean {
    return Boolean(receipt && UUIDsEqual(receipt.ArtifactID, artifactId));
}
