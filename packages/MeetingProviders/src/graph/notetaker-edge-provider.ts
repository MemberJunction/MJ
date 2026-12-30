/**
 * @fileoverview Derived edge provider projecting a user's own `MJ: Notetaker Sessions` links
 * (`HostEntityID + HostRecordID`, `TranscriptID`, `AudioFileID`) as outbound personal graph edges.
 *
 * Strictly enforces Personal Graph ownership and the Entity-Layer Personal Graph Agent Binding Guard
 * (`EvaluatePersonalGraphAgentBinding`) with zero private meeting data copied into shared graphs.
 *
 * @module @memberjunction/meeting-providers
 */

import { RunView } from '@memberjunction/core';
import {
  BaseGraphEdgeProvider,
  EvaluatePersonalGraphAgentBinding,
  FormatGraphNodeKey,
  GetPersonalGraphOwnerUserID,
  GRAPH_DEFAULT_EDGE_TYPE,
  IsPersonalUserGraph,
  MatchesEdgeTypeFilter,
  PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
  ResolveMaxRowsPerStep,
  type GraphEdgeRequest,
  type GraphEdgeView,
  type GraphNodeRef,
  type GraphProviderContext,
  type MJNotetakerSessionEntityType,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const NOTETAKER_SESSIONS_ENTITY = 'MJ: Notetaker Sessions';
const TRANSCRIPTS_ENTITY = 'MJ: Transcripts';
const FILES_ENTITY = 'MJ: Files';
const REFERENCED_DOCUMENT_EDGE_TYPE = 'ReferencedDocument';
const DEFAULT_DERIVED_WEIGHT = 0.9; // High confidence for explicit session-to-host and session-to-transcript links

/** Configuration stored in `MJ: Graph Edge Providers.Configuration` for {@link NotetakerEdgeProvider}. */
export interface NotetakerEdgeProviderConfig {
  /** Edge type emitted for session -> host business record links. Defaults to `'Mentions'`. */
  EdgeType?: string;
  /** Maximum rows returned per expansion step. */
  MaxRowsPerStep?: number;
}

type NotetakerSessionProjection = Pick<
  MJNotetakerSessionEntityType,
  'ID' | 'Title' | 'OwnerUserID' | 'HostEntityID' | 'HostEntity' | 'HostRecordID' | 'TranscriptID' | 'AudioFileID' | 'Status'
>;

/**
 * Projects a user's own `MJ: Notetaker Sessions` links as derived outbound personal edges.
 */
@RegisterClass(BaseGraphEdgeProvider, 'NotetakerEdgeProvider')
export class NotetakerEdgeProvider extends BaseGraphEdgeProvider<NotetakerEdgeProviderConfig> {
  public async GetEdges(
    request: GraphEdgeRequest,
    ctx: GraphProviderContext<NotetakerEdgeProviderConfig>,
  ): Promise<GraphEdgeView[]> {
    if (request.Nodes.length === 0 || request.Direction === 'In' || !ctx.User?.ID || ctx.User.IsActive === false) {
      return [];
    }
    if (!IsPersonalUserGraph(ctx.Graph, ctx.Provider)) {
      return [];
    }
    const ownerUserId = GetPersonalGraphOwnerUserID(ctx.Graph, ctx.Provider);
    if (!ownerUserId || !UUIDsEqual(ownerUserId, ctx.User.ID)) {
      return [];
    }
    const binding = await EvaluatePersonalGraphAgentBinding(ctx.Provider, ctx.User, 'read');
    if (!binding.Allowed) {
      return [];
    }
    const sessionsEntity = ctx.Provider.EntityByName(NOTETAKER_SESSIONS_ENTITY);
    if (!sessionsEntity) {
      return [];
    }

    const edgeType = ctx.Config?.EdgeType?.trim() || GRAPH_DEFAULT_EDGE_TYPE;
    const emitHost = MatchesEdgeTypeFilter(edgeType, request.EdgeTypes);
    const emitDoc = MatchesEdgeTypeFilter(REFERENCED_DOCUMENT_EDGE_TYPE, request.EdgeTypes);
    if (!emitHost && !emitDoc) {
      return [];
    }

    const filter = this.buildSessionFilter(request.Nodes, ctx.User.ID);
    if (!filter) {
      return [];
    }

    const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<NotetakerSessionProjection>(
      {
        EntityName: NOTETAKER_SESSIONS_ENTITY,
        ExtraFilter: filter,
        Fields: ['ID', 'Title', 'OwnerUserID', 'HostEntityID', 'HostEntity', 'HostRecordID', 'TranscriptID', 'AudioFileID', 'Status'],
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: maxRows,
        ResultType: 'simple',
      },
      ctx.User,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return [];
    }
    if (res.Results.length >= maxRows) {
      this.LogTruncation('NotetakerEdgeProvider', NOTETAKER_SESSIONS_ENTITY, maxRows, ctx.Graph.Name);
    }

    const edges: GraphEdgeView[] = [];
    for (const session of res.Results) {
      if (!session.ID || !UUIDsEqual(session.OwnerUserID, ctx.User.ID) || session.Status === 'Cancelled') {
        continue;
      }
      const source: GraphNodeRef = { EntityName: NOTETAKER_SESSIONS_ENTITY, RecordID: session.ID };
      if (emitHost && session.HostEntity?.trim() && session.HostRecordID?.trim()) {
        edges.push(
          this.buildEdge(ctx, source, { EntityName: session.HostEntity.trim(), RecordID: session.HostRecordID.trim() }, edgeType, session.Title),
        );
      }
      if (emitDoc && session.TranscriptID?.trim() && ctx.Provider.EntityByName(TRANSCRIPTS_ENTITY)) {
        edges.push(
          this.buildEdge(ctx, source, { EntityName: TRANSCRIPTS_ENTITY, RecordID: session.TranscriptID.trim() }, REFERENCED_DOCUMENT_EDGE_TYPE, session.Title),
        );
      }
      if (emitDoc && session.AudioFileID?.trim() && ctx.Provider.EntityByName(FILES_ENTITY)) {
        edges.push(
          this.buildEdge(ctx, source, { EntityName: FILES_ENTITY, RecordID: session.AudioFileID.trim() }, REFERENCED_DOCUMENT_EDGE_TYPE, session.Title),
        );
      }
    }
    return edges;
  }

  private buildSessionFilter(nodes: readonly GraphNodeRef[], userId: string): string | null {
    const ownerClause = `OwnerUserID = '${EscapeSQLString(userId)}'`;
    const sessionIds: string[] = [];
    let includeAllOwn = false;

    for (const node of nodes) {
      const lower = node.EntityName.trim().toLowerCase();
      if (lower === PERSONAL_GRAPH_SCOPE_ENTITY_NAME.toLowerCase() && UUIDsEqual(node.RecordID, userId)) {
        includeAllOwn = true;
      } else if (lower === NOTETAKER_SESSIONS_ENTITY.toLowerCase() && node.RecordID?.trim()) {
        sessionIds.push(node.RecordID.trim());
      }
    }
    if (includeAllOwn) {
      return ownerClause;
    }
    if (sessionIds.length === 0) {
      return null;
    }
    const inList = sessionIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    return `${ownerClause} AND ID IN (${inList})`;
  }

  private buildEdge(
    ctx: GraphProviderContext<NotetakerEdgeProviderConfig>,
    source: GraphNodeRef,
    target: GraphNodeRef,
    typeName: string,
    title: string | null | undefined,
  ): GraphEdgeView {
    const sourceKey = FormatGraphNodeKey(source.EntityName, source.RecordID);
    const targetKey = FormatGraphNodeKey(target.EntityName, target.RecordID);
    return {
      ID: `derived:NotetakerEdgeProvider:${typeName}:${sourceKey}:${targetKey}`,
      GraphName: ctx.Graph.Name,
      TypeName: typeName,
      Source: source,
      Target: target,
      IsDirected: true,
      Weight: DEFAULT_DERIVED_WEIGHT,
      Description: title?.trim() ? `From Notetaker session: ${title.trim()}` : 'From Notetaker session',
      Attributes: null,
      Origin: 'Derived',
      Status: 'Approved',
      Confidence: DEFAULT_DERIVED_WEIGHT,
    };
  }
}
