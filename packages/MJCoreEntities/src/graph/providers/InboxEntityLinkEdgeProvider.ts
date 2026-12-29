import { RunView } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJInboxEntityLinkEntityType } from '../../generated/entities/__mj';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    GRAPH_DEFAULT_EDGE_TYPE,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';
import {
    EvaluatePersonalGraphAgentBinding,
    GetPersonalGraphOwnerUserID,
    IsPersonalUserGraph,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
} from '../PersonalGraphHelpers';

const INBOX_ENTITY_LINKS_ENTITY = 'MJ: Inbox Entity Links';
const INBOX_THREADS_ENTITY = 'MJ: Inbox Threads';
const INBOX_ACCOUNTS_ENTITY = 'MJ: Inbox Accounts';
const INBOX_MESSAGES_ENTITY = 'MJ: Inbox Messages';

/**
 * Configuration bag for {@link InboxEntityLinkEdgeProvider} stored in
 * `MJ: Graph Edge Providers.Configuration`.
 */
export interface InboxEntityLinkEdgeProviderConfig {
    /** Edge type name emitted for derived inbox links. Defaults to `'Mentions'`. */
    EdgeType?: string;
    /** When `true`, projects only `State = 'Confirmed'` links; otherwise projects `Confirmed` and unambiguous `Active` links. */
    ConfirmedOnly?: boolean;
    /** Minimum link confidence in `[0, 1]` required for projection. Defaults to `0`. */
    MinConfidence?: number;
    /** Maximum rows per expansion step. */
    MaxRowsPerStep?: number;
}

type InboxEntityLinkProjection = Pick<
    MJInboxEntityLinkEntityType,
    | 'ID'
    | 'ThreadID'
    | 'MessageID'
    | 'ResolvedForUserID'
    | 'TargetEntityID'
    | 'TargetEntity'
    | 'TargetRecordID'
    | 'TargetDisplayName'
    | 'Resolver'
    | 'LinkKind'
    | 'State'
    | 'Confidence'
>;

/**
 * Derived-edge provider projecting a user's own `MJ: Inbox Entity Links` (`ResolvedForUserID = ctx.User.ID`)
 * as outbound personal graph edges — with ZERO private inbox rows copied into shared `MJ: Graph Edges`.
 *
 * Security invariants:
 * - Refuses to project ANY edges when attached to a non-personal (shared/org/Canon) graph.
 * - Refuses to project ANY edges unless `ctx.User.ID` equals the Personal Graph's `ScopeRecordID`.
 * - Enforces the unbypassable Entity-Layer Personal Graph Agent Binding Guard when running inside
 *   an AI agent (`AgentExecutionContext`).
 * - Executes `RunView` strictly as `ctx.User`, so live RLS/FLS on `MJ: Inbox Entity Links` always
 *   applies, and `GraphEngine` re-verifies live endpoint visibility on every returned edge so
 *   revoked target records vanish immediately on the next traversal.
 */
@RegisterClass(BaseGraphEdgeProvider, 'InboxEntityLinkEdgeProvider')
export class InboxEntityLinkEdgeProvider extends BaseGraphEdgeProvider<InboxEntityLinkEdgeProviderConfig> {
    public async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<InboxEntityLinkEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0 || !ctx.User?.ID || ctx.User.IsActive === false) {
            return [];
        }
        // Strictly refuse projection into non-personal graphs or another user's Personal Graph.
        if (!IsPersonalUserGraph(ctx.Graph, ctx.Provider)) {
            return [];
        }
        const ownerUserId = GetPersonalGraphOwnerUserID(ctx.Graph, ctx.Provider);
        if (!ownerUserId || !UUIDsEqual(ownerUserId, ctx.User.ID)) {
            return [];
        }

        const bindingDecision = await EvaluatePersonalGraphAgentBinding(ctx.Provider, ctx.User, 'read');
        if (!bindingDecision.Allowed) {
            return [];
        }

        const config = ctx.Config ?? {};
        const edgeType = config.EdgeType?.trim() || 'Mentions';
        if (!MatchesEdgeTypeFilter(edgeType, request.EdgeTypes)) {
            return [];
        }

        const threadEntity = ctx.Provider.EntityByName(INBOX_THREADS_ENTITY);
        const accountEntity = ctx.Provider.EntityByName(INBOX_ACCOUNTS_ENTITY);
        const messageEntity = ctx.Provider.EntityByName(INBOX_MESSAGES_ENTITY);
        const usersEntity = ctx.Provider.EntityByName(PERSONAL_GRAPH_SCOPE_ENTITY_NAME);
        // Fail closed if link, thread, or account entity metadata is missing (R2-H8).
        if (!ctx.Provider.EntityByName(INBOX_ENTITY_LINKS_ENTITY) || !threadEntity || !accountEntity) {
            return [];
        }

        const frontier = this.classifyFrontierNodes(request.Nodes, ctx, {
            ThreadEntityID: threadEntity?.ID ?? null,
            MessageEntityID: messageEntity?.ID ?? null,
            UsersEntityID: usersEntity?.ID ?? null,
            OwnerUserID: ownerUserId,
        });
        if (!frontier.HasMatches) {
            return [];
        }

        const extraFilter = this.buildLinkFilter(ownerUserId, frontier, request.Direction, config);
        if (!extraFilter) {
            return [];
        }

        const maxRows = ResolveMaxRowsPerStep(config.MaxRowsPerStep);
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const runResult = await rv.RunView<InboxEntityLinkProjection>(
            {
                EntityName: INBOX_ENTITY_LINKS_ENTITY,
                ExtraFilter: extraFilter,
                Fields: [
                    'ID',
                    'ThreadID',
                    'MessageID',
                    'ResolvedForUserID',
                    'TargetEntityID',
                    'TargetEntity',
                    'TargetRecordID',
                    'TargetDisplayName',
                    'Resolver',
                    'LinkKind',
                    'State',
                    'Confidence',
                ],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );

        if (!runResult.Success || !Array.isArray(runResult.Results) || runResult.Results.length === 0) {
            return [];
        }
        if (runResult.Results.length >= maxRows) {
            this.LogTruncation('InboxEntityLinkEdgeProvider', INBOX_ENTITY_LINKS_ENTITY, maxRows, ctx.Graph.Name);
        }

        // R2-H8: Unconditionally validate originating Inbox thread access, DeletionState, AND live
        // Inbox Account authorization under ctx.User (owner or active Org Shared AuthorizedUserIDs)
        // so links from revoked, deleted, or unauthorized accounts never project into Personal Graph.
        // Semantic suggestions are private overlays. Confirmations already have a stored typed edge.
        let authorizedRows = runResult.Results.filter((r) => r.Resolver !== 'SemanticSpan' && Boolean(r.ThreadID?.trim()));
        if (authorizedRows.length > 0) {
            const distinctThreadIds = Array.from(
                new Set(authorizedRows.map((r) => r.ThreadID!.trim())),
            );
            const threadIn = distinctThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const threadCheck = await rv.RunView<{ ID?: string; AccountID?: string | null; DeletionState?: string | null }>(
                {
                    EntityName: INBOX_THREADS_ENTITY,
                    ExtraFilter: `ID IN (${threadIn})`,
                    Fields: ['ID', 'AccountID', 'DeletionState'],
                    ResultType: 'simple',
                },
                ctx.User,
            );
            if (!threadCheck.Success || !Array.isArray(threadCheck.Results)) {
                return [];
            }
            const activeThreadAccountById = new Map<string, string>();
            const distinctAccountIds = new Set<string>();
            for (const t of threadCheck.Results) {
                if (!t.ID || !t.AccountID?.trim()) continue;
                if (t.DeletionState && t.DeletionState !== 'Active') continue;
                const tidLower = t.ID.trim().toLowerCase();
                const acctId = t.AccountID.trim();
                activeThreadAccountById.set(tidLower, acctId);
                distinctAccountIds.add(acctId);
            }
            if (distinctAccountIds.size === 0) {
                return [];
            }
            const acctIn = Array.from(distinctAccountIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const acctCheck = await rv.RunView<{
                ID?: string;
                OwnerUserID?: string | null;
                AccountScope?: string | null;
                SyncPolicyJSON?: string | null;
                IsActive?: boolean | null;
            }>(
                {
                    EntityName: INBOX_ACCOUNTS_ENTITY,
                    ExtraFilter: `ID IN (${acctIn})`,
                    Fields: ['ID', 'OwnerUserID', 'AccountScope', 'SyncPolicyJSON', 'IsActive'],
                    ResultType: 'simple',
                },
                ctx.User,
            );
            if (!acctCheck.Success || !Array.isArray(acctCheck.Results)) {
                return [];
            }
            const callerRoleIds = new UUIDSet(
                (ctx.User.UserRoles ?? [])
                    .map((r) => r?.RoleID)
                    .filter((rid): rid is string => typeof rid === 'string' && rid.trim().length > 0),
            );
            // Match InboxService.isInboxAdmin (user.IsOwner) identically so projection & reconciliation never diverge (R2-H8).
            const isInboxAdmin = Boolean(ctx.User.IsOwner);
            const authorizedAccountIds = new Set<string>();
            for (const acct of acctCheck.Results) {
                if (!acct.ID || acct.IsActive === false) continue;
                if (acct.OwnerUserID && UUIDsEqual(acct.OwnerUserID, ctx.User.ID)) {
                    authorizedAccountIds.add(acct.ID.trim().toLowerCase());
                    continue;
                }
                if (acct.AccountScope === 'Org Shared') {
                    if (isInboxAdmin) {
                        authorizedAccountIds.add(acct.ID.trim().toLowerCase());
                        continue;
                    }
                    if (acct.SyncPolicyJSON) {
                        try {
                            const policy = JSON.parse(acct.SyncPolicyJSON) as {
                                AuthorizedUserIDs?: unknown;
                                AuthorizedRoleIDs?: unknown;
                            };
                            const authorizedUsers = Array.isArray(policy?.AuthorizedUserIDs)
                                ? new UUIDSet(policy.AuthorizedUserIDs.filter((uid): uid is string => typeof uid === 'string'))
                                : null;
                            if (authorizedUsers?.Has(ctx.User.ID)) {
                                authorizedAccountIds.add(acct.ID.trim().toLowerCase());
                                continue;
                            }
                            if (Array.isArray(policy?.AuthorizedRoleIDs) && callerRoleIds.Size > 0) {
                                const authorizedRoles = new UUIDSet(
                                    policy.AuthorizedRoleIDs.filter((rid): rid is string => typeof rid === 'string'),
                                );
                                let matchedRole = false;
                                for (const callerRoleId of callerRoleIds) {
                                    if (authorizedRoles.Has(callerRoleId)) {
                                        matchedRole = true;
                                        break;
                                    }
                                }
                                if (matchedRole) {
                                    authorizedAccountIds.add(acct.ID.trim().toLowerCase());
                                }
                            }
                        } catch {
                            // Malformed SyncPolicyJSON fails closed.
                        }
                    }
                }
            }
            authorizedRows = authorizedRows.filter((r) => {
                const tidLower = r.ThreadID!.trim().toLowerCase();
                const acctId = activeThreadAccountById.get(tidLower);
                return Boolean(acctId && authorizedAccountIds.has(acctId.toLowerCase()));
            });
        }

        return this.projectRowsToEdges(
            authorizedRows,
            ctx,
            request,
            frontier,
            edgeType,
            config,
            {
                ThreadEntityID: threadEntity?.ID ?? null,
                MessageEntityID: messageEntity?.ID ?? null,
                UsersEntityID: usersEntity?.ID ?? null,
                OwnerUserID: ownerUserId,
            },
        );
    }

    private classifyFrontierNodes(
        nodes: readonly GraphNodeRef[],
        ctx: GraphProviderContext<InboxEntityLinkEdgeProviderConfig>,
        ids: {
            ThreadEntityID: string | null;
            MessageEntityID: string | null;
            UsersEntityID: string | null;
            OwnerUserID: string;
        },
    ): {
        HasMatches: boolean;
        IncludesOwnerUserNode: boolean;
        ThreadIDs: Set<string>;
        MessageIDs: Set<string>;
        TargetIDsByEntityID: UUIDMap<Set<string>>;
        FrontierKeys: Set<string>;
    } {
        const threadIds = new Set<string>();
        const messageIds = new Set<string>();
        const targetIdsByEntity = new UUIDMap<Set<string>>();
        const frontierKeys = new Set<string>();
        let includesOwnerUserNode = false;

        for (const node of nodes) {
            const recId = node.RecordID?.trim();
            if (!recId) continue;
            const resolvedEntity = node.EntityName ? ctx.Provider.EntityByName(node.EntityName) : undefined;
            const entityId = node.EntityID ?? resolvedEntity?.ID;
            const entityNameLower = (resolvedEntity?.Name ?? node.EntityName ?? '').trim().toLowerCase();
            frontierKeys.add(FormatGraphNodeKey(entityId ?? node.EntityName, recId));

            if (
                (ids.UsersEntityID && entityId && UUIDsEqual(entityId, ids.UsersEntityID)) ||
                entityNameLower === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase()
            ) {
                if (UUIDsEqual(recId, ids.OwnerUserID)) {
                    includesOwnerUserNode = true;
                }
                continue;
            }
            if (
                (ids.ThreadEntityID && entityId && UUIDsEqual(entityId, ids.ThreadEntityID)) ||
                entityNameLower === INBOX_THREADS_ENTITY.toLowerCase()
            ) {
                threadIds.add(recId);
                continue;
            }
            if (
                (ids.MessageEntityID && entityId && UUIDsEqual(entityId, ids.MessageEntityID)) ||
                entityNameLower === INBOX_MESSAGES_ENTITY.toLowerCase()
            ) {
                messageIds.add(recId);
                continue;
            }
            if (entityId) {
                let set = targetIdsByEntity.Get(entityId);
                if (!set) {
                    set = new Set<string>();
                    targetIdsByEntity.Set(entityId, set);
                }
                set.add(recId);
            }
        }

        return {
            HasMatches:
                includesOwnerUserNode ||
                threadIds.size > 0 ||
                messageIds.size > 0 ||
                targetIdsByEntity.Size > 0,
            IncludesOwnerUserNode: includesOwnerUserNode,
            ThreadIDs: threadIds,
            MessageIDs: messageIds,
            TargetIDsByEntityID: targetIdsByEntity,
            FrontierKeys: frontierKeys,
        };
    }

    private buildLinkFilter(
        ownerUserId: string,
        frontier: {
            IncludesOwnerUserNode: boolean;
            ThreadIDs: Set<string>;
            MessageIDs: Set<string>;
            TargetIDsByEntityID: UUIDMap<Set<string>>;
        },
        direction: GraphEdgeRequest['Direction'],
        config: InboxEntityLinkEdgeProviderConfig,
    ): string | null {
        const wantOut = direction === 'Out' || direction === 'Both';
        const wantIn = direction === 'In' || direction === 'Both';
        const scopeClauses: string[] = [];

        if (wantOut) {
            if (frontier.IncludesOwnerUserNode) {
                // Outbound from the owning user's personal graph root projects all confirmed/active links owned by this user.
                scopeClauses.push('1 = 1');
            } else {
                if (frontier.ThreadIDs.size > 0) {
                    const list = Array.from(frontier.ThreadIDs)
                        .map((id) => `'${EscapeSQLString(id)}'`)
                        .join(', ');
                    scopeClauses.push(`([ThreadID] IN (${list}))`);
                }
                if (frontier.MessageIDs.size > 0) {
                    const list = Array.from(frontier.MessageIDs)
                        .map((id) => `'${EscapeSQLString(id)}'`)
                        .join(', ');
                    scopeClauses.push(`([MessageID] IN (${list}))`);
                }
            }
        }

        if (wantIn && frontier.TargetIDsByEntityID.Size > 0) {
            for (const [entId, recIds] of frontier.TargetIDsByEntityID) {
                const list = Array.from(recIds)
                    .map((id) => `'${EscapeSQLString(id)}'`)
                    .join(', ');
                scopeClauses.push(`([TargetEntityID] = '${EscapeSQLString(entId)}' AND [TargetRecordID] IN (${list}))`);
            }
        }

        if (scopeClauses.length === 0) {
            return null;
        }

        const allowedStates = config.ConfirmedOnly ? `('Confirmed')` : `('Confirmed', 'Active')`;
        const parts: string[] = [
            `[ResolvedForUserID] = '${EscapeSQLString(ownerUserId)}'`,
            `[State] IN ${allowedStates}`,
            `(${scopeClauses.join(' OR ')})`,
        ];
        if (typeof config.MinConfidence === 'number' && Number.isFinite(config.MinConfidence) && config.MinConfidence > 0) {
            parts.push(`[Confidence] >= ${config.MinConfidence}`);
        }
        return parts.join(' AND ');
    }

    private projectRowsToEdges(
        rows: ReadonlyArray<InboxEntityLinkProjection>,
        ctx: GraphProviderContext<InboxEntityLinkEdgeProviderConfig>,
        request: GraphEdgeRequest,
        frontier: {
            IncludesOwnerUserNode: boolean;
            MessageIDs: Set<string>;
            FrontierKeys: Set<string>;
        },
        edgeType: string,
        config: InboxEntityLinkEdgeProviderConfig,
        ids: {
            ThreadEntityID: string | null;
            MessageEntityID: string | null;
            UsersEntityID: string | null;
            OwnerUserID: string;
        },
    ): GraphEdgeView[] {
        const minConfidence = typeof config.MinConfidence === 'number' ? config.MinConfidence : 0;
        const entitiesById = IndexByUUID(ctx.Provider.Entities);
        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const seenKeys = new Set<string>();
        const edges: GraphEdgeView[] = [];

        for (const row of rows) {
            // Defense-in-depth owner & state check in case a mock provider ignored ExtraFilter.
            if (!UUIDsEqual(row.ResolvedForUserID, ids.OwnerUserID)) {
                continue;
            }
            if (config.ConfirmedOnly ? row.State !== 'Confirmed' : row.State !== 'Confirmed' && row.State !== 'Active') {
                continue;
            }
            const confidence = typeof row.Confidence === 'number' ? row.Confidence : 0.85;
            if (confidence < minConfidence) {
                continue;
            }

            const targetEntityInfo = entitiesById.Get(row.TargetEntityID);
            const targetNode: GraphNodeRef = {
                EntityName: targetEntityInfo?.Name ?? row.TargetEntity ?? 'Unknown',
                EntityID: row.TargetEntityID,
                RecordID: String(row.TargetRecordID),
            };

            const sourceNode = this.resolveSourceNodeForRow(row, frontier, ids);
            if (!sourceNode) {
                continue;
            }

            const sourceKey = FormatGraphNodeKey(sourceNode.EntityID ?? sourceNode.EntityName, sourceNode.RecordID);
            const targetKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
            if (!((wantOut && frontier.FrontierKeys.has(sourceKey)) || (wantIn && frontier.FrontierKeys.has(targetKey)))) {
                continue;
            }

            const dedupKey = `${edgeType}:${sourceKey}:${targetKey}`;
            if (seenKeys.has(dedupKey)) {
                continue;
            }
            seenKeys.add(dedupKey);

            edges.push({
                ID: `derived:InboxEntityLinkEdgeProvider:${edgeType}:${sourceKey}:${targetKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: edgeType || GRAPH_DEFAULT_EDGE_TYPE,
                Source: sourceNode,
                Target: targetNode,
                IsDirected: true,
                Weight: Math.max(0, Math.min(1, confidence)),
                Description: `Derived from personal Inbox link (${row.State})`,
                Attributes: {
                    InboxEntityLinkID: row.ID,
                    ThreadID: row.ThreadID,
                    MessageID: row.MessageID ?? null,
                    LinkKind: row.LinkKind,
                    State: row.State,
                    Provenance: 'InboxEntityLinkEdgeProvider',
                },
                Origin: 'Derived',
                Status: 'Approved',
                Confidence: confidence,
            });
        }

        return edges;
    }

    private resolveSourceNodeForRow(
        row: InboxEntityLinkProjection,
        frontier: { IncludesOwnerUserNode: boolean; MessageIDs: Set<string> },
        ids: {
            ThreadEntityID: string | null;
            MessageEntityID: string | null;
            UsersEntityID: string | null;
            OwnerUserID: string;
        },
    ): GraphNodeRef | null {
        if (row.MessageID && frontier.MessageIDs.has(row.MessageID)) {
            return {
                EntityName: INBOX_MESSAGES_ENTITY,
                ...(ids.MessageEntityID ? { EntityID: ids.MessageEntityID } : {}),
                RecordID: row.MessageID,
            };
        }
        if (frontier.IncludesOwnerUserNode) {
            return {
                EntityName: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
                ...(ids.UsersEntityID ? { EntityID: ids.UsersEntityID } : {}),
                RecordID: ids.OwnerUserID,
            };
        }
        if (row.ThreadID) {
            return {
                EntityName: INBOX_THREADS_ENTITY,
                ...(ids.ThreadEntityID ? { EntityID: ids.ThreadEntityID } : {}),
                RecordID: row.ThreadID,
            };
        }
        return null;
    }
}

/** Tree-shaking anchor for {@link InboxEntityLinkEdgeProvider}. */
export function LoadInboxEntityLinkEdgeProvider(): void {
    void InboxEntityLinkEdgeProvider;
}
