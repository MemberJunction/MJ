import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    ClampMaxPaths,
    GraphEngine,
    INVALID_HOPFIRST_MAXPATHS_MESSAGE,
    UNAVAILABLE_ENDPOINT_MESSAGE,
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
    /** Effective `MaxPaths` used after clamping into `1..5` (Finding 276). */
    MaxPathsUsed?: number;
    /** The concepts an endpoint fits about equally well, each with its graph, when `ResultCode` is `AMBIGUOUS_ENDPOINT`. */
    Candidates?: ConceptMatch[];
}

const NODE_LIMIT_NOTICE_PATTERN = /stopped at the \d+-node limit|stopped at the node limit/i;

/**
 * Action `Find Graph Path`: how two things are connected in the requested graphs (`GraphName` / `GraphNames`;
 * every active Canon graph the caller can see when neither is given — there is no default graph, D52).
 *
 * `From` and `To` are each a record (`{ EntityName, RecordID }`) or a concept (its name, a synonym, or
 * its ID). Each endpoint is resolved once across all the requested graphs through
 * {@link CanonGraphEngine.FindPathAcrossGraphs}; the best path (or top-k ranked paths up to 5 in
 * `'Weighted'` mode; `MaxPaths` is clamped to `1..5` and reported in `MaxPathsUsed`) the caller may
 * see is returned as JSON and as prompt text.
 *
 * Result codes:
 * - `SUCCESS`: a path was found (for `HopFirst`, a found path when `MaxNodes` was hit stays `SUCCESS`
 *   with a truncation note in `PromptText`, preserving backward compatibility — Finding 317).
 * - `NODE_LIMIT_REACHED`: no path found because search hit `MaxNodes`, or `Strategy='Weighted'` hit
 *   `MaxNodes` so ranked paths may not be globally optimal.
 * - `NO_PATH`: no connection the caller may see within the limits.
 * - `ENDPOINT_UNAVAILABLE`: the start or end is not an active entity you can read (worded identically
 *   for inactive entities and unreadable records so nothing leaks).
 * - `AMBIGUOUS_ENDPOINT`: an endpoint names several concepts about equally well, or a name found in more
 *   than one graph; `Candidates` lists them with their graphs so the agent can ask which one is meant.
 * - `ENDPOINT_NOT_FOUND`: an endpoint names no concept the caller may see.
 * - `INVALID_PARAMETER`: an invalid Strategy or unsupported combination (`Strategy='HopFirst'` with `MaxPaths > 1`).
 */
@RegisterClass(BaseAction, 'Find Graph Path')
export class FindGraphPathAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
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
            if (!(await GraphEngine.Instance.GetGraphForUser(name, contextUser, undefined, params.Provider, 'Read'))) {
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
        return this.buildResult(params, explicitLabel, result, traversalOptions);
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
        const rawMaxPaths = GetGraphActionNumber(params, 'MaxPaths', 1);
        const maxPaths = ClampMaxPaths(rawMaxPaths);
        // Finding 280: reject Strategy='HopFirst' combined with MaxPaths > 1 rather than silently running Weighted.
        if (strategy === 'HopFirst' && maxPaths > 1) {
            return {
                Failure: {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: `MaxPaths > 1 is not supported with Strategy 'HopFirst' (received MaxPaths=${Math.floor(rawMaxPaths)}). Use Strategy 'Weighted' to return multiple ranked paths, or set MaxPaths to 1.`,
                },
            };
        }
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
    private buildResult(
        params: RunActionParams,
        explicitGraphLabel: string | undefined,
        result: GraphPathRequestResult,
        traversalOptions: GraphTraversalOptions,
    ): FindGraphPathActionResult {
        const path: GraphPath = result.Path;
        const maxPathsUsed = ClampMaxPaths(traversalOptions.MaxPaths);
        const strategy: GraphPathStrategy = traversalOptions.Strategy ?? 'HopFirst';
        SetGraphActionOutput(params, 'MaxPathsUsed', maxPathsUsed);
        switch (result.Status) {
            case 'InvalidParameter':
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: path.Message ?? INVALID_HOPFIRST_MAXPATHS_MESSAGE,
                    MaxPathsUsed: maxPathsUsed,
                };
            case 'GraphNotFound':
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: explicitGraphLabel ? `Graph '${explicitGraphLabel}' was not found or is not active.` : 'No active graph was found.',
                    MaxPathsUsed: maxPathsUsed,
                };
            case 'AmbiguousEndpoint': {
                const names = result.Candidates.map((c) => `"${c.Node.Label}"`).join(', ');
                SetGraphActionOutput(params, 'Candidates', DescribeConceptCandidates(result.Candidates));
                return {
                    Success: false,
                    ResultCode: 'AMBIGUOUS_ENDPOINT',
                    Message: `${result.Endpoint} fits several concepts about equally well: ${names}. Ask which one is meant, then call again with ${result.Endpoint} set to the chosen candidate's concept ID (RecordID) or specify GraphName.`,
                    Candidates: result.Candidates,
                    MaxPathsUsed: maxPathsUsed,
                };
            }
            case 'EndpointNotFound':
                return {
                    Success: false,
                    ResultCode: 'ENDPOINT_NOT_FOUND',
                    Message: `${result.Endpoint ?? 'An endpoint'} does not name a concept that you can see.`,
                    MaxPathsUsed: maxPathsUsed,
                };
            case 'EndpointUnavailable':
                return this.endpointUnavailableResult(params, path, maxPathsUsed);
            default: {
                if (path.EndpointUnavailable === true) {
                    return this.endpointUnavailableResult(params, path, maxPathsUsed);
                }
                const limitReached =
                    result.Status === 'NodeLimitReached' ||
                    result.LimitReached === true ||
                    path.LimitReached === true;
                return this.pathResult(
                    params,
                    explicitGraphLabel,
                    result.GraphName,
                    path,
                    result.AlternativePaths,
                    maxPathsUsed,
                    limitReached,
                    strategy,
                    traversalOptions.MaxNodes,
                );
            }
        }
    }

    /**
     * Finding 277: unified result for an inactive or unreadable start/end entity, worded identically
     * for both causes so nothing leaks.
     */
    private endpointUnavailableResult(
        params: RunActionParams,
        path: GraphPath,
        maxPathsUsed: number,
    ): FindGraphPathActionResult {
        SetGraphActionOutput(params, 'Path', path);
        SetGraphActionOutput(params, 'Paths', []);
        SetGraphActionOutput(params, 'PromptText', UNAVAILABLE_ENDPOINT_MESSAGE);
        SetGraphActionOutput(params, 'HopCount', 0);
        return {
            Success: false,
            ResultCode: 'ENDPOINT_UNAVAILABLE',
            Message: UNAVAILABLE_ENDPOINT_MESSAGE,
            Path: path,
            Paths: [],
            PromptText: UNAVAILABLE_ENDPOINT_MESSAGE,
            HopCount: 0,
            MaxPathsUsed: maxPathsUsed,
        };
    }

    private pathResult(
        params: RunActionParams,
        explicitGraphLabel: string | undefined,
        searchedGraphName: string | undefined,
        path: GraphPath,
        alternativePaths: GraphPath[] | undefined,
        maxPathsUsed: number,
        limitReached: boolean,
        strategy: GraphPathStrategy,
        maxNodes: number | undefined,
    ): FindGraphPathActionResult {
        const allPaths: GraphPath[] = path.Found ? [path, ...(alternativePaths ?? [])] : [];
        let promptText =
            allPaths.length > 1
                ? GraphEngine.Instance.DescribePathsForPrompt(allPaths, params.Provider)
                : GraphEngine.Instance.DescribePathForPrompt(path, params.Provider);
        if (limitReached && !NODE_LIMIT_NOTICE_PATTERN.test(promptText)) {
            const budgetPart = maxNodes != null ? ` ${maxNodes}-node` : ' node';
            const notice = path.Found
                ? `Note: Search stopped at the${budgetPart} limit; the returned path${allPaths.length === 1 ? '' : 's'} may not be optimal.`
                : `Search stopped at the${budgetPart} limit; a path may exist beyond the node budget.`;
            promptText = path.Found ? `${promptText}\n\n> ${notice}` : `${promptText} ${notice}`.trim();
        }
        const hopCount = path.Found ? path.Edges.length : 0;
        SetGraphActionOutput(params, 'Path', path);
        SetGraphActionOutput(params, 'Paths', allPaths);
        SetGraphActionOutput(params, 'PromptText', promptText);
        SetGraphActionOutput(params, 'HopCount', hopCount);
        // Finding 317: for HopFirst, a found path when MaxNodes was hit stays SUCCESS (with the
        // truncation note in PromptText) so existing callers checking SUCCESS keep working;
        // NODE_LIMIT_REACHED is returned when no path is found at the limit, or for Weighted where
        // truncation may have omitted a better semantic path.
        const returnNodeLimitCode = limitReached && (!path.Found || strategy === 'Weighted');
        if (returnNodeLimitCode) {
            const budgetPart = maxNodes != null ? ` ${maxNodes}-node` : ' node';
            const message = path.Found
                ? promptText
                : `No connection found${explicitGraphLabel ? ` in '${searchedGraphName ?? explicitGraphLabel}'` : ''} because the search stopped at the${budgetPart} limit; a path may exist beyond the node budget.`;
            return {
                Success: true,
                ResultCode: 'NODE_LIMIT_REACHED',
                Message: message,
                Path: path,
                Paths: allPaths,
                PromptText: promptText,
                HopCount: hopCount,
                MaxPathsUsed: maxPathsUsed,
            };
        }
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
                MaxPathsUsed: maxPathsUsed,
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
            MaxPathsUsed: maxPathsUsed,
        };
    }
}
