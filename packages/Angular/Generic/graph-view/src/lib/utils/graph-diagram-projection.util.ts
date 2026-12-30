/**
 * Pure L1A projection helpers bridging `@memberjunction/ng-graph-view` models to
 * `@memberjunction/display-core`'s L0 authorized graph-to-diagram converter (§5.8).
 *
 * Strictly allowlists `ID`, `Label`, `Category`, approved `ParentID`, finite `X`/`Y`,
 * `SourceID`, `TargetID`, direction/style, and edge labels — never copying `Data`,
 * `ProvenanceChunks`, `Groundings`, `Conflicts`, `Specification`, or `Description`.
 */

import {
    ConvertGraphSubsetToDiagram,
    ExtractAuthorizedGraphSubset,
    type AuthorizedGraphEdgeDto,
    type AuthorizedGraphNodeDto,
    type GraphSubsetScopeKind,
} from '@memberjunction/display-core';
import type {
    GraphDiagramConversionPayload,
    GraphDiagramEdgeDto,
    GraphDiagramNodeDto,
    GraphDiagramScopeKind,
    GraphDiagramScopePreview,
    GraphEdge,
    GraphNode,
} from '../models/graph-models';

/** Coordinate resolver callback returning rendered X/Y positions for a graph node ID. */
export interface GraphNodeCoordLookup {
    GetX: (id: string) => number | undefined;
    GetY: (id: string) => number | undefined;
}

/** Selection inputs used to compute the active graph subset preview (§5.8). */
export interface GraphProjectionSelectionInput {
    SelectedNodeIds?: readonly string[];
    SelectedEdgeId?: string | null;
}

/** Options when converting an allowlisted, post-reauthorization subset into Diagram JSON. */
export interface GraphDiagramConversionOptions {
    Title?: string;
    DiagramID?: string;
    Direction?: 'horizontal' | 'vertical';
    CreateCategoryClusters?: boolean;
    ScopeOverride?: GraphDiagramScopeKind;
    OmittedEdgeCountOffset?: number;
}

function isFiniteCoordinate(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Maps visible `GraphNode` items to strictly allowlisted {@link GraphDiagramNodeDto} objects.
 * Never spreads the input object or forwards `Data`, provenance, groundings, or conflicts.
 */
export function MapGraphNodesToAllowlistedDtos(
    nodes: readonly GraphNode[],
    coordLookup?: GraphNodeCoordLookup,
): GraphDiagramNodeDto[] {
    const out: GraphDiagramNodeDto[] = [];
    for (const node of nodes) {
        if (!node || typeof node.ID !== 'string' || !node.ID.trim()) {
            continue;
        }
        const x = coordLookup?.GetX(node.ID) ?? node.X ?? node.x;
        const y = coordLookup?.GetY(node.ID) ?? node.Y ?? node.y;
        const dto: GraphDiagramNodeDto = {
            ID: node.ID,
            Label: node.Label,
            ...(node.Category ? { Category: String(node.Category) } : {}),
            ...(node.ParentID !== undefined ? { ParentID: node.ParentID } : {}),
            ...(isFiniteCoordinate(x) && isFiniteCoordinate(y) ? { X: x, Y: y } : {}),
            ...(typeof node.Radius === 'number' && Number.isFinite(node.Radius) ? { Weight: node.Radius } : {}),
        };
        out.push(dto);
    }
    return out;
}

/**
 * Maps visible `GraphEdge` items to strictly allowlisted {@link GraphDiagramEdgeDto} objects.
 * Never spreads the input object or forwards `Data`.
 */
export function MapGraphEdgesToAllowlistedDtos(edges: readonly GraphEdge[]): GraphDiagramEdgeDto[] {
    const out: GraphDiagramEdgeDto[] = [];
    for (const edge of edges) {
        if (!edge || !edge.ID || !edge.SourceID || !edge.TargetID) {
            continue;
        }
        const dto: GraphDiagramEdgeDto = {
            ID: edge.ID,
            SourceID: edge.SourceID,
            TargetID: edge.TargetID,
            Directed: edge.Direction !== 'undirected',
            ...(edge.Label ? { Label: edge.Label } : {}),
            ...(edge.Style ? { LineStyle: edge.Style } : {}),
            ...(typeof edge.Weight === 'number' && Number.isFinite(edge.Weight) ? { Weight: edge.Weight } : {}),
        };
        out.push(dto);
    }
    return out;
}

/** Returns a concise human-readable scope description for the send confirmation preview (§5.8). */
export function FormatGraphScopeLabel(
    scope: GraphSubsetScopeKind,
    nodeCount: number,
    focusLabel?: string,
): string {
    switch (scope) {
        case 'multi-selection':
            return `Selected subgraph (${nodeCount} ${nodeCount === 1 ? 'node' : 'nodes'})`;
        case 'selected-edge':
            return 'Selected edge & endpoints';
        case 'single-node-neighborhood':
            return focusLabel ? `1-hop neighborhood of ${focusLabel}` : '1-hop neighborhood';
        case 'visible-graph':
            return 'Visible filtered graph';
    }
}

/**
 * Computes the §5.8 scope preview (scope, node/edge/cluster counts, default title, and
 * strictly allowlisted node/edge DTOs) from the active visible projection and selection.
 */
export function BuildGraphDiagramScopePreview(
    filteredNodes: readonly GraphNode[],
    visibleEdges: readonly GraphEdge[],
    selection: GraphProjectionSelectionInput,
    graphTitle: string,
    coordLookup?: GraphNodeCoordLookup,
    titleOverride?: string,
): GraphDiagramScopePreview {
    const allowlistedNodes = MapGraphNodesToAllowlistedDtos(filteredNodes, coordLookup);
    const allowlistedEdges = MapGraphEdgesToAllowlistedDtos(visibleEdges);
    const subset = ExtractAuthorizedGraphSubset(allowlistedNodes, allowlistedEdges, {
        SelectedNodeIDs: selection.SelectedNodeIds,
        SelectedEdgeID: selection.SelectedEdgeId ?? null,
    });

    const singleFocusId = subset.Scope === 'single-node-neighborhood' ? selection.SelectedNodeIds?.[0] : undefined;
    const focusLabel = singleFocusId
        ? subset.Nodes.find((n) => n.ID.toLowerCase() === singleFocusId.toLowerCase())?.Label
        : undefined;
    const baseTitle = (graphTitle || 'Knowledge Graph').trim() || 'Knowledge Graph';
    const computedDefaultTitle = buildDefaultDiagramTitle(baseTitle, subset.Scope, focusLabel);
    const resolvedTitle = (titleOverride ?? '').trim() || computedDefaultTitle;

    return {
        Scope: subset.Scope,
        ScopeLabel: FormatGraphScopeLabel(subset.Scope, subset.Nodes.length, focusLabel),
        Title: resolvedTitle,
        NodeCount: subset.Nodes.length,
        EdgeCount: subset.Edges.length,
        ClusterCount: subset.ClusterCount,
        OmittedEdgeCount: subset.OmittedEdgeCount,
        ClusterLabels: subset.Clusters.map((c) => c.Label),
        Nodes: subset.Nodes.map(copyAllowlistedNode),
        Edges: subset.Edges.map(copyAllowlistedEdge),
    };
}

/**
 * Converts an allowlisted, post-reauthorization graph subset into canonical MJ Diagram v2 JSON
 * via `@memberjunction/display-core`'s L0 `ExtractAuthorizedGraphSubset` + `ConvertGraphSubsetToDiagram`.
 */
export function ConvertAllowlistedGraphToDiagramJson(
    authorizedNodes: readonly GraphDiagramNodeDto[],
    authorizedEdges: readonly GraphDiagramEdgeDto[],
    options: GraphDiagramConversionOptions = {},
): GraphDiagramConversionPayload {
    const reExtracted = ExtractAuthorizedGraphSubset(
        authorizedNodes as readonly AuthorizedGraphNodeDto[],
        authorizedEdges as readonly AuthorizedGraphEdgeDto[],
    );
    const converted = ConvertGraphSubsetToDiagram(reExtracted, {
        Title: options.Title,
        DiagramID: options.DiagramID,
        Direction: options.Direction,
        CreateCategoryClusters: options.CreateCategoryClusters,
    });

    return {
        DocumentJson: JSON.stringify(converted.Document, null, 2),
        Scope: options.ScopeOverride ?? converted.Scope,
        Title: converted.Document.Title ?? options.Title ?? 'Knowledge Graph Diagram',
        NodeCount: converted.NodeCount,
        EdgeCount: converted.EdgeCount,
        ClusterCount: converted.ClusterCount,
        OmittedEdgeCount: converted.OmittedEdgeCount + (options.OmittedEdgeCountOffset ?? 0),
        RemappedNodeIds: converted.RemappedNodeIds,
        RemappedEdgeIds: converted.RemappedEdgeIds,
    };
}

function buildDefaultDiagramTitle(
    baseTitle: string,
    scope: GraphSubsetScopeKind,
    focusLabel?: string,
): string {
    switch (scope) {
        case 'multi-selection':
            return `${baseTitle} — Selected Subgraph`;
        case 'selected-edge':
            return `${baseTitle} — Relationship Focus`;
        case 'single-node-neighborhood':
            return focusLabel ? `${baseTitle} — ${focusLabel}` : `${baseTitle} — Neighborhood`;
        case 'visible-graph':
            return `${baseTitle} Diagram`;
    }
}

function copyAllowlistedNode(node: AuthorizedGraphNodeDto): GraphDiagramNodeDto {
    return {
        ID: node.ID,
        Label: node.Label,
        ...(node.Category !== undefined ? { Category: node.Category } : {}),
        ...(node.ParentID !== undefined ? { ParentID: node.ParentID } : {}),
        ...(node.X !== undefined ? { X: node.X } : {}),
        ...(node.Y !== undefined ? { Y: node.Y } : {}),
        ...(node.Weight !== undefined ? { Weight: node.Weight } : {}),
    };
}

function copyAllowlistedEdge(edge: AuthorizedGraphEdgeDto): GraphDiagramEdgeDto {
    return {
        ID: edge.ID,
        SourceID: edge.SourceID,
        TargetID: edge.TargetID,
        ...(edge.Label !== undefined ? { Label: edge.Label } : {}),
        ...(edge.Directed !== undefined ? { Directed: edge.Directed } : {}),
        ...(edge.LineStyle !== undefined ? { LineStyle: edge.LineStyle } : {}),
        ...(edge.Weight !== undefined ? { Weight: edge.Weight } : {}),
    };
}
