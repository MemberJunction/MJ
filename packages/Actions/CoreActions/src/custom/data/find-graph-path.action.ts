import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    ClampMaxPaths,
    GraphEngine,
    type ConceptMatch,
    type GraphEndpointInput,
    type GraphPath,
    type GraphPathRequestResult,
    type GraphPathStrategy,
    type GraphTraversalOptions,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    DescribeConceptCandidates,
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionParam,
    GetGraphActionString,
    GetGraphActionWeight,
    ParseGraphActionStringList,
    ParseGraphEndpoint,
    ResolveRequestedGraphScope,
    SetGraphActionOutput,
} from './graph-action-params';

/** Result returned by {@link FindGraphPathAction}. */
export interface FindGraphPathActionResult extends ActionResultSimple {
    Path?: GraphPath;
    /** Top-k ranked paths when `MaxPaths > 1` or `Strategy = 'Weighted'` (MJ #6956). */
    Paths?: GraphPath[];
    PromptText?: string;
    HopCount?: number;
    /** The concepts an endpoint fits about equally well, each with its graph, when `ResultCode` is `AMBIGUOUS_ENDPOINT`. */
    Candidates?: ConceptMatch[];
}

/**
 * Action `Find Graph Path`: how two things are connected in the requested graphs (`GraphName` / `GraphNames`;
 * every active Canon graph the caller can see when neither is given — there is no default graph, D52).
 *
 * `From` and `To` are each a record (`{ EntityName, RecordID }`) or a concept (its name, a synonym, or
 * its ID). Each endpoint is resolved once across all the requested graphs through
 * {@link CanonGraphEngine.FindPathAcrossGraphs}; the fewest-hop path the caller may see is returned as JSON
 * and as prompt text.
 *
 * Result codes:
 * - `SUCCESS`: a path was found.
 * - `NO_PATH`: no connection the caller may see within the limits. An answer, not an error; a
 *   record the caller cannot see gives this same answer.
 * - `AMBIGUOUS_ENDPOINT`: an endpoint names several concepts about equally well, or a name found in more
 *   than one graph; `Candidates` lists them with their graphs so the agent can ask which one is meant.
 * - `ENDPOINT_NOT_FOUND`: an endpoint names no concept the caller may see.
 */
@RegisterClass(BaseAction, 'Find Graph Path')
export class FindGraphPathAction extends BaseAction {
    private static readonly MAX_DEPTH = 4;
    private static readonly MAX_NODES_CAP = 200;

    protected async InternalRunAction(params: RunActionParams): Promise<FindGraphPathActionResult> {
        try {
            if (!params.ContextUser) {
                return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContextUser is required to run Find Graph Path.' };
            }
            const from = ParseGraphEndpoint(GetGraphActionParam(params, 'From'));
            const to = ParseGraphEndpoint(GetGraphActionParam(params, 'To'));
            if (!from || !to) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Both From and To are required: each is a concept name or ID, or an object { EntityName, RecordID }.',
                };
            }
            const scope = await this.resolveScope(params, params.ContextUser);
            if ('Failure' in scope) {
                return scope.Failure;
            }
            const parsedOptions = this.buildTraversalOptions(params);
            if ('Failure' in parsedOptions) {
                return parsedOptions.Failure;
            }
            return this.searchRequestedGraphs(params, scope.Explicit, scope.GraphNames, from, to, parsedOptions.Options, params.ContextUser);
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`FindGraphPathAction failed: ${msg}`);
            return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: `Find Graph Path failed: ${msg}` };
        }
    }

    private async resolveScope(
        params: RunActionParams,
        contextUser: UserInfo,
    ): Promise<{ Explicit: boolean; GraphNames: string[] | undefined } | { Failure: FindGraphPathActionResult }> {
        await CanonGraphEngine.Instance.EnsureConfigured(contextUser, params.Provider);
        const scope = ResolveRequestedGraphScope(params);
        if (!scope.Explicit) {
            return { Explicit: false, GraphNames: undefined };
        }
        if (scope.Names.length === 0) {
            return { Failure: { Success: false, ResultCode: 'GRAPH_NOT_FOUND', Message: 'No active graph names were provided.' } };
        }
        for (const name of scope.Names) {
            if (!GraphEngine.Instance.GetGraph(name)) {
                return { Failure: { Success: false, ResultCode: 'GRAPH_NOT_FOUND', Message: `Graph '${name}' was not found or is not active.` } };
            }
        }
        return { Explicit: true, GraphNames: scope.Names };
    }

    /**
     * Resolves each endpoint once across every requested graph (or every active Canon graph the
     * caller can read when `graphNames` is omitted, decided by {@link CanonGraphEngine}) and searches
     * only when both resolve to a single node (D52 / Findings 54, 66, 67).
     */
    private async searchRequestedGraphs(
        params: RunActionParams,
        explicit: boolean,
        graphNames: string[] | undefined,
        from: GraphEndpointInput,
        to: GraphEndpointInput,
        traversalOptions: GraphTraversalOptions,
        contextUser: UserInfo,
    ): Promise<FindGraphPathActionResult> {
        const result = await CanonGraphEngine.Instance.FindPathAcrossGraphs(graphNames, from, to, traversalOptions, contextUser, params.Provider);
        const explicitLabel = explicit && graphNames ? graphNames.join(', ') : undefined;
        return this.buildResult(params, explicitLabel, result);
    }

    private buildTraversalOptions(
        params: RunActionParams,
    ): { Options: GraphTraversalOptions } | { Failure: FindGraphPathActionResult } {
        const depth = GetGraphActionNumber(params, 'Depth', FindGraphPathAction.MAX_DEPTH);
        const maxNodes = GetGraphActionNumber(params, 'MaxNodes', FindGraphPathAction.MAX_NODES_CAP);
        const rawStrategy = GetGraphActionString(params, 'Strategy');
        let strategy: GraphPathStrategy = 'HopFirst';
        if (rawStrategy) {
            const norm = rawStrategy.toLowerCase();
            if (norm === 'hopfirst') {
                strategy = 'HopFirst';
            } else if (norm === 'weighted') {
                strategy = 'Weighted';
            } else {
                return {
                    Failure: {
                        Success: false,
                        ResultCode: 'INVALID_PARAMETER',
                        Message: `Strategy must be 'HopFirst' or 'Weighted' (received '${rawStrategy}').`,
                    },
                };
            }
        }
        const maxPaths = ClampMaxPaths(GetGraphActionNumber(params, 'MaxPaths', 1));
        return {
            Options: {
                Depth: Math.max(1, Math.min(FindGraphPathAction.MAX_DEPTH, Math.floor(depth))),
                MaxNodes: Math.max(1, Math.min(FindGraphPathAction.MAX_NODES_CAP, Math.floor(maxNodes))),
                Direction: 'Both',
                EdgeTypes: ParseGraphActionStringList(GetGraphActionParam(params, 'EdgeTypes')),
                MinWeight: GetGraphActionWeight(params, 'MinWeight'),
                IncludeProposed: GetGraphActionBoolean(params, 'IncludeProposed', false),
                Strategy: strategy,
                MaxPaths: maxPaths,
            },
        };
    }

    /** Map the engine's outcome to the result code an agent reads. */
    private buildResult(params: RunActionParams, explicitGraphLabel: string | undefined, result: GraphPathRequestResult): FindGraphPathActionResult {
        const path = result.Path;
        switch (result.Status) {
            case 'GraphNotFound':
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: explicitGraphLabel ? `Graph '${explicitGraphLabel}' was not found or is not active.` : 'No active graph was found.',
                };
            case 'AmbiguousEndpoint': {
                const names = result.Candidates.map((c) => `"${c.Node.Label}"`).join(', ');
                SetGraphActionOutput(params, 'Candidates', DescribeConceptCandidates(result.Candidates));
                return {
                    Success: false,
                    ResultCode: 'AMBIGUOUS_ENDPOINT',
                    Message: `${result.Endpoint} fits several concepts about equally well: ${names}. Ask which one is meant, then call again with ${result.Endpoint} set to the chosen candidate's concept ID (RecordID) or specify GraphName.`,
                    Candidates: result.Candidates,
                };
            }
            case 'EndpointNotFound':
                return { Success: false, ResultCode: 'ENDPOINT_NOT_FOUND', Message: `${result.Endpoint ?? 'An endpoint'} does not name a concept that you can see.` };
            default:
                return this.pathResult(params, explicitGraphLabel, result.GraphName, path, result.AlternativePaths);
        }
    }

    private pathResult(
        params: RunActionParams,
        explicitGraphLabel: string | undefined,
        searchedGraphName: string | undefined,
        path: GraphPath,
        alternativePaths?: GraphPath[],
    ): FindGraphPathActionResult {
        const allPaths: GraphPath[] = path.Found ? [path, ...(alternativePaths ?? [])] : [];
        const promptText =
            allPaths.length > 1
                ? GraphEngine.Instance.DescribePathsForPrompt(allPaths, params.Provider)
                : GraphEngine.Instance.DescribePathForPrompt(path, params.Provider);
        const hopCount = path.Found ? path.Edges.length : 0;
        SetGraphActionOutput(params, 'Path', path);
        SetGraphActionOutput(params, 'Paths', allPaths);
        SetGraphActionOutput(params, 'PromptText', promptText);
        SetGraphActionOutput(params, 'HopCount', hopCount);
        if (!path.Found) {
            const scopeSuffix = explicitGraphLabel ? ` in '${searchedGraphName ?? explicitGraphLabel}'` : '';
            const detail = path.Message ? ` ${path.Message}` : '';
            return {
                Success: true,
                ResultCode: 'NO_PATH',
                Message: `No connection found${scopeSuffix} between the two endpoints.${detail}`.trim(),
                Path: path,
                Paths: [],
                PromptText: promptText,
                HopCount: 0,
            };
        }
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: promptText,
            Path: path,
            Paths: allPaths,
            PromptText: promptText,
            HopCount: hopCount,
        };
    }
}
