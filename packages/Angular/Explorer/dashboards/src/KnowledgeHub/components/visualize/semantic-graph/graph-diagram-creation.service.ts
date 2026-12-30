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
            const switched = await navigator.SwitchToApp(libraryApp.ID, undefined, queryParams);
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

        return {
            ArtifactID: created.Artifact.ID,
            VersionID: created.Version.ID,
            VersionNumber: created.Version.VersionNumber ?? 1,
            Title: created.Artifact.Name || converted.Title,
            Scope: converted.Scope,
            CollectionID: resolvedCollectionId,
            EnvironmentID: resolvedEnvironmentId,
            NodeCount: converted.NodeCount,
            EdgeCount: converted.EdgeCount,
            ClusterCount: converted.ClusterCount,
            OmittedEdgeCount: converted.OmittedEdgeCount,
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
        const rv = RunView.FromMetadataProvider(provider);
        const user = provider.CurrentUser;

        const conceptIdsToVerify = previewNodes
            .filter((n) => !SYNTHETIC_NODE_CATEGORIES.has((n.Category ?? '').toLowerCase()) && UUID_REGEX.test(n.ID))
            .map((n) => NormalizeUUID(n.ID));
        const edgeIdsToVerify = previewEdges
            .filter((e) => UUID_REGEX.test(e.ID))
            .map((e) => NormalizeUUID(e.ID));

        const conceptFilter = conceptIdsToVerify.length > 0
            ? `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND ID IN (${conceptIdsToVerify.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`
            : `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND 1 = 0`;
        const edgeFilter = edgeIdsToVerify.length > 0
            ? `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND ID IN (${edgeIdsToVerify.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`
            : `GraphID = '${EscapeSQLString(normalizedGraphId)}' AND 1 = 0`;

        const [graphRes, conceptsRes, edgesRes] = await rv.RunViews([
            {
                EntityName: 'MJ: Graphs',
                ExtraFilter: `ID = '${EscapeSQLString(normalizedGraphId)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: conceptFilter,
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: edgeFilter,
                Fields: ['ID', 'SourceRecordID', 'TargetRecordID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
        ], user);

        if (!graphRes?.Success || !Array.isArray(graphRes.Results) || graphRes.Results.length === 0) {
            throw new GraphDiagramAuthorizationError('Access to the source graph was revoked or the graph is no longer readable.');
        }

        const authorizedConceptIds = new UUIDSet();
        if (conceptsRes?.Success && Array.isArray(conceptsRes.Results)) {
            for (const row of conceptsRes.Results as Array<{ ID?: string }>) {
                if (typeof row?.ID === 'string') {
                    authorizedConceptIds.Add(row.ID);
                }
            }
        }

        const authorizedEdgeIds = new UUIDSet();
        const authorizedSyntheticEndpoints = new UUIDSet();
        if (edgesRes?.Success && Array.isArray(edgesRes.Results)) {
            for (const row of edgesRes.Results as Array<{ ID?: string; SourceRecordID?: string; TargetRecordID?: string }>) {
                if (typeof row?.ID === 'string') {
                    authorizedEdgeIds.Add(row.ID);
                }
                if (typeof row?.SourceRecordID === 'string') {
                    authorizedSyntheticEndpoints.Add(row.SourceRecordID);
                }
                if (typeof row?.TargetRecordID === 'string') {
                    authorizedSyntheticEndpoints.Add(row.TargetRecordID);
                }
            }
        }

        const authorizedNodes = previewNodes.filter((n) => {
            const isSynthetic = SYNTHETIC_NODE_CATEGORIES.has((n.Category ?? '').toLowerCase());
            if (!UUID_REGEX.test(n.ID)) {
                return false;
            }
            return isSynthetic
                ? authorizedSyntheticEndpoints.Has(n.ID)
                : authorizedConceptIds.Has(n.ID);
        });

        const keptNodeIds = new UUIDSet(authorizedNodes.map((n) => n.ID));
        let revokedEdgeCount = 0;
        const authorizedEdges = previewEdges.filter((e) => {
            const allowed =
                UUID_REGEX.test(e.ID) &&
                authorizedEdgeIds.Has(e.ID) &&
                keptNodeIds.Has(e.SourceID) &&
                keptNodeIds.Has(e.TargetID);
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
