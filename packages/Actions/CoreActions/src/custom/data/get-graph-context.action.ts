import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    CanonContextResolver,
    FilterUsableCanonGraphs,
    IsCanonContextResolverEnabled,
    type CanonAnswerability,
    type CanonContextBudgetStats,
} from '@memberjunction/ai-agents';
import { LogError, LogWarning, Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    ComputeTermCoverageScore,
    GraphEngine,
    IsConceptEffectiveAsOf,
    IsGraphConceptStatusVisible,
    ResolveEffectiveAsOfDate,
    type ConceptMatch,
    type ConceptResolution,
    type FindConceptsOptions,
    type GraphNodeRef,
    type GraphSubgraph,
    type GraphTraversalOptions,
    type MJAuditLogEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    DescribeConceptCandidates,
    GetGraphActionBoolean,
    GetGraphActionDate,
    GetGraphActionNumber,
    GetGraphActionParam,
    GetGraphActionString,
    GetGraphActionWeight,
    ParseGraphActionItemList,
    ParseGraphActionStringList,
    ParseGraphRecordRef,
    ResolveRequestedGraphScope,
    SetGraphActionOutput,
} from './graph-action-params';

/** Audit Log Type name recorded when `Get Graph Context` resolves to `NO_MATCH`. */
export const GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE = 'Graph Context No Match';
/** Audit Log Type name recorded when `Get Graph Context` resolves to `AMBIGUOUS_CONCEPT`. */
export const GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE = 'Graph Context Ambiguous Concept';

/**
 * Result returned by {@link GetGraphContextAction}.
 */
export interface GetGraphContextActionResult extends ActionResultSimple {
    Subgraph?: GraphSubgraph;
    PromptText?: string;
    NodeCount?: number;
    EdgeCount?: number;
    /** How the question and concept seeds resolved: `Matched`, `Ambiguous`, `NoMatch`, or `NoAccess`. */
    Resolution?: 'Matched' | 'Ambiguous' | 'NoMatch' | 'NoAccess';
    /** The concepts the question (or a concept seed) fits about equally well, when ambiguous. */
    Candidates?: ConceptMatch[];
    /** Semantic coverage score in `[0, 1]` (D44) when concepts were resolved semantically. */
    CoverageScore?: number;
    /** Structured D44 answerability returned when the host Canon context resolver flag is enabled. */
    Answerability?: CanonAnswerability;
    /** D38 budget & cap stats returned when routed through `CanonContextResolver` (Finding 487). */
    BudgetStats?: CanonContextBudgetStats;
}

/** Seeds resolved from the inputs, and any concepts a piece of text fitted equally well. */
interface ResolvedSeeds {
    Seeds: GraphNodeRef[];
    Ambiguous: ConceptMatch[];
    Resolutions: ConceptResolution[];
    UnavailableReasons: string[];
}

type GapAlertResolution = 'NO_MATCH' | 'AMBIGUOUS_CONCEPT';

/**
 * Permission-safe candidate reference stored in `MJ: Audit Logs`.
 * Intentionally carries ONLY `RecordID` and `Score` — never concept names or descriptions —
 * so readers of audit logs cannot read graph text outside the graph's access rules.
 */
interface GraphGapAlertCandidate {
    RecordID: string;
    Score: number;
}

interface GraphGapAlertDetails {
    graphName: string;
    question: string | null;
    resolution: GapAlertResolution;
    candidates: GraphGapAlertCandidate[];
    userId: string;
}

/**
 * Action that expands a bounded semantic subgraph from the requested graphs (`GraphName` / `GraphNames`;
 * every active Canon graph the caller can see when neither is given — there is no default graph, D52)
 * starting from a natural-language `Question` (resolved via `CanonGraphEngine.Instance.ResolveConcepts`)
 * and/or explicit `Seeds` (`[{ EntityName, RecordID }]` or concept names).
 *
 * Result codes tell an agent what kind of answer it got:
 * - `SUCCESS`: the inputs resolved and the context is returned.
 * - `AMBIGUOUS_CONCEPT`: the text fits several concepts about equally well (including one name found in
 *   several graphs). The context covers all of them and `Candidates` lists them with their graphs, so the
 *   agent can ask which one is meant instead of guessing.
 * - `NO_MATCH`: nothing the caller may see matched. This is an answer, not an error.
 * - `ACCESS_DENIED`: the caller does not have permission to read the requested graph; never logged as a gap.
 */
@RegisterClass(BaseAction, 'Get Graph Context')
export class GetGraphContextAction extends BaseAction {
    public static readonly AuthorizesCaller = true;
    private static readonly DEFAULT_DEPTH = 2;
    private static readonly MAX_DEPTH = 4;
    private static readonly DEFAULT_MAX_NODES = 50;
    private static readonly MAX_NODES_CAP = 200;
    private static readonly QUESTION_SEEDS = 5;
    private static readonly SEED_TEXT_MATCHES = 3;
    private static readonly MAX_AUDIT_DESCRIPTION_LENGTH = 1000; // Caps summary length in AuditLog.Description
    private static readonly MAX_AUDIT_QUESTION_LENGTH = 500; // Caps stored caller question text written as System user so untrusted input cannot bloat AuditLog.Details
    private static readonly GAP_ALERT_WRITE_TIMEOUT_MS = 2000; // Bounds inline wait for gap-alert audit writes so slow inserts never stall action responses

    protected async InternalRunAction(params: RunActionParams): Promise<GetGraphContextActionResult> {
        try {
            if (!params.ContextUser) {
                return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContextUser is required to run Get Graph Context.' };
            }

            // GraphEngine is lazily configured; on a server it loads as the system user, and every graph
            // and node it returns is checked as ContextUser.
            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, params.Provider);

            const scope = ResolveRequestedGraphScope(params);
            if (scope.Explicit) {
                if (scope.Names.length === 0) {
                    return {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: 'No active graph names were provided.',
                    };
                }
                const provider = params.Provider ?? Metadata.Provider;
                const graphsEntity = provider?.EntityByName('MJ: Graphs');
                const canReadGraphsEntity = graphsEntity ? Boolean(graphsEntity.GetUserPermisions(params.ContextUser)?.CanRead) : true;
                if (!canReadGraphsEntity) {
                    const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
                    SetGraphActionOutput(params, 'Subgraph', emptySubgraph);
                    SetGraphActionOutput(params, 'PromptText', '');
                    SetGraphActionOutput(params, 'NodeCount', 0);
                    SetGraphActionOutput(params, 'EdgeCount', 0);
                    SetGraphActionOutput(params, 'Candidates', []);
                    SetGraphActionOutput(params, 'Resolution', 'NoAccess');
                    return {
                        Success: true,
                        ResultCode: 'ACCESS_DENIED',
                        Resolution: 'NoAccess',
                        Subgraph: emptySubgraph,
                        PromptText: '',
                        NodeCount: 0,
                        EdgeCount: 0,
                        Candidates: [],
                        Message: `Caller does not have permission to read requested graph(s): ${scope.Names.join(', ')}.`,
                    };
                }
                for (const name of scope.Names) {
                    if (!(await GraphEngine.Instance.GetGraphForUser(name, params.ContextUser, undefined, params.Provider, 'Read'))) {
                        return { Success: false, ResultCode: 'GRAPH_NOT_FOUND', Message: `Graph '${name}' was not found or is not active.` };
                    }
                }
            }
            const question = GetGraphActionString(params, 'Question');
            const rawSeeds = GetGraphActionParam(params, 'Seeds');
            if (!question && ParseGraphActionItemList(rawSeeds).length === 0) {
                return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'Either Question or Seeds must be provided to Get Graph Context.' };
            }

            const asOfDate = GetGraphActionDate(params, 'AsOfDate');
            if (asOfDate.Provided && !asOfDate.Valid) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: "Parameter 'AsOfDate' must be a valid ISO date or timestamp with timezone offset (for example, '2024-06-15' or '2024-06-15T00:00:00Z').",
                };
            }
            // Findings 247 & 249: resolve "now" ONCE per action call when AsOfDate is omitted, and preserve
            // date-only strings verbatim so action and engine agree on whole-UTC-day overlap semantics.
            const effectiveAsOf: Date | string = asOfDate.Provided && asOfDate.AsOfValue !== undefined
                ? asOfDate.AsOfValue
                : ResolveEffectiveAsOfDate(undefined);

            const visibleGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(
                scope.Explicit ? scope.Names : undefined,
                params.ContextUser,
                { Provider: params.Provider },
            );
            if (visibleGraphs.length === 0) {
                const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
                SetGraphActionOutput(params, 'Subgraph', emptySubgraph);
                SetGraphActionOutput(params, 'PromptText', '');
                SetGraphActionOutput(params, 'NodeCount', 0);
                SetGraphActionOutput(params, 'EdgeCount', 0);
                SetGraphActionOutput(params, 'Candidates', []);
                if (!scope.Explicit) {
                    const hasSemanticProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider() !== null;
                    SetGraphActionOutput(params, 'Resolution', 'NoMatch');
                    if (hasSemanticProvider) {
                        SetGraphActionOutput(params, 'CoverageScore', 0);
                    }
                    return {
                        Success: true,
                        ResultCode: 'NO_MATCH',
                        Resolution: 'NoMatch',
                        Subgraph: emptySubgraph,
                        PromptText: '',
                        NodeCount: 0,
                        EdgeCount: 0,
                        Candidates: [],
                        ...(hasSemanticProvider ? { CoverageScore: 0 } : {}),
                        Message: 'No matching graph nodes found for the supplied inputs.',
                    };
                }
                const deniedNames = scope.Names.join(', ');
                SetGraphActionOutput(params, 'Resolution', 'NoAccess');
                return {
                    Success: true,
                    ResultCode: 'ACCESS_DENIED',
                    Resolution: 'NoAccess',
                    Subgraph: emptySubgraph,
                    PromptText: '',
                    NodeCount: 0,
                    EdgeCount: 0,
                    Candidates: [],
                    Message: `Caller does not have access to graph '${deniedNames}'.`,
                };
            }

            const options = this.buildTraversalOptions(params, effectiveAsOf);
            const visibleGraphNames = visibleGraphs.map((g) => g.Name);
            // Finding 485: model-controlled `UseCanonContextResolver` may opt OUT (`false`), NEVER opt IN.
            // Enabling CanonContextResolver is controlled solely by the single host setting/env flag.
            const rawUseCanonParam = GetGraphActionParam(params, 'UseCanonContextResolver');
            const explicitlyOptedOut =
                rawUseCanonParam === false ||
                (typeof rawUseCanonParam === 'string' && rawUseCanonParam.trim().toLowerCase() === 'false');
            const useCanonResolver = explicitlyOptedOut
                ? false
                : await IsCanonContextResolverEnabled(params.ContextUser, params.Provider);
            if (useCanonResolver) {
                return await this.runViaCanonContextResolver(params, scope, visibleGraphs, question, rawSeeds, options);
            }
            const conceptSearch: FindConceptsOptions = {
                GraphNames: visibleGraphNames,
                IncludeProposed: options.IncludeProposed === true,
                AsOfDate: effectiveAsOf,
                provider: params.Provider,
            };
            const visibleGraphIds = new UUIDSet(visibleGraphs.map((g) => g.ID));
            // Wave 7 D38 / ADV-1: lazily load concepts for only the visible graphs in scope before
            // seed resolution and multi-graph expansion (Config() no longer preloads all concepts).
            await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
                visibleGraphs.map((g) => g.ID),
                params.ContextUser,
                params.Provider,
            );
            const resolved = await this.resolveSeeds(visibleGraphs, visibleGraphIds, question, rawSeeds, conceptSearch, params);
            const subgraph = await this.expandVisibleGraphs(visibleGraphs, resolved.Seeds, options, params);
            const explicitLabel = scope.Explicit ? scope.Names.join(', ') : undefined;
            const result = this.buildResult(params, explicitLabel, question, subgraph, resolved);
            await this.logGapAlertBounded(result, this.selectGapAlertGraph(result, visibleGraphs), question, params.ContextUser, params.Provider);
            return result;
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`GetGraphContextAction failed: ${msg}`);
            return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: `Get Graph Context failed: ${msg}` };
        }
    }

    /**
     * The graph a gap alert is recorded against. With several graphs in scope no graph is preferred (D52):
     * an ambiguous result is recorded against the graph of its first candidate, and anything else against
     * the first graph the request covered.
     */
    private selectGapAlertGraph(result: GetGraphContextActionResult, visibleGraphs: readonly MJGraphEntity[]): MJGraphEntity {
        const byId = new UUIDMap<MJGraphEntity>();
        for (const g of visibleGraphs) {
            byId.Set(g.ID, g);
        }
        for (const candidate of result.Candidates ?? []) {
            const graph = candidate.GraphID ? byId.Get(candidate.GraphID) : undefined;
            if (graph) {
                return graph;
            }
        }
        return visibleGraphs[0];
    }

    private buildTraversalOptions(params: RunActionParams, asOfDate?: Date | string): GraphTraversalOptions {
        const depth = GetGraphActionNumber(params, 'Depth', GetGraphContextAction.DEFAULT_DEPTH);
        const maxNodes = GetGraphActionNumber(params, 'MaxNodes', GetGraphContextAction.DEFAULT_MAX_NODES);
        return {
            Depth: Math.max(1, Math.min(GetGraphContextAction.MAX_DEPTH, Math.floor(depth))),
            MaxNodes: Math.max(1, Math.min(GetGraphContextAction.MAX_NODES_CAP, Math.floor(maxNodes))),
            Direction: 'Both',
            EdgeTypes: ParseGraphActionStringList(GetGraphActionParam(params, 'EdgeTypes')),
            MinWeight: GetGraphActionWeight(params, 'MinWeight'),
            IncludeProposed: GetGraphActionBoolean(params, 'IncludeProposed', false),
            ...(asOfDate !== undefined ? { AsOfDate: asOfDate } : {}),
        };
    }

    private buildResult(
        params: RunActionParams,
        explicitGraphLabel: string | undefined,
        question: string | undefined,
        subgraph: GraphSubgraph,
        resolved: ResolvedSeeds,
    ): GetGraphContextActionResult {
        const promptText = GraphEngine.Instance.DescribeForPrompt(subgraph);
        const nodeCount = subgraph.Nodes.length;
        const edgeCount = subgraph.Edges.length;
        const resolution: GetGraphContextActionResult['Resolution'] =
            resolved.Ambiguous.length > 0 ? 'Ambiguous' : nodeCount > 0 ? 'Matched' : 'NoMatch';

        const semanticResolutions = resolved.Resolutions.filter((r) => r.CoverageScore !== undefined);
        const coverageScore: number | undefined =
            semanticResolutions.length === 0
                ? undefined
                : semanticResolutions.length === 1
                    ? semanticResolutions[0].CoverageScore
                    : ComputeTermCoverageScore(semanticResolutions);

        SetGraphActionOutput(params, 'Subgraph', subgraph);
        SetGraphActionOutput(params, 'PromptText', promptText);
        SetGraphActionOutput(params, 'NodeCount', nodeCount);
        SetGraphActionOutput(params, 'EdgeCount', edgeCount);
        SetGraphActionOutput(params, 'Resolution', resolution);
        SetGraphActionOutput(params, 'Candidates', DescribeConceptCandidates(resolved.Ambiguous));
        if (coverageScore !== undefined) {
            SetGraphActionOutput(params, 'CoverageScore', coverageScore);
        }

        const base = {
            Subgraph: subgraph,
            PromptText: promptText,
            NodeCount: nodeCount,
            EdgeCount: edgeCount,
            Resolution: resolution,
            Candidates: resolved.Ambiguous,
            ...(coverageScore !== undefined ? { CoverageScore: coverageScore } : {}),
        };
        if (resolution === 'Ambiguous') {
            const names = resolved.Ambiguous.map((c) => `"${c.Node.Label}"`).join(', ');
            const subject = question ? `"${question}"` : 'A concept seed';
            return {
                ...base,
                Success: true,
                ResultCode: 'AMBIGUOUS_CONCEPT',
                Message:
                    `${subject} fits several concepts about equally well: ${names}. The context below covers all of them. ` +
                    `Ask which one is meant, or call again with Seeds set to the chosen candidate's concept ID (RecordID) or specify GraphName.\n\n${promptText}`,
            };
        }
        if (resolution === 'NoMatch') {
            const scopeSuffix = explicitGraphLabel ? ` in '${explicitGraphLabel}'` : '';
            const unavailableSuffix = resolved.UnavailableReasons.length > 0 ? ` ${resolved.UnavailableReasons[0]}` : '';
            return {
                ...base,
                Success: true,
                ResultCode: 'NO_MATCH',
                Message: `No matching graph nodes found${scopeSuffix} for the supplied inputs.${subgraph.Message ? ` ${subgraph.Message}` : ''}${unavailableSuffix}`,
            };
        }
        return { ...base, Success: true, ResultCode: 'SUCCESS', Message: promptText };
    }

    private async expandVisibleGraphs(
        visibleGraphs: readonly MJGraphEntity[],
        seeds: readonly GraphNodeRef[],
        options: GraphTraversalOptions,
        params: RunActionParams,
    ): Promise<GraphSubgraph> {
        if (seeds.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        if (visibleGraphs.length === 1) {
            return GraphEngine.Instance.Subgraph(visibleGraphs[0].Name, [...seeds], options, params.ContextUser, params.Provider);
        }
        const scopedConcepts = visibleGraphs.flatMap((g) => GraphEngine.Instance.ConceptsForGraph(g.ID, params.Provider));
        const conceptById = IndexByUUID(
            scopedConcepts.length > 0 ? scopedConcepts : GraphEngine.Instance.GetConceptsForProvider(params.Provider),
        );
        const unscopedSeeds: GraphNodeRef[] = [];
        const seedsByGraphId = new UUIDMap<GraphNodeRef[]>();
        for (const seed of seeds) {
            const concept =
                seed.EntityName.trim().toLowerCase() === 'mj: graph concepts' ? conceptById.Get(seed.RecordID) : undefined;
            if (!concept) {
                unscopedSeeds.push(seed);
            } else {
                const list = seedsByGraphId.Get(concept.GraphID) ?? [];
                list.push(seed);
                seedsByGraphId.Set(concept.GraphID, list);
            }
        }
        const subgraphs: GraphSubgraph[] = [];
        for (const g of visibleGraphs) {
            const graphSeeds = [...unscopedSeeds, ...(seedsByGraphId.Get(g.ID) ?? [])];
            if (graphSeeds.length > 0) {
                subgraphs.push(await GraphEngine.Instance.Subgraph(g.Name, graphSeeds, options, params.ContextUser, params.Provider));
            }
        }
        if (subgraphs.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        if (subgraphs.length === 1) {
            return subgraphs[0];
        }
        const nodeMap = new Map(subgraphs.flatMap((sg) => sg.Nodes.map((n) => [n.Key, n])));
        const edgeMap = new Map(subgraphs.flatMap((sg) => sg.Edges.map((e) => [e.ID, e])));
        const messages = subgraphs.map((sg) => sg.Message).filter((m): m is string => Boolean(m));
        return {
            Nodes: Array.from(nodeMap.values()),
            Edges: Array.from(edgeMap.values()),
            ...(messages.length > 0 ? { Message: messages.join(' ') } : {}),
        };
    }

    private async resolveSeeds(
        visibleGraphs: readonly MJGraphEntity[],
        graphIds: UUIDSet,
        question: string | undefined,
        rawSeeds: unknown,
        conceptSearch: FindConceptsOptions,
        params: RunActionParams,
    ): Promise<ResolvedSeeds> {
        const result: ResolvedSeeds = { Seeds: [], Ambiguous: [], Resolutions: [], UnavailableReasons: [] };
        const seenKeys = new Set<string>();
        const pushSeed = (ref: GraphNodeRef): void => {
            const key = `${ref.EntityName.trim().toLowerCase()}:${ref.RecordID.trim().toLowerCase()}`;
            if (!seenKeys.has(key)) {
                seenKeys.add(key);
                result.Seeds.push(ref);
            }
        };
        if (question) {
            await this.addTextSeeds(question, GetGraphContextAction.QUESTION_SEEDS, conceptSearch, params, result, pushSeed);
        }
        const scopedConcepts = visibleGraphs.flatMap((g) => GraphEngine.Instance.ConceptsForGraph(g.ID, params.Provider));
        const providerConcepts = GraphEngine.Instance.GetConceptsForProvider(params.Provider);
        const allConceptsById = IndexByUUID(providerConcepts);
        const conceptsById = IndexByUUID(
            scopedConcepts.length > 0
                ? scopedConcepts
                : providerConcepts.filter((c) => graphIds.Has(c.GraphID)),
        );
        const provider = params.Provider ?? GraphEngine.Instance.ProviderToUse;
        for (const item of ParseGraphActionItemList(rawSeeds)) {
            const record = ParseGraphRecordRef(item);
            if (record) {
                if (record.EntityName.trim().toLowerCase() === 'mj: graph concepts') {
                    const owning = conceptsById.Get(record.RecordID) ?? allConceptsById.Get(record.RecordID);
                    if (owning) {
                        if (!graphIds.Has(owning.GraphID)) {
                            continue;
                        }
                    } else if (provider) {
                        // ADV-1: Under D38 lazy loading, an uncached concept ID may belong to an out-of-scope
                        // graph. Probe its owning GraphID and drop the seed if outside `graphIds` or unresolvable.
                        const probe = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphID: string }>(
                            {
                                EntityName: 'MJ: Graph Concepts',
                                ExtraFilter: `[ID] = '${EscapeSQLString(record.RecordID)}'`,
                                Fields: ['ID', 'GraphID'],
                                MaxRows: 1,
                                SkipTotalRowCount: true,
                                ResultType: 'simple',
                            },
                            params.ContextUser,
                        );
                        const row = probe.Success && Array.isArray(probe.Results) ? probe.Results[0] : undefined;
                        if (row && !graphIds.Has(row.GraphID)) {
                            continue;
                        }
                    }
                }
                pushSeed(record);
            } else if (typeof item === 'string' && item.trim()) {
                const text = item.trim();
                const byId = conceptsById.Get(text);
                if (byId) {
                    if (
                        IsGraphConceptStatusVisible(byId.Status, conceptSearch.IncludeProposed === true) &&
                        IsConceptEffectiveAsOf(byId.EffectiveFrom, byId.EffectiveTo, conceptSearch.AsOfDate)
                    ) {
                        pushSeed({ EntityName: 'MJ: Graph Concepts', RecordID: byId.ID });
                    }
                } else {
                    await this.addTextSeeds(text, GetGraphContextAction.SEED_TEXT_MATCHES, conceptSearch, params, result, pushSeed);
                }
            }
        }
        return result;
    }

    /** Seed from concepts matching `text`: the tied candidates when ambiguous, else the best `limit`. */
    private async addTextSeeds(
        text: string,
        limit: number,
        conceptSearch: FindConceptsOptions,
        params: RunActionParams,
        result: ResolvedSeeds,
        pushSeed: (ref: GraphNodeRef) => void,
    ): Promise<void> {
        const useSemantic = CanonGraphEngine.Instance.GetSemanticSearchProvider() !== null;
        const resolution = useSemantic
            ? await CanonGraphEngine.Instance.ResolveConceptsSemantic(
                  text,
                  params.ContextUser,
                  conceptSearch.Provider ?? conceptSearch.provider,
                  {
                      GraphName: conceptSearch.GraphName,
                      GraphNames: conceptSearch.GraphNames,
                      AudienceReaders: conceptSearch.AudienceReaders,
                      IncludeProposed: conceptSearch.IncludeProposed,
                      ...(conceptSearch.AsOfDate !== undefined ? { AsOfDate: conceptSearch.AsOfDate } : {}),
                  },
              )
            : await CanonGraphEngine.Instance.ResolveConcepts(text, params.ContextUser, conceptSearch);
        result.Resolutions.push(resolution);
        if (resolution.UnavailableReason) {
            result.UnavailableReasons.push(resolution.UnavailableReason);
        }
        const chosen = resolution.Status === 'Ambiguous' ? resolution.Candidates : resolution.Matches.slice(0, limit);
        if (resolution.Status === 'Ambiguous') {
            result.Ambiguous.push(...resolution.Candidates);
        }
        for (const match of chosen) {
            pushSeed({ EntityName: match.Node.EntityName, EntityID: match.Node.EntityID, RecordID: match.Node.RecordID });
        }
    }

    /**
     * Runs {@link logGapAlertIfNeeded} with a bounded inline wait so a slow audit-log insert
     * cannot stall the action response while normal/fast inserts still complete deterministically.
     */
    private async logGapAlertBounded(
        result: GetGraphContextActionResult,
        graph: MJGraphEntity,
        question: string | undefined,
        contextUser: UserInfo,
        actionProvider: IMetadataProvider | undefined,
    ): Promise<void> {
        if (result.ResultCode !== 'NO_MATCH' && result.ResultCode !== 'AMBIGUOUS_CONCEPT') {
            return;
        }
        const writePromise = this.logGapAlertIfNeeded(result, graph, question, contextUser, actionProvider).catch((error) => {
            const msg = error instanceof Error ? error.message : String(error);
            LogWarning(`GetGraphContextAction gap alert failed: ${msg}`);
        });

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
                LogWarning(
                    `GetGraphContextAction gap alert exceeded ${GetGraphContextAction.GAP_ALERT_WRITE_TIMEOUT_MS}ms; detaching audit write so response is not delayed.`,
                );
                resolve();
            }, GetGraphContextAction.GAP_ALERT_WRITE_TIMEOUT_MS);
            if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
                timer.unref();
            }
        });

        try {
            await Promise.race([writePromise, timeoutPromise]);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
        }
    }

    /**
     * Emits a fault-isolated `MJ: Audit Logs` gap alert when `Get Graph Context` returns `NO_MATCH`
     * or `AMBIGUOUS_CONCEPT`. Failures in metadata lookup or persistence log a warning and never
     * fail or alter the action result.
     */
    private async logGapAlertIfNeeded(
        result: GetGraphContextActionResult,
        graph: MJGraphEntity,
        question: string | undefined,
        contextUser: UserInfo,
        actionProvider: IMetadataProvider | undefined,
    ): Promise<void> {
        if (result.ResultCode !== 'NO_MATCH' && result.ResultCode !== 'AMBIGUOUS_CONCEPT') {
            return;
        }
        const gapResolution: GapAlertResolution = result.ResultCode;
        const auditTypeName = gapResolution === 'NO_MATCH' ? GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE : GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE;

        try {
            const provider = actionProvider ?? Metadata.Provider;
            if (!provider) {
                LogWarning(`GetGraphContextAction gap alert skipped (${auditTypeName}): no metadata provider available.`);
                return;
            }

            const normalizedTypeName = auditTypeName.trim().toLowerCase();
            const auditType = provider.AuditLogTypes?.find((t) => (t.Name ?? '').trim().toLowerCase() === normalizedTypeName);
            if (!auditType) {
                LogWarning(`GetGraphContextAction gap alert skipped: AuditLogType '${auditTypeName}' is not seeded in metadata.`);
                return;
            }

            const writer = UserCache.Instance.GetSystemUser() ?? contextUser;
            const auditLog = await provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', writer);
            if (!auditLog) {
                LogWarning(`GetGraphContextAction gap alert skipped (${auditTypeName}): GetEntityObject returned null.`);
                return;
            }

            const candidates = result.Candidates ?? [];
            const cappedQuestion = this.capAuditQuestion(question);
            auditLog.NewRecord();
            auditLog.UserID = contextUser.ID;
            auditLog.AuditLogTypeID = auditType.ID;
            auditLog.Status = 'Success';
            auditLog.EntityID = provider.EntityByName('MJ: Graphs')?.ID ?? null;
            auditLog.RecordID = graph.ID;
            auditLog.Description = this.buildGapAlertDescription(gapResolution, graph.Name, cappedQuestion, candidates.length);
            auditLog.Details = JSON.stringify(this.buildGapAlertDetails(graph.Name, cappedQuestion, gapResolution, candidates, contextUser.ID));

            const saved = await auditLog.Save();
            if (!saved) {
                LogWarning(
                    `GetGraphContextAction gap alert save failed (${auditTypeName}): ${auditLog.LatestResult?.CompleteMessage ?? 'unknown save error'}`,
                );
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogWarning(`GetGraphContextAction gap alert failed (${auditTypeName}): ${msg}`);
        }
    }

    private capAuditQuestion(question: string | undefined): string | null {
        if (!question) {
            return null;
        }
        return question.length > GetGraphContextAction.MAX_AUDIT_QUESTION_LENGTH
            ? question.slice(0, GetGraphContextAction.MAX_AUDIT_QUESTION_LENGTH)
            : question;
    }

    private buildGapAlertDetails(
        graphName: string,
        question: string | null,
        resolution: GapAlertResolution,
        candidates: readonly ConceptMatch[],
        userId: string,
    ): GraphGapAlertDetails {
        return {
            graphName,
            question,
            resolution,
            candidates: candidates.map((c) => ({ RecordID: c.Node.RecordID, Score: c.Score })),
            userId,
        };
    }

    private buildGapAlertDescription(
        resolution: GapAlertResolution,
        graphName: string,
        question: string | null,
        candidateCount: number,
    ): string {
        const subject = question ? `question "${question}"` : 'explicit seeds';
        const candidateSuffix = resolution === 'AMBIGUOUS_CONCEPT' ? ` (${candidateCount} candidates)` : '';
        return `Canon gap alert (${resolution}) in '${graphName}'${candidateSuffix} for ${subject}`.slice(
            0,
            GetGraphContextAction.MAX_AUDIT_DESCRIPTION_LENGTH,
        );
    }

    /** Routes `Get Graph Context` through {@link CanonContextResolver} when enabled via the single host flag (U5 / Findings 485, 487, 489). */
    private async runViaCanonContextResolver(
        params: RunActionParams,
        scope: { readonly Explicit: boolean; readonly Names: readonly string[] },
        visibleGraphs: readonly MJGraphEntity[],
        question: string | undefined,
        rawSeeds: unknown,
        options: GraphTraversalOptions,
    ): Promise<GetGraphContextActionResult> {
        // A36 / Finding 489: require `Use` permission on each graph whose Canon concepts are injected.
        const usableGraphs = await FilterUsableCanonGraphs(visibleGraphs, params.ContextUser, params.Provider);
        if (usableGraphs.length === 0) {
            const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
            SetGraphActionOutput(params, 'Subgraph', emptySubgraph);
            SetGraphActionOutput(params, 'PromptText', '');
            SetGraphActionOutput(params, 'NodeCount', 0);
            SetGraphActionOutput(params, 'EdgeCount', 0);
            SetGraphActionOutput(params, 'Candidates', []);
            if (scope.Explicit) {
                SetGraphActionOutput(params, 'Resolution', 'NoAccess');
                return {
                    Success: true,
                    ResultCode: 'ACCESS_DENIED',
                    Resolution: 'NoAccess',
                    Subgraph: emptySubgraph,
                    PromptText: '',
                    NodeCount: 0,
                    EdgeCount: 0,
                    Candidates: [],
                    Message: `Caller lacks Use permission on requested graph(s): ${scope.Names.join(', ')}.`,
                };
            }
            SetGraphActionOutput(params, 'Resolution', 'NoMatch');
            return {
                Success: true,
                ResultCode: 'NO_MATCH',
                Resolution: 'NoMatch',
                Subgraph: emptySubgraph,
                PromptText: '',
                NodeCount: 0,
                EdgeCount: 0,
                Candidates: [],
                Message: 'No matching graph nodes found for the supplied inputs.',
            };
        }

        const recordSeeds: GraphNodeRef[] = [];
        for (const item of ParseGraphActionItemList(rawSeeds)) {
            const parsed = ParseGraphRecordRef(item);
            if (parsed) {
                recordSeeds.push(parsed);
            }
        }
        const includeSynonymsInPrompt = GetGraphActionBoolean(params, 'IncludeSynonymsInPrompt', true);
        const resolved = await new CanonContextResolver().Resolve({
            Question: recordSeeds.length === 0 ? question : undefined,
            Seeds: recordSeeds.length > 0 ? recordSeeds : undefined,
            GraphNames: usableGraphs.map((g) => g.Name),
            MaxDepth: options.Depth,
            MaxNodes: options.MaxNodes,
            EdgeTypes: options.EdgeTypes,
            IncludeProposed: options.IncludeProposed === true,
            AsOfDate: options.AsOfDate,
            IncludeSynonymsInPrompt: includeSynonymsInPrompt,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
        });

        const nodeCount = resolved.Subgraph.Nodes.length;
        const edgeCount = resolved.Subgraph.Edges.length;
        const resolution: GetGraphContextActionResult['Resolution'] =
            resolved.Answerability.AmbiguousTerms.length > 0
                ? 'Ambiguous'
                : resolved.Concepts.length > 0 || nodeCount > 0
                  ? 'Matched'
                  : 'NoMatch';

        const ambiguousCandidates = resolved.Answerability.AmbiguousTerms.flatMap((t) =>
            t.Candidates.map((c) => ({
                RecordID: c.ConceptID,
                Name: c.ConceptName,
                GraphID: c.GraphID,
                GraphName: c.GraphName,
                Score: c.Score,
            })),
        );
        SetGraphActionOutput(params, 'Subgraph', resolved.Subgraph);
        SetGraphActionOutput(params, 'PromptText', resolved.PromptText);
        SetGraphActionOutput(params, 'NodeCount', nodeCount);
        SetGraphActionOutput(params, 'EdgeCount', edgeCount);
        SetGraphActionOutput(params, 'Resolution', resolution);
        SetGraphActionOutput(params, 'Candidates', ambiguousCandidates);
        SetGraphActionOutput(params, 'CoverageScore', resolved.Answerability.CoverageScore);
        SetGraphActionOutput(params, 'Answerability', resolved.Answerability);
        SetGraphActionOutput(params, 'BudgetStats', resolved.BudgetStats);

        const resultCode =
            resolution === 'Ambiguous'
                ? 'AMBIGUOUS_CONCEPT'
                : resolution === 'NoMatch'
                  ? 'NO_MATCH'
                  : 'SUCCESS';

        return {
            Success: true,
            ResultCode: resultCode,
            Resolution: resolution,
            Subgraph: resolved.Subgraph,
            PromptText: resolved.PromptText,
            NodeCount: nodeCount,
            EdgeCount: edgeCount,
            CoverageScore: resolved.Answerability.CoverageScore,
            Answerability: resolved.Answerability,
            BudgetStats: resolved.BudgetStats,
            Message:
                resolved.PromptText ||
                (resolved.Answerability.UnavailableReason
                    ? `No matching graph nodes found. ${resolved.Answerability.UnavailableReason}`
                    : 'No matching graph nodes found for the supplied inputs.'),
        };
    }
}
