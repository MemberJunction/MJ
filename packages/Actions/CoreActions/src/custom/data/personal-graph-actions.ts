/**
 * @fileoverview Composable Personal Context Graph actions powering the `Personal Context Graph` Skill:
 * - {@link QueryPersonalGraphAction} (`Query Personal Graph`)
 * - {@link RecordPersonalContextAction} (`Record Personal Context`)
 * - {@link TraverseUserContextAction} (`Traverse User Context`)
 *
 * Every action operates strictly on the calling user's own Personal Graph
 * (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = contextUser.ID`, `LoadMode = 'OnDemand'`),
 * enforces the unbypassable Entity-Layer Agent Binding Guard (`AgentExecutionContext`), and
 * honors the one-way outbound-only edge invariant (personal edges may point outbound to shared
 * business records, org graphs, or Canon concepts; never inbound from shared graphs and never
 * overwriting Governed Canon).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    Metadata,
    RunView,
    type IMetadataProvider,
    UserInfo,
} from '@memberjunction/core';
import {
    EvaluatePersonalGraphAgentBinding,
    GraphEngine,
    IsPersonalUserGraph,
    IsPrivatePersonalEntityName,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    type GraphNodeRef,
    type GraphSubgraph,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    AgentPersonalGraphBindingError,
    EnsureUserGraphEdgeProvidersReady,
    EnsureUserGraphForUser,
    FindMatchingUserGraphConcepts,
    ResolveUserGraphForUser,
    UpsertUserGraphConcept,
    UpsertUserGraphOutboundEdge,
} from '@memberjunction/core-entities-server';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { GetGraphContextAction, type GetGraphContextActionResult } from './get-graph-context.action';
import {
    GetGraphActionBoolean,
    GetGraphActionDate,
    GetGraphActionNumber,
    GetGraphActionParam,
    GetGraphActionString,
    GetGraphActionWeight,
    ParseGraphActionItemList,
    ParseGraphActionStringList,
    ParseGraphRecordRef,
    SetGraphActionOutput,
} from './graph-action-params';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';

const DEFAULT_TRAVERSAL_DEPTH = 2; // Bounded 2-hop neighborhood default matching GetGraphContextAction
const MAX_TRAVERSAL_DEPTH = 4; // Caps hop expansion to prevent unbounded graph scans
const DEFAULT_MAX_NODES = 40; // Concise context window node cap for prompt injection
const MAX_NODES_CAP = 150; // Hard ceiling on returned subgraph nodes per action invocation
const DEFAULT_PERSONAL_EDGE_WEIGHT = 0.85; // High confidence default for user-recorded personal context edges
const MAX_CANON_SUBGRAPH_NODES = 25; // Per-Canon-graph node cap when joining Governed Canon context
const MAX_OUTBOUND_BUSINESS_SEEDS = 10; // Caps outbound business seeds forwarded into Canon lookup

/**
 * Resolves the calling user's Personal Graph (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`)
 * via MJ's generalized {@link ResolveUserGraphForUser} engine method.
 */
export function ResolvePersonalGraphForUser(
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<MJGraphEntity | null> {
    return ResolveUserGraphForUser(provider, user);
}

/**
 * Resolves or provisions the calling user's user-scoped graph and attaches all registered
 * contributor derived edge providers via MJ's generalized {@link EnsureUserGraphForUser}.
 */
export function EnsurePersonalGraphForUser(
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ Graph: MJGraphEntity | null; ErrorMessage?: string }> {
    return EnsureUserGraphForUser(provider, user);
}

function resolveActionProvider(params: RunActionParams): IMetadataProvider {
    const userProvider = params.ContextUser?.OwningProvider;
    if (userProvider) {
        return userProvider;
    }
    return Metadata.Provider; // global-provider-ok: fallback when ContextUser has no bound provider
}

function parseExplicitSeeds(params: RunActionParams): GraphNodeRef[] {
    const seeds: GraphNodeRef[] = [];
    const entityName = GetGraphActionString(params, 'EntityName');
    const recordId = GetGraphActionString(params, 'RecordID');
    if (entityName && recordId) {
        seeds.push({ EntityName: entityName, RecordID: recordId });
    }
    const rawSeeds = ParseGraphActionItemList(GetGraphActionParam(params, 'Seeds'));
    for (const item of rawSeeds) {
        const parsed = ParseGraphRecordRef(item);
        if (parsed) {
            seeds.push(parsed);
        }
    }
    return seeds;
}

function clampDepth(raw: number | undefined): number {
    if (raw == null || !Number.isFinite(raw)) return DEFAULT_TRAVERSAL_DEPTH;
    return Math.max(1, Math.min(MAX_TRAVERSAL_DEPTH, Math.floor(raw)));
}

function clampMaxNodes(raw: number | undefined): number {
    if (raw == null || !Number.isFinite(raw)) return DEFAULT_MAX_NODES;
    return Math.max(1, Math.min(MAX_NODES_CAP, Math.floor(raw)));
}

function handleBindingErrorResult(err: unknown): ActionResultSimple {
    if (err instanceof AgentPersonalGraphBindingError) {
        return {
            Success: false,
            ResultCode: err.ErrorCode,
            Message: err.message,
        };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
        Success: false,
        ResultCode: 'FAILED',
        Message: msg,
    };
}

/**
 * Action: `Query Personal Graph`
 *
 * Searches the caller's own Personal User-Scoped Graph (`ScopeEntityID = 'MJ: Users'`,
 * `ScopeRecordID = contextUser.ID`, `LoadMode = 'OnDemand'`), including derived personal Inbox
 * edges from `InboxEntityLinkEdgeProvider`. Fails closed when an unbound AI agent calls it.
 */
@RegisterClass(BaseAction, 'Query Personal Graph')
export class QueryPersonalGraphAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'ContextUser is required.' };
        }
        const provider = resolveActionProvider(params);

        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'read');
        if (!binding.Allowed) {
            return {
                Success: false,
                ResultCode: binding.ErrorCode ?? 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
                Message: binding.Reason ?? 'Agent is not authorized to read this user Personal Graph.',
            };
        }

        try {
            const personalGraph = await ResolvePersonalGraphForUser(provider, user);
            if (!personalGraph) {
                SetGraphActionOutput(params, 'GraphID', null);
                SetGraphActionOutput(params, 'NodeCount', 0);
                SetGraphActionOutput(params, 'EdgeCount', 0);
                SetGraphActionOutput(params, 'PromptText', '');
                return {
                    Success: true,
                    ResultCode: 'NO_PERSONAL_GRAPH',
                    Message: 'No Personal Context Graph exists for this user yet.',
                };
            }

            await GraphEngine.Instance.Config(false, user, provider);

            const question = GetGraphActionString(params, 'Question');
            const seeds = parseExplicitSeeds(params);
            const depth = clampDepth(GetGraphActionNumber(params, 'Depth', DEFAULT_TRAVERSAL_DEPTH));
            const maxNodes = clampMaxNodes(GetGraphActionNumber(params, 'MaxNodes', DEFAULT_MAX_NODES));
            const edgeTypes = ParseGraphActionStringList(GetGraphActionParam(params, 'EdgeTypes')) ?? [];

            // Ensure all contributor derived edge providers are registered and loaded in GraphEngine.
            const attachRes = await EnsureUserGraphEdgeProvidersReady(provider, user, personalGraph.ID);
            if (!attachRes.Ok) {
                return {
                    Success: false,
                    ResultCode: 'PROVIDER_REGISTRATION_FAILED',
                    Message: attachRes.ErrorMessage ?? 'Failed ensuring Personal Inbox edge provider registration.',
                };
            }

            if (question) {
                const conceptSeeds = await FindMatchingUserGraphConcepts(provider, user, personalGraph.ID, question);
                seeds.push(...conceptSeeds);
                if (seeds.length === 0) {
                    // Explicit no-match when a Question yields zero personal concept evidence (R1-M8).
                    SetGraphActionOutput(params, 'GraphID', personalGraph.ID);
                    SetGraphActionOutput(params, 'Resolution', 'NoMatch');
                    SetGraphActionOutput(params, 'Subgraph', { Nodes: [], Edges: [] });
                    SetGraphActionOutput(params, 'PromptText', '');
                    SetGraphActionOutput(params, 'NodeCount', 0);
                    SetGraphActionOutput(params, 'EdgeCount', 0);
                    return {
                        Success: true,
                        ResultCode: 'NO_MATCH',
                        Message: `No Personal Graph concepts matched question "${question}".`,
                    };
                }
            }
            if (seeds.length === 0) {
                seeds.push({
                    EntityName: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
                    RecordID: user.ID,
                });
            }

            const subgraph = await GraphEngine.Instance.Subgraph(
                personalGraph.ID,
                seeds,
                {
                    Depth: depth,
                    MaxNodes: maxNodes,
                    Direction: 'Out',
                    ...(edgeTypes.length > 0 ? { EdgeTypes: edgeTypes } : {}),
                },
                user,
                provider,
            );
            const promptText = GraphEngine.Instance.DescribeForPrompt(subgraph);

            SetGraphActionOutput(params, 'GraphID', personalGraph.ID);
            SetGraphActionOutput(params, 'Subgraph', subgraph);
            SetGraphActionOutput(params, 'PromptText', promptText);
            SetGraphActionOutput(params, 'NodeCount', subgraph.Nodes.length);
            SetGraphActionOutput(params, 'EdgeCount', subgraph.Edges.length);

            return {
                Success: true,
                ResultCode: subgraph.Nodes.length > 0 || subgraph.Edges.length > 0 ? 'SUCCESS' : 'NO_MATCH',
                Message: `Returned ${subgraph.Nodes.length} node(s) and ${subgraph.Edges.length} edge(s) from Personal Context Graph.`,
            };
        } catch (err: unknown) {
            return handleBindingErrorResult(err);
        }
    }
}

/**
 * Action: `Record Personal Context`
 *
 * Records a private personal concept and/or an outbound edge in the calling user's own Personal
 * Graph (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = contextUser.ID`, `LoadMode = 'OnDemand'`).
 * Requires explicit `'write'` binding when invoked by an AI agent, and strictly enforces the
 * one-way outbound-only edge invariant (never writes to shared/org/Canon graphs).
 */
@RegisterClass(BaseAction, 'Record Personal Context')
export class RecordPersonalContextAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'ContextUser is required.' };
        }
        const provider = resolveActionProvider(params);

        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'write');
        if (!binding.Allowed) {
            return {
                Success: false,
                ResultCode: binding.ErrorCode ?? 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND',
                Message: binding.Reason ?? 'Agent is not authorized to write to this user Personal Graph.',
            };
        }

        const conceptName = GetGraphActionString(params, 'ConceptName');
        const conceptDescription = GetGraphActionString(params, 'ConceptDescription');
        const targetEntityName = GetGraphActionString(params, 'TargetEntityName');
        const targetRecordId = GetGraphActionString(params, 'TargetRecordID');
        const edgeTypeName = GetGraphActionString(params, 'EdgeTypeName') ?? 'Mentions';
        const edgeDescription = GetGraphActionString(params, 'EdgeDescription') ?? conceptDescription ?? null;
        const weight = GetGraphActionWeight(params, 'Weight') ?? DEFAULT_PERSONAL_EDGE_WEIGHT;

        if (!conceptName && !(targetEntityName && targetRecordId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Provide ConceptName and/or TargetEntityName + TargetRecordID to record personal context.',
            };
        }

        try {
            const provisioned = await EnsurePersonalGraphForUser(provider, user);
            if (!provisioned.Graph) {
                return {
                    Success: false,
                    ResultCode: 'PROVISION_FAILED',
                    Message: provisioned.ErrorMessage ?? 'Failed to resolve or provision Personal Graph.',
                };
            }
            const graph = provisioned.Graph;

            let conceptId: string | null = null;
            if (conceptName) {
                const conceptResult = await UpsertUserGraphConcept(provider, user, graph.ID, {
                    Name: conceptName,
                    Description: conceptDescription,
                });
                if (!conceptResult.ConceptID) {
                    return {
                        Success: false,
                        ResultCode: 'CONCEPT_SAVE_FAILED',
                        Message: conceptResult.ErrorMessage ?? 'Failed to save personal concept.',
                    };
                }
                conceptId = conceptResult.ConceptID;
            }

            let edgeId: string | null = null;
            if (targetEntityName && targetRecordId) {
                const edgeResult = await UpsertUserGraphOutboundEdge(provider, user, graph.ID, {
                    SourceConceptID: conceptId,
                    TargetEntityName: targetEntityName,
                    TargetRecordID: targetRecordId,
                    EdgeTypeName: edgeTypeName,
                    Description: edgeDescription,
                    Weight: weight,
                });
                if (!edgeResult.EdgeID) {
                    return {
                        Success: false,
                        ResultCode: 'EDGE_SAVE_FAILED',
                        Message: edgeResult.ErrorMessage ?? 'Failed to save outbound personal edge.',
                    };
                }
                edgeId = edgeResult.EdgeID;
            }

            SetGraphActionOutput(params, 'GraphID', graph.ID);
            SetGraphActionOutput(params, 'ConceptID', conceptId);
            SetGraphActionOutput(params, 'EdgeID', edgeId);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: 'Recorded personal context in user Personal Graph.',
            };
        } catch (err: unknown) {
            return handleBindingErrorResult(err);
        }
    }
}

/**
 * Action: `Traverse User Context`
 *
 * Performs a bounded multi-hop traversal starting from the calling user's Personal Graph (user root,
 * Inbox thread, or explicit seeds), following outbound personal & derived Inbox links to live
 * RLS-verified business records, and optionally joining Governed Canon graphs (without ever letting
 * personal context override Governed Canon).
 */
@RegisterClass(BaseAction, 'Traverse User Context')
export class TraverseUserContextAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user?.ID) {
            return { Success: false, ResultCode: 'UNAUTHORIZED', Message: 'ContextUser is required.' };
        }
        const provider = resolveActionProvider(params);

        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'read');
        if (!binding.Allowed) {
            return {
                Success: false,
                ResultCode: binding.ErrorCode ?? 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
                Message: binding.Reason ?? 'Agent is not authorized to traverse this user Personal Graph.',
            };
        }

        try {
            const personalGraph = await ResolvePersonalGraphForUser(provider, user);
            await GraphEngine.Instance.Config(false, user, provider);

            const depth = clampDepth(GetGraphActionNumber(params, 'Depth', DEFAULT_TRAVERSAL_DEPTH));
            const maxNodes = clampMaxNodes(GetGraphActionNumber(params, 'MaxNodes', DEFAULT_MAX_NODES));
            const includeCanon = GetGraphActionBoolean(params, 'IncludeCanon', true);
            const parsedAsOfDate = GetGraphActionDate(params, 'AsOfDate');
            if (parsedAsOfDate.Provided && !parsedAsOfDate.Valid) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: `Invalid AsOfDate parameter: ${String(GetGraphActionParam(params, 'AsOfDate') ?? 'unparseable date value')}.`,
                };
            }
            const asOfDate = parsedAsOfDate.Provided && parsedAsOfDate.Valid ? parsedAsOfDate.Value : undefined;
            const rawAudienceReaders = GetGraphActionParam(params, 'AudienceReaders');
            let audienceReaders: UserInfo[] | undefined;
            if (rawAudienceReaders !== undefined && rawAudienceReaders !== null) {
                if (!Array.isArray(rawAudienceReaders)) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_PARAMS',
                        Message: 'Invalid AudienceReaders parameter: expected an array of UserInfo objects with valid IDs.',
                    };
                }
                const validated: UserInfo[] = [];
                const rvUsers = RunView.FromMetadataProvider(provider);
                for (const entry of rawAudienceReaders) {
                    if (entry instanceof UserInfo) {
                        if (!entry.ID?.trim() || entry.IsActive === false) {
                            return {
                                Success: false,
                                ResultCode: 'INVALID_PARAMS',
                                Message: 'Invalid AudienceReaders entry: UserInfo must be active and carry a non-empty ID.',
                            };
                        }
                        validated.push(entry);
                        continue;
                    }
                    const candidateId =
                        typeof entry === 'string'
                            ? entry.trim()
                            : entry && typeof entry === 'object' && typeof (entry as { ID?: unknown }).ID === 'string'
                              ? (entry as { ID: string }).ID.trim()
                              : '';
                    if (!candidateId) {
                        return {
                            Success: false,
                            ResultCode: 'INVALID_PARAMS',
                            Message: 'Invalid AudienceReaders entry: expected UserInfo instance or valid User ID.',
                        };
                    }
                    // Resolve authoritative principal + roles from MJ: Users / MJ: User Roles rather than trusting caller-forged objects (R2-M15).
                    const userRes = await rvUsers.RunView<{ ID: string; Name?: string; Email?: string; Type?: string; IsActive?: boolean }>(
                        {
                            EntityName: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
                            ExtraFilter: `ID = '${EscapeSQLString(candidateId)}'`,
                            Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                            MaxRows: 1,
                            ResultType: 'simple',
                        },
                        user,
                    );
                    const userRow = userRes.Success && Array.isArray(userRes.Results) ? userRes.Results[0] : null;
                    if (!userRow || userRow.IsActive === false) {
                        return {
                            Success: false,
                            ResultCode: 'INVALID_PARAMS',
                            Message: `Invalid AudienceReaders entry: active user '${candidateId}' could not be resolved.`,
                        };
                    }
                    const rolesRes = await rvUsers.RunView<{ RoleID: string; Role?: string }>(
                        {
                            EntityName: 'MJ: User Roles',
                            ExtraFilter: `UserID = '${EscapeSQLString(userRow.ID)}'`,
                            Fields: ['RoleID', 'Role'],
                            ResultType: 'simple',
                        },
                        user,
                    );
                    if (!rolesRes.Success) {
                        return {
                            Success: false,
                            ResultCode: 'INVALID_PARAMS',
                            Message: `Failed resolving roles for AudienceReaders user '${candidateId}'.`,
                        };
                    }
                    validated.push(
                        new UserInfo(provider, {
                            ID: userRow.ID,
                            Name: userRow.Name ?? '',
                            Email: userRow.Email ?? '',
                            Type: userRow.Type ?? 'User',
                            IsActive: true,
                            UserRoles: (rolesRes.Results ?? []).map((r) => ({ RoleID: r.RoleID, Role: r.Role ?? '' })),
                        }),
                    );
                }
                audienceReaders = validated;
            }
            const question = GetGraphActionString(params, 'Question');
            const inboxThreadId = GetGraphActionString(params, 'InboxThreadID');
            const seeds = parseExplicitSeeds(params);

            if (inboxThreadId) {
                seeds.push({ EntityName: 'MJ: Inbox Threads', RecordID: inboxThreadId });
            }
            if (seeds.length === 0 && question && personalGraph) {
                const conceptSeeds = await FindMatchingUserGraphConcepts(provider, user, personalGraph.ID, question);
                seeds.push(...conceptSeeds);
            }
            if (seeds.length === 0 && !question) {
                seeds.push({ EntityName: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, RecordID: user.ID });
            }

            let personalSubgraph: GraphSubgraph | null = null;
            if (personalGraph && seeds.length > 0) {
                const travAttachRes = await EnsureUserGraphEdgeProvidersReady(provider, user, personalGraph.ID);
                if (!travAttachRes.Ok) {
                    return {
                        Success: false,
                        ResultCode: 'PROVIDER_REGISTRATION_FAILED',
                        Message: travAttachRes.ErrorMessage ?? 'Failed ensuring Personal Inbox edge provider registration.',
                    };
                }
                personalSubgraph = await GraphEngine.Instance.Subgraph(
                    personalGraph.ID,
                    seeds,
                    {
                        Depth: depth,
                        MaxNodes: maxNodes,
                        Direction: 'Out',
                        ...(asOfDate ? { AsOfDate: asOfDate } : {}),
                        ...(audienceReaders && audienceReaders.length > 0 ? { AudienceReaders: audienceReaders } : {}),
                    },
                    user,
                    provider,
                );
            }

            const canonSubgraphs: Array<{ GraphName: string; Subgraph: GraphSubgraph; PromptText?: string; HasContradiction?: boolean; IsAuthoritative?: boolean }> = [];
            const canonConflicts: string[] = [];
            const canonGaps: string[] = [];
            const canonAnswerabilities: unknown[] = [];

            if (includeCanon) {
                const discoveredTargetSeeds = collectOutboundBusinessSeeds(personalSubgraph, seeds);
                if (discoveredTargetSeeds.length > 0 || question) {
                    const canonGraphs = await GraphEngine.Instance.FilterReadableGraphs(
                        GraphEngine.Instance.Graphs.filter((g) => !IsPersonalUserGraph(g, provider)),
                        user,
                        audienceReaders,
                        provider,
                    );
                    const canonTypesById = new Set(
                        GraphEngine.Instance.GraphTypes.filter((gt) => gt.IsCanon).map((gt) => gt.ID.toLowerCase()),
                    );
                    const canonAction = new GetGraphContextAction();
                    for (const cg of canonGraphs) {
                        if (!canonTypesById.has(cg.GraphTypeID.toLowerCase())) {
                            continue;
                        }
                        const childParams: RunActionParams = {
                            ...params,
                            Params: [
                                { Name: 'GraphName', Value: cg.Name, Type: 'Input' },
                                ...(question ? [{ Name: 'Question', Value: question, Type: 'Input' as const }] : []),
                                ...(discoveredTargetSeeds.length > 0
                                    ? [{ Name: 'Seeds', Value: discoveredTargetSeeds, Type: 'Input' as const }]
                                    : []),
                                { Name: 'Depth', Value: 1, Type: 'Input' },
                                { Name: 'MaxNodes', Value: Math.min(maxNodes, MAX_CANON_SUBGRAPH_NODES), Type: 'Input' },
                                ...(asOfDate ? [{ Name: 'AsOfDate', Value: asOfDate.toISOString(), Type: 'Input' as const }] : []),
                                ...(audienceReaders && audienceReaders.length > 0
                                    ? [{ Name: 'AudienceReaders', Value: audienceReaders, Type: 'Input' as const }]
                                    : []),
                            ],
                        };
                        const canonRes = (await canonAction.Run(childParams)) as GetGraphContextActionResult;
                        const ans = canonRes.Answerability;
                        if (ans) {
                            canonAnswerabilities.push({ GraphName: cg.Name, Answerability: ans });
                            if (ans.UnavailableReason) {
                                canonGaps.push(`Canon graph "${cg.Name}" unavailable: ${ans.UnavailableReason}`);
                            }
                            if (ans.UnknownTerms && ans.UnknownTerms.length > 0) {
                                canonGaps.push(`Canon graph "${cg.Name}" unknown terms: ${ans.UnknownTerms.join(', ')}`);
                            }
                            if (ans.AmbiguousTerms && ans.AmbiguousTerms.length > 0) {
                                canonGaps.push(
                                    `Canon graph "${cg.Name}" ambiguous terms: ${ans.AmbiguousTerms.map((t) => t.Term).join(', ')}`,
                                );
                            }
                            if (ans.OpenContradictions && ans.OpenContradictions.length > 0) {
                                for (const oc of ans.OpenContradictions) {
                                    canonConflicts.push(
                                        `${cg.Name}: open contradiction (${oc.SourceConceptName || oc.SourceConceptID} vs ${oc.TargetConceptName || oc.TargetConceptID})`,
                                    );
                                }
                            }
                        }
                        if (!canonRes.Success || canonRes.Resolution === 'Ambiguous' || canonRes.Resolution === 'NoMatch' || canonRes.Resolution === 'NoAccess') {
                            canonGaps.push(`Canon graph "${cg.Name}" returned ${canonRes.Resolution ?? 'FAILED'}.`);
                            continue;
                        }
                        // Require successful governed answerability before presenting Canon as authoritative (R2-M15).
                        const isAnswerable =
                            !ans ||
                            (!ans.UnavailableReason &&
                                (ans.AmbiguousTerms?.length ?? 0) === 0 &&
                                (!question || ans.CoverageScore > 0));
                        if (!isAnswerable) {
                            canonGaps.push(`Canon graph "${cg.Name}" did not meet governed answerability requirements.`);
                            continue;
                        }
                        const canonSub = canonRes.Subgraph;
                        if (!canonSub) {
                            continue;
                        }
                        // Require ACTUAL governed Canon evidence (edges or Canon concepts — never bare visible seed records).
                        const hasGovernedEvidence =
                            canonSub.Edges.length > 0 ||
                            canonSub.Nodes.some(
                                (n) => n.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase(),
                            );
                        if (!hasGovernedEvidence) {
                            canonGaps.push(`Canon graph "${cg.Name}" had no governed relationships for the requested seeds.`);
                            continue;
                        }
                        let graphHasContradiction = Boolean(ans?.OpenContradictions && ans.OpenContradictions.length > 0);
                        for (const edge of canonSub.Edges) {
                            const lowerType = edge.TypeName.trim().toLowerCase();
                            if (lowerType === 'contradicts' || lowerType === 'supersedes') {
                                graphHasContradiction = true;
                                canonConflicts.push(
                                    `${cg.Name}: ${edge.TypeName} between ${edge.Source.EntityName}:${edge.Source.RecordID} and ${edge.Target.EntityName}:${edge.Target.RecordID}`,
                                );
                            }
                        }
                        // R2-M15: Require affirmative answerability with full/high coverage and zero conflicts/ambiguity
                        // before granting an authoritative Canon heading.
                        const coverageScore =
                            typeof ans?.CoverageScore === 'number' && Number.isFinite(ans.CoverageScore)
                                ? ans.CoverageScore
                                : null;
                        const hasAffirmativeAnswerability =
                            Boolean(ans) &&
                            !ans?.UnavailableReason &&
                            !graphHasContradiction &&
                            (ans?.AmbiguousTerms?.length ?? 0) === 0 &&
                            (ans?.UnknownTerms?.length ?? 0) === 0 &&
                            coverageScore !== null && coverageScore >= 1;
                        if (!ans) {
                            canonGaps.push(`Canon graph "${cg.Name}" omitted Answerability metadata; treating coverage as unverified.`);
                        } else if (coverageScore !== null && coverageScore < 1) {
                            canonGaps.push(
                                `Canon graph "${cg.Name}" reported partial coverage (${Math.round(coverageScore * 100)}%).`,
                            );
                        }
                        canonSubgraphs.push({
                            GraphName: cg.Name,
                            Subgraph: canonSub,
                            PromptText: canonRes.PromptText,
                            HasContradiction: graphHasContradiction,
                            IsAuthoritative: hasAffirmativeAnswerability,
                        });
                    }
                }
            }

            const promptParts: string[] = [];
            if (personalSubgraph && (personalSubgraph.Nodes.length > 0 || personalSubgraph.Edges.length > 0)) {
                promptParts.push(
                    '## Personal Context Graph (User-Private Outbound Links)\n' +
                        GraphEngine.Instance.DescribeForPrompt(personalSubgraph),
                );
            }
            for (const cs of canonSubgraphs) {
                const heading = cs.HasContradiction
                    ? `## Governed Canon (${cs.GraphName} — Contested: unresolved conflicts present; review before acting)`
                    : cs.IsAuthoritative
                      ? `## Governed Canon (${cs.GraphName} — Authoritative; personal context never overrides Canon)`
                      : `## Governed Canon (${cs.GraphName} — Partial / Unverified Coverage; confirm before asserting authoritatively)`;
                promptParts.push(
                    `${heading}\n` +
                        (cs.PromptText?.trim() || GraphEngine.Instance.DescribeForPrompt(cs.Subgraph)),
                );
            }
            if (canonConflicts.length > 0) {
                promptParts.push(
                    '## Governed Canon Policy Conflicts (Explicitly Flagged)\n' +
                        canonConflicts.map((c) => `- ${c}`).join('\n'),
                );
            }
            if (canonGaps.length > 0) {
                promptParts.push(
                    '## Canon Coverage Gaps\n' + canonGaps.map((g) => `- ${g}`).join('\n'),
                );
            }

            const totalNodes =
                (personalSubgraph?.Nodes.length ?? 0) +
                canonSubgraphs.reduce((acc, s) => acc + s.Subgraph.Nodes.length, 0);
            const totalEdges =
                (personalSubgraph?.Edges.length ?? 0) +
                canonSubgraphs.reduce((acc, s) => acc + s.Subgraph.Edges.length, 0);

            SetGraphActionOutput(params, 'GraphID', personalGraph?.ID ?? null);
            SetGraphActionOutput(params, 'PersonalSubgraph', personalSubgraph);
            SetGraphActionOutput(params, 'CanonSubgraphs', canonSubgraphs.map((c) => c.Subgraph));
            SetGraphActionOutput(params, 'CanonConflicts', canonConflicts);
            SetGraphActionOutput(params, 'CanonGaps', canonGaps);
            SetGraphActionOutput(params, 'CanonAnswerability', canonAnswerabilities);
            SetGraphActionOutput(params, 'PromptText', promptParts.join('\n\n'));
            SetGraphActionOutput(params, 'NodeCount', totalNodes);
            SetGraphActionOutput(params, 'EdgeCount', totalEdges);

            return {
                Success: true,
                ResultCode: totalNodes > 0 || totalEdges > 0 ? 'SUCCESS' : 'NO_MATCH',
                Message: `Traversed ${totalNodes} node(s) and ${totalEdges} edge(s) across Personal Context and Governed Canon.`,
            };
        } catch (err: unknown) {
            return handleBindingErrorResult(err);
        }
    }
}

function collectOutboundBusinessSeeds(
    personalSubgraph: GraphSubgraph | null,
    initialSeeds: ReadonlyArray<GraphNodeRef>,
): GraphNodeRef[] {
    const out: GraphNodeRef[] = [];
    const seen = new Set<string>();
    const pushIfShared = (entityName: string, recordId: string): void => {
        const lower = entityName.trim().toLowerCase();
        if (
            lower === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase() ||
            lower.startsWith('mj: inbox ') ||
            IsPrivatePersonalEntityName(entityName) ||
            lower === GRAPH_CONCEPTS_ENTITY.toLowerCase()
        ) {
            return;
        }
        const key = `${lower}|${recordId.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ EntityName: entityName, RecordID: recordId });
    };

    for (const s of initialSeeds) {
        pushIfShared(s.EntityName, s.RecordID);
    }
    for (const edge of personalSubgraph?.Edges ?? []) {
        pushIfShared(edge.Target.EntityName, edge.Target.RecordID);
    }
    return out.slice(0, MAX_OUTBOUND_BUSINESS_SEEDS);
}
