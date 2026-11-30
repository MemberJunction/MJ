import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, LogWarning, Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    CanUserReadEntity,
    GraphEngine,
    IsGraphConceptStatusVisible,
    type ConceptMatch,
    type FindConceptsOptions,
    type GraphNodeRef,
    type GraphSubgraph,
    type GraphTraversalOptions,
    type MJAuditLogEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IndexByUUID, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    DescribeConceptCandidates,
    GetGraphActionBoolean,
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
}

/** Seeds resolved from the inputs, and any concepts a piece of text fitted equally well. */
interface ResolvedSeeds {
    Seeds: GraphNodeRef[];
    Ambiguous: ConceptMatch[];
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

            // GraphEngine is lazily configured; on a server it loads as the system user, and every node it
            // returns is checked as ContextUser at the hop it is reached.
            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, params.Provider);

            const requestedGraphs = this.resolveRequestedGraphNames(params);
            if (requestedGraphs.Names.length === 0) {
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: requestedGraphs.Explicit ? 'No active graph names were provided.' : 'No active Canon graph is available.',
                };
            }
            const resolvedGraphs: MJGraphEntity[] = [];
            for (const name of requestedGraphs.Names) {
                const resolved = GraphEngine.Instance.GetGraph(name);
                if (!resolved) {
                    return { Success: false, ResultCode: 'GRAPH_NOT_FOUND', Message: `Graph '${name}' was not found or is not active.` };
                }
                resolvedGraphs.push(resolved);
            }
            const question = GetGraphActionString(params, 'Question');
            const rawSeeds = GetGraphActionParam(params, 'Seeds');
            if (!question && ParseGraphActionItemList(rawSeeds).length === 0) {
                return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'Either Question or Seeds must be provided to Get Graph Context.' };
            }

            const visibleGraphs: MJGraphEntity[] = [];
            for (const g of resolvedGraphs) {
                if (await this.canCallerSeeGraph(g, params.ContextUser, params.Provider)) {
                    visibleGraphs.push(g);
                }
            }
            if (visibleGraphs.length === 0) {
                const deniedNames = resolvedGraphs.map((g) => g.Name).join(', ');
                const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
                SetGraphActionOutput(params, 'Subgraph', emptySubgraph);
                SetGraphActionOutput(params, 'PromptText', '');
                SetGraphActionOutput(params, 'NodeCount', 0);
                SetGraphActionOutput(params, 'EdgeCount', 0);
                SetGraphActionOutput(params, 'Resolution', 'NoAccess');
                SetGraphActionOutput(params, 'Candidates', []);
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

            const options = this.buildTraversalOptions(params);
            const visibleGraphNames = visibleGraphs.map((g) => g.Name);
            const conceptSearch: FindConceptsOptions = {
                GraphNames: visibleGraphNames,
                IncludeProposed: options.IncludeProposed === true,
                provider: params.Provider,
            };
            const visibleGraphIds = new UUIDSet(visibleGraphs.map((g) => g.ID));
            const resolved = await this.resolveSeeds(visibleGraphIds, question, rawSeeds, conceptSearch, params);
            const subgraph = await this.expandVisibleGraphs(visibleGraphs, resolved.Seeds, options, params);
            const primaryLabel = visibleGraphNames.join(', ');
            const result = this.buildResult(params, primaryLabel, question, subgraph, resolved);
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

    private buildTraversalOptions(params: RunActionParams): GraphTraversalOptions {
        const depth = GetGraphActionNumber(params, 'Depth', GetGraphContextAction.DEFAULT_DEPTH);
        const maxNodes = GetGraphActionNumber(params, 'MaxNodes', GetGraphContextAction.DEFAULT_MAX_NODES);
        return {
            Depth: Math.max(1, Math.min(GetGraphContextAction.MAX_DEPTH, Math.floor(depth))),
            MaxNodes: Math.max(1, Math.min(GetGraphContextAction.MAX_NODES_CAP, Math.floor(maxNodes))),
            Direction: 'Both',
            EdgeTypes: ParseGraphActionStringList(GetGraphActionParam(params, 'EdgeTypes')),
            MinWeight: GetGraphActionWeight(params, 'MinWeight'),
            IncludeProposed: GetGraphActionBoolean(params, 'IncludeProposed', false),
        };
    }

    private buildResult(
        params: RunActionParams,
        graphName: string,
        question: string | undefined,
        subgraph: GraphSubgraph,
        resolved: ResolvedSeeds,
    ): GetGraphContextActionResult {
        const promptText = GraphEngine.Instance.DescribeForPrompt(subgraph);
        const nodeCount = subgraph.Nodes.length;
        const edgeCount = subgraph.Edges.length;
        const resolution: GetGraphContextActionResult['Resolution'] =
            resolved.Ambiguous.length > 0 ? 'Ambiguous' : nodeCount > 0 ? 'Matched' : 'NoMatch';

        SetGraphActionOutput(params, 'Subgraph', subgraph);
        SetGraphActionOutput(params, 'PromptText', promptText);
        SetGraphActionOutput(params, 'NodeCount', nodeCount);
        SetGraphActionOutput(params, 'EdgeCount', edgeCount);
        SetGraphActionOutput(params, 'Resolution', resolution);
        SetGraphActionOutput(params, 'Candidates', DescribeConceptCandidates(resolved.Ambiguous));

        const base = { Subgraph: subgraph, PromptText: promptText, NodeCount: nodeCount, EdgeCount: edgeCount, Resolution: resolution, Candidates: resolved.Ambiguous };
        if (resolution === 'Ambiguous') {
            const names = resolved.Ambiguous.map((c) => `"${c.Node.Label}"`).join(', ');
            const subject = question ? `"${question}"` : 'A concept seed';
            return {
                ...base,
                Success: true,
                ResultCode: 'AMBIGUOUS_CONCEPT',
                Message:
                    `${subject} fits several concepts about equally well: ${names}. The context below covers all of them. ` +
                    `Ask which one is meant, or call again with Seeds set to that concept's name.\n\n${promptText}`,
            };
        }
        if (resolution === 'NoMatch') {
            return {
                ...base,
                Success: true,
                ResultCode: 'NO_MATCH',
                Message: `No matching graph nodes found in '${graphName}' for the supplied inputs.${subgraph.Message ? ` ${subgraph.Message}` : ''}`,
            };
        }
        return { ...base, Success: true, ResultCode: 'SUCCESS', Message: promptText };
    }

    /**
     * The graphs to search: the explicitly requested ones, or every active Canon graph when neither
     * `GraphName` nor `GraphNames` is given (D52 / Finding 53). Call after `EnsureConfigured`.
     */
    private resolveRequestedGraphNames(params: RunActionParams): { Explicit: boolean; Names: string[] } {
        const scope = ResolveRequestedGraphScope(params);
        if (scope.Explicit) {
            return scope;
        }
        return { Explicit: false, Names: CanonGraphEngine.Instance.ResolveActiveGraphNames(undefined) };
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
        const conceptById = IndexByUUID(GraphEngine.Instance.Concepts);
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
        graphIds: UUIDSet,
        question: string | undefined,
        rawSeeds: unknown,
        conceptSearch: FindConceptsOptions,
        params: RunActionParams,
    ): Promise<ResolvedSeeds> {
        const result: ResolvedSeeds = { Seeds: [], Ambiguous: [] };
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
        const allConceptsById = IndexByUUID(GraphEngine.Instance.Concepts);
        const conceptsById = IndexByUUID(GraphEngine.Instance.Concepts.filter((c) => graphIds.Has(c.GraphID)));
        for (const item of ParseGraphActionItemList(rawSeeds)) {
            const record = ParseGraphRecordRef(item);
            if (record) {
                if (record.EntityName.trim().toLowerCase() === 'mj: graph concepts') {
                    const owning = allConceptsById.Get(record.RecordID);
                    if (owning && !graphIds.Has(owning.GraphID)) {
                        continue;
                    }
                }
                pushSeed(record);
            } else if (typeof item === 'string' && item.trim()) {
                const text = item.trim();
                const byId = conceptsById.Get(text);
                if (byId) {
                    if (IsGraphConceptStatusVisible(byId.Status, conceptSearch.IncludeProposed === true)) {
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
        const resolution = await CanonGraphEngine.Instance.ResolveConcepts(text, params.ContextUser, conceptSearch);
        const chosen = resolution.Status === 'Ambiguous' ? resolution.Candidates : resolution.Matches.slice(0, limit);
        if (resolution.Status === 'Ambiguous') {
            result.Ambiguous.push(...resolution.Candidates);
        }
        for (const match of chosen) {
            pushSeed({ EntityName: match.Node.EntityName, EntityID: match.Node.EntityID, RecordID: match.Node.RecordID });
        }
    }

    /**
     * Checks whether `contextUser` has permission to read the requested graph row so a permission
     * denial resolves to `NoAccess` / `ACCESS_DENIED` rather than being miscounted as a `NO_MATCH` gap.
     */
    private async canCallerSeeGraph(
        graph: MJGraphEntity,
        contextUser: UserInfo,
        actionProvider: IMetadataProvider | undefined,
    ): Promise<boolean> {
        const provider = actionProvider ?? Metadata.Provider;
        const graphsEntity = provider?.EntityByName?.('MJ: Graphs');
        if (!graphsEntity) {
            return true;
        }
        if (!CanUserReadEntity(graphsEntity, contextUser)) {
            return false;
        }
        if (typeof GraphEngine.Instance.FilterNodesForUser === 'function' && 'RunViews' in provider && typeof provider.RunViews === 'function') {
            const visible = await GraphEngine.Instance.FilterNodesForUser(
                [{ EntityName: 'MJ: Graphs', RecordID: graph.ID }],
                contextUser,
                undefined,
                { Provider: provider },
            );
            return visible.size > 0;
        }
        return true;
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
}
