import { BaseRemotableOperation } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, GraphFindPathOperation } from '@memberjunction/core-entities';
import type {
    GraphEdgeView,
    GraphFindPathEdge,
    GraphFindPathEndpoint,
    GraphFindPathInput,
    GraphFindPathNode,
    GraphFindPathOutput,
    GraphNodeView,
    GraphPathRequestResult,
    GraphTraversalOptions,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/**
 * Server implementation of the `Graph.FindPath` remote operation: the fewest-hop path between two
 * nodes of a semantic graph that the caller may see, through `CanonGraphEngine.FindPathAcrossGraphs`
 * (the same code the `Find Graph Path` action runs). With no `GraphName` every active Canon graph the
 * caller can read is searched and a name found in more than one comes back `AmbiguousEndpoint` (D52);
 * there is no default graph. A present-but-blank `GraphName` fails closed with `GraphNotFound`.
 *
 * No `Authorize` override: the operation is read-only, and every graph and node is checked as the
 * caller during the search, so a caller gets only what they could already read. A record the caller
 * cannot see gives the same `NoPath` answer as an unconnected one.
 */
@RegisterClass(BaseRemotableOperation, 'Graph.FindPath')
export class GraphFindPathServerOperation extends GraphFindPathOperation {
    public override readonly ExposureTier = 'Internal' as const;
    public override readonly RequiredScope = 'graph:read';
    protected async InternalExecute(input: GraphFindPathInput, provider: IMetadataProvider, user: UserInfo): Promise<GraphFindPathOutput> {
        if (!HasEndpoint(input?.From) || !HasEndpoint(input?.To)) {
            throw new Error('From and To are required: each is { EntityName, RecordID } or { Concept }.');
        }
        let requestedGraphs: string[] | undefined;
        if (input.GraphName !== undefined && input.GraphName !== null) {
            const trimmedGraphName = input.GraphName.trim();
            if (trimmedGraphName.length === 0) {
                return FindPathOutputOf(
                    {
                        Status: 'GraphNotFound',
                        Path: { Found: false, Nodes: [], Edges: [], PathWeight: 0, Message: 'No active graph name was provided.' },
                        Candidates: [],
                    },
                    provider,
                );
            }
            requestedGraphs = [trimmedGraphName];
        }
        const result = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            requestedGraphs,
            input.From,
            input.To,
            TraversalOptionsOf(input),
            user,
            provider,
        );
        return FindPathOutputOf(result, provider);
    }
}

/** True when the endpoint names a record or a concept. */
export function HasEndpoint(endpoint: GraphFindPathEndpoint | undefined): boolean {
    if (!endpoint) {
        return false;
    }
    const hasRecord = !!endpoint.EntityName?.trim() && !!endpoint.RecordID?.trim();
    return hasRecord || !!endpoint.Concept?.trim();
}

/** Traversal options for an operation input; the engine clamps depth and node limits. */
export function TraversalOptionsOf(input: GraphFindPathInput): GraphTraversalOptions {
    return {
        Direction: 'Both',
        Depth: input.Depth,
        MaxNodes: input.MaxNodes,
        EdgeTypes: input.EdgeTypes && input.EdgeTypes.length > 0 ? input.EdgeTypes : undefined,
        MinWeight: input.MinWeight != null && Number.isFinite(input.MinWeight) ? Math.max(0, Math.min(1, input.MinWeight)) : undefined,
        IncludeProposed: input.IncludeProposed === true,
    };
}

/** The wire form of an engine path result. */
export function FindPathOutputOf(result: GraphPathRequestResult, provider?: IMetadataProvider): GraphFindPathOutput {
    if (result.Status === 'InvalidParameter') {
        throw new Error(result.Path.Message ?? 'Invalid graph path search parameters.');
    }
    const wireStatus: GraphFindPathOutput['Status'] =
        result.Status === 'NodeLimitReached' || result.Status === 'EndpointUnavailable'
            ? 'NoPath'
            : result.Status;
    return {
        Status: wireStatus,
        Nodes: result.Path.Nodes.map(nodeOf),
        Edges: result.Path.Edges.map(edgeOf),
        PathWeight: result.Path.PathWeight,
        PromptText: wireStatus === 'Found' || wireStatus === 'NoPath' ? GraphEngine.Instance.DescribePathForPrompt(result.Path, provider) : '',
        Endpoint: result.Endpoint,
        Candidates: result.Candidates.map((c) => ({
            Name: c.Node.Label,
            RecordID: c.Node.RecordID,
            ...(c.GraphName ? { GraphName: c.GraphName } : {}),
            ...(c.GraphID ? { GraphID: c.GraphID } : {}),
            ...(c.Status ? { Status: c.Status } : {}),
            Description: c.Node.Description,
            Score: c.Score,
        })),
        Message: result.Path.Message,
        ...(result.Status === 'NodeLimitReached' || result.Path.LimitReached === true ? { LimitReached: true } : {}),
        ...(result.Status === 'EndpointUnavailable' ? { EndpointUnavailable: true } : {}),
    };
}

function nodeOf(node: GraphNodeView): GraphFindPathNode {
    return { Key: node.Key, EntityName: node.EntityName, RecordID: node.RecordID, Label: node.Label, Icon: node.Icon, Description: node.Description };
}

function edgeOf(edge: GraphEdgeView): GraphFindPathEdge {
    return {
        ID: edge.ID,
        TypeName: edge.TypeName,
        SourceEntityName: edge.Source.EntityName,
        SourceRecordID: edge.Source.RecordID,
        TargetEntityName: edge.Target.EntityName,
        TargetRecordID: edge.Target.RecordID,
        IsDirected: edge.IsDirected,
        Weight: edge.Weight,
        Description: edge.Description,
        Origin: edge.Origin,
        // Map Provisional edges onto Proposed on the existing wire contract until Wave 5.3 extends GraphFindPathEdge.
        Status: edge.Status === 'Provisional' ? 'Proposed' : edge.Status,
    };
}

/** Tree-shaking anchor — referenced so bundlers retain the `@RegisterClass` registration. */
export function LoadGraphFindPathServerOperation(): void {
    // intentionally empty
}
