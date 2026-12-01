import { RunView } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJTagEntityType, MJTaggedItemEntityType } from '../../generated/entities/__mj';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
} from '../BaseGraphEdgeProvider';

/** Configuration for {@link TagEdgeProvider}. */
export interface TagEdgeProviderConfig {
    DefaultWeight?: number;
    MaxRowsPerStep?: number;
}

const TAGGED_ITEMS_ENTITY = 'MJ: Tagged Items';
const TAGS_ENTITY = 'MJ: Tags';
const DEFAULT_TAGGED_WEIGHT = 0.7; // Matches seeded Tagged edge type DefaultWeight

type TaggedItemRow = Pick<MJTaggedItemEntityType, 'ID' | 'TagID' | 'EntityID' | 'RecordID' | 'Weight' | 'Entity'>;
type TagRow = Pick<MJTagEntityType, 'ID' | 'Name' | 'DisplayName' | 'Status'>;

/**
 * Derived edge provider projecting `Tagged` edges from `MJ: Tagged Items` to active `MJ: Tags`
 * (Canon Decision D22 / Slice 2.1).
 *
 * `Tagged` edges are strictly derived (`AllowStored = false`) and never persisted in `MJ: Graph Edges`.
 * Tags are never Canon members (no `BaseCanonMemberAdapter` is registered for `MJ: Tags`); only
 * `Status = 'Active'` tags are projected, and every read executes as `ctx.User`.
 */
@RegisterClass(BaseGraphEdgeProvider, 'TagEdgeProvider')
export class TagEdgeProvider extends BaseGraphEdgeProvider<TagEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<TagEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0 || !MatchesEdgeTypeFilter('Tagged', request.EdgeTypes)) {
            return [];
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const tagsMetaEntity = ctx.Provider.EntityByName(TAGS_ENTITY);

        const idsByEntityId = new UUIDMap<Set<string>>();
        const frontierTagIds = new UUIDSet();
        const frontierKeys = new Set<string>();

        for (const node of request.Nodes) {
            const recId = node.RecordID.trim();
            if (!recId) continue;
            const lower = node.EntityName.trim().toLowerCase();
            if (lower === 'mj: tags' || lower === 'tags') {
                frontierTagIds.Add(recId);
                frontierKeys.add(FormatGraphNodeKey(tagsMetaEntity?.ID ?? TAGS_ENTITY, recId));
                continue;
            }
            const resolvedEntity = node.EntityName ? ctx.Provider.EntityByName(node.EntityName) : undefined;
            const entityId = node.EntityID ?? resolvedEntity?.ID;
            if (!entityId) continue;
            frontierKeys.add(FormatGraphNodeKey(entityId, recId));
            let recSet = idsByEntityId.Get(entityId);
            if (!recSet) {
                recSet = new Set<string>();
                idsByEntityId.Set(entityId, recSet);
            }
            recSet.add(recId);
        }

        const dirClauses: string[] = [];
        if (wantOut && idsByEntityId.Size > 0) {
            for (const [entId, recSet] of idsByEntityId) {
                const quotedIds = Array.from(recSet).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                dirClauses.push(`([EntityID] = '${EscapeSQLString(entId)}' AND [RecordID] IN (${quotedIds}))`);
            }
        }
        if (wantIn && frontierTagIds.Size > 0) {
            const quotedTagIds = Array.from(frontierTagIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            dirClauses.push(`[TagID] IN (${quotedTagIds})`);
        }
        if (dirClauses.length === 0) {
            return [];
        }

        const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const itemRes = await rv.RunView<TaggedItemRow>(
            {
                EntityName: TAGGED_ITEMS_ENTITY,
                ExtraFilter: dirClauses.join(' OR '),
                Fields: ['ID', 'TagID', 'EntityID', 'RecordID', 'Weight', 'Entity'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!itemRes.Success || !Array.isArray(itemRes.Results) || itemRes.Results.length === 0) {
            return [];
        }
        if (itemRes.Results.length >= maxRows) {
            this.LogTruncation('TagEdgeProvider', TAGGED_ITEMS_ENTITY, maxRows, ctx.Graph.Name);
        }

        const tagIds = new UUIDSet();
        for (const row of itemRes.Results) {
            if (row.TagID) tagIds.Add(row.TagID);
        }
        if (tagIds.Size === 0) {
            return [];
        }

        const activeTags = await this.loadActiveTags(tagIds, maxRows, ctx);
        if (activeTags.Size === 0) {
            return [];
        }

        const defaultWeight =
            typeof ctx.Config?.DefaultWeight === 'number' && Number.isFinite(ctx.Config.DefaultWeight)
                ? clampUnitWeight(ctx.Config.DefaultWeight)
                : DEFAULT_TAGGED_WEIGHT;
        const entitiesById = IndexByUUID(ctx.Provider.Entities);
        const edges: GraphEdgeView[] = [];

        for (const row of itemRes.Results) {
            if (!row.TagID || !row.EntityID || !row.RecordID) continue;
            const tag = activeTags.Get(row.TagID);
            if (!tag) continue;

            const sourceEntity = entitiesById.Get(row.EntityID);
            const sourceNode: GraphNodeRef = {
                EntityName: sourceEntity?.Name ?? row.Entity ?? 'Unknown',
                EntityID: row.EntityID,
                RecordID: String(row.RecordID),
            };
            const targetNode: GraphNodeRef = {
                EntityName: TAGS_ENTITY,
                EntityID: tagsMetaEntity?.ID,
                RecordID: tag.ID,
            };
            const sKey = FormatGraphNodeKey(sourceNode.EntityID ?? sourceNode.EntityName, sourceNode.RecordID);
            const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
            if (!((wantOut && frontierKeys.has(sKey)) || (wantIn && frontierKeys.has(tKey)))) {
                continue;
            }

            const weight =
                typeof row.Weight === 'number' && Number.isFinite(row.Weight) && row.Weight > 0
                    ? clampUnitWeight(row.Weight)
                    : defaultWeight;
            const label = tag.DisplayName || tag.Name;
            edges.push({
                ID: `derived:TagEdgeProvider:Tagged:${sKey}:${tKey}`,
                GraphName: ctx.Graph.Name,
                TypeName: 'Tagged',
                InverseTypeName: 'Tags',
                Source: sourceNode,
                Target: targetNode,
                IsDirected: true,
                Weight: weight,
                Description: `Tagged with ${label}`,
                Attributes: { TaggedItemID: row.ID, TagName: tag.Name },
                Origin: 'Derived',
                Status: 'Approved',
                Confidence: null,
            });
        }

        return edges;
    }

    private async loadActiveTags(
        ids: UUIDSet,
        maxRows: number,
        ctx: GraphProviderContext<TagEdgeProviderConfig>,
    ): Promise<UUIDMap<TagRow>> {
        const quoted = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<TagRow>(
            {
                EntityName: TAGS_ENTITY,
                ExtraFilter: `[ID] IN (${quoted}) AND [Status] = 'Active'`,
                Fields: ['ID', 'Name', 'DisplayName', 'Status'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        const map = new UUIDMap<TagRow>();
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.ID && row.Status === 'Active') {
                    map.Set(row.ID, row);
                }
            }
        }
        return map;
    }
}

function clampUnitWeight(weight: number): number {
    return Math.max(0, Math.min(1, weight));
}

/** Tree-shaking anchor for {@link TagEdgeProvider}. */
export function LoadTagEdgeProvider(): void {
    void TagEdgeProvider;
}
