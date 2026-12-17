/**
 * @fileoverview Graph-scoped, proposer-authorized evidence excerpt hydrator for Canon AI Review
 * briefs (Findings 758, 759, 779 & 837).
 *
 * Extracted from `CanonProposalReviewBatchHelpers.ts` to keep both files well under the 1000-line
 * standard limit.
 *
 * @module @memberjunction/ai-agents
 */

import { LogError, RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    GraphEngine,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentNoteEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJContentSourceEntity_IContentSourceGraphOverlayConfig,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS, type CanonReviewBriefEvidenceHighlight } from './CanonReviewBriefBuilder';
import { BuildEvidenceHighlight, ParseStoredEdgeEvidence, type StoredEdgeEvidence } from './CanonEvidenceHighlight';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const USERS_ENTITY = 'MJ: Users';
const USER_ROLES_ENTITY = 'MJ: User Roles';

/** Result returned by {@link HydrateCanonProposalEvidenceExcerpts}. */
export interface HydratedCanonEvidenceExcerpts {
    readonly ChunkExcerpts: UUIDMap<string>;
    readonly ItemExcerpts: UUIDMap<string>;
    readonly ConceptExcerpts: UUIDMap<string>;
    readonly EdgeExcerpts: UUIDMap<string>;
    readonly NoteExcerpts: UUIDMap<string>;
    /** Per cited chunk, the passage the proposal's extraction quoted, when it recorded located evidence. */
    readonly ChunkHighlights: UUIDMap<CanonReviewBriefEvidenceHighlight>;
    readonly ExcerptsWithheld: boolean;
    readonly ExcerptsWithheldReason: string | null;
}

/**
 * What the proposal is about, so the hydrator can find the extraction evidence for it: the proposed edge itself,
 * and for a concept the `SourcedFrom` edges that tie it to the cited chunks.
 */
export interface CanonEvidenceFocus {
    readonly GraphEdgeID?: string | null;
    readonly GraphConceptID?: string | null;
}

function clampExcerpt(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const singleLine = raw.replace(/\s+/g, ' ').trim();
    if (!singleLine) return null;
    return singleLine.length <= DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS
        ? singleLine
        : `${singleLine.slice(0, DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS - 1).trimEnd()}…`;
}

/**
 * Findings 759, 779 & 903: verifies whether a Content Source belongs to `targetGraphId` using the
 * real schema contract:
 * - `ContentSource.GraphID` column overrides `GraphOverlay.GraphID` as the primary graph;
 * - `Configuration.GraphOverlay.TargetGraphs` is ALWAYS consulted in addition to the primary graph
 *   (so column A with `TargetGraphs` containing B matches both A and B).
 */
export function ContentSourceBelongsToGraph(
    sourceGraphId: string | null | undefined,
    configJson: string | null | undefined,
    targetGraphId: string,
): boolean {
    const parsed = configJson ? SafeJSONParse<Record<string, unknown>>(configJson) : null;
    const overlay = (parsed && typeof parsed === 'object' ? parsed['GraphOverlay'] : undefined) as
        | Partial<MJContentSourceEntity_IContentSourceGraphOverlayConfig>
        | undefined;
    const colGraphId = typeof sourceGraphId === 'string' ? sourceGraphId.trim() : '';
    const overlayGraphId = typeof overlay?.GraphID === 'string' ? overlay.GraphID.trim() : '';
    const effectivePrimaryGraphId = colGraphId || overlayGraphId;
    if (effectivePrimaryGraphId && UUIDsEqual(effectivePrimaryGraphId, targetGraphId)) {
        return true;
    }
    const targetGraphs = overlay?.TargetGraphs;
    return (
        Array.isArray(targetGraphs) &&
        targetGraphs.some((tg) => typeof tg?.GraphID === 'string' && UUIDsEqual(tg.GraphID, targetGraphId))
    );
}

/**
 * Findings 779 & 837: resolves the proposal's author (`proposerUserId`) and verifies `Read`
 * permission on `targetGraphId`. Fails closed (`null`) when `proposerUserId` is missing, inactive,
 * or lacks `Read` on `targetGraphId`. Returns the proposer `UserInfo` so excerpt `RunView` reads
 * execute under the proposer's own field-level & row-level security.
 */
async function resolveAuthorizedProposerForTargetGraph(
    proposerUserId: string | null | undefined,
    targetGraphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UserInfo | null> {
    const trimmedProposerId = proposerUserId?.trim() ?? '';
    if (!trimmedProposerId) {
        return null;
    }
    if (UUIDsEqual(trimmedProposerId, contextUser.ID)) {
        const canRead = await GraphEngine.Instance.CanUserReadGraph(contextUser, targetGraphId, provider);
        return canRead ? contextUser : null;
    }
    let proposerUser: UserInfo;
    if (provider.EntityByName?.(USERS_ENTITY)) {
        const rv = RunView.FromMetadataProvider(provider);
        const [userRes, roleRes] = await Promise.all([
            rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'Type' | 'IsActive'>>(
                {
                    EntityName: USERS_ENTITY,
                    Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                    ExtraFilter: `[ID] = '${EscapeSQLString(trimmedProposerId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            ),
            provider.EntityByName?.(USER_ROLES_ENTITY)
                ? rv.RunView<Pick<MJUserRoleEntity, 'RoleID' | 'Role'>>(
                      {
                          EntityName: USER_ROLES_ENTITY,
                          Fields: ['RoleID', 'Role'],
                          ExtraFilter: `[UserID] = '${EscapeSQLString(trimmedProposerId)}'`,
                          IgnoreMaxRows: true,
                          ResultType: 'simple',
                          BypassCache: true,
                      },
                      contextUser,
                  )
                : Promise.resolve({ Success: true, Results: [] as Pick<MJUserRoleEntity, 'RoleID' | 'Role'>[], ErrorMessage: '' }),
        ]);
        if (!userRes.Success) {
            throw new Error(`Failed verifying proposer user '${trimmedProposerId}' for excerpt hydration: ${userRes.ErrorMessage ?? 'unknown error'}`);
        }
        if (!roleRes.Success) {
            throw new Error(`Failed verifying proposer roles for '${trimmedProposerId}' during excerpt hydration: ${roleRes.ErrorMessage ?? 'unknown error'}`);
        }
        const row = userRes.Results?.[0];
        if (!row || row.IsActive === false) {
            return null;
        }
        proposerUser = new UserInfo(provider, {
            ID: row.ID,
            Name: row.Name,
            Email: row.Email,
            Type: row.Type,
            IsActive: row.IsActive,
            UserRoles: (roleRes.Results ?? []).map((r) => ({ UserID: row.ID, RoleID: r.RoleID, Role: r.Role })),
        });
    } else {
        proposerUser = new UserInfo(provider, { ID: trimmedProposerId, Name: trimmedProposerId, UserRoles: [] });
    }
    const canRead = await GraphEngine.Instance.CanUserReadGraph(proposerUser, targetGraphId, provider);
    return canRead ? proposerUser : null;
}

async function resolveAllowedContentSourceIdsForGraph(
    sourceIds: UUIDSet,
    targetGraphId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const allowed = new UUIDSet();
    if (sourceIds.Size === 0 || !provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        return allowed;
    }
    const list = Array.from(sourceIds);
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJContentSourceEntity, 'ID' | 'GraphID' | 'Configuration'>>(
        {
            EntityName: CONTENT_SOURCES_ENTITY,
            Fields: ['ID', 'GraphID', 'Configuration'],
            ExtraFilter: `[ID] IN (${list.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            OrderBy: 'ID ASC',
            MaxRows: list.length,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`Failed verifying Content Source graph scope for excerpt hydration: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (row.ID && ContentSourceBelongsToGraph(row.GraphID, row.Configuration, targetGraphId)) {
            allowed.Add(row.ID);
        }
    }
    return allowed;
}

/**
 * Hydrates evidence excerpts for a Canon proposal strictly under the verified proposer's permissions
 * and same-graph scope boundaries (Findings 758, 759, 779 & 837).
 */
export async function HydrateCanonProposalEvidenceExcerpts(
    sources: readonly Pick<
        MJAIAgentLearningCycleProposalSourceEntity,
        'SourceEntityID' | 'SourceRecordID' | 'SourceGraphConceptID' | 'SourceGraphEdgeID' | 'SourceNoteID'
    >[],
    entitiesById: UUIDMap<{ ID: string; Name: string }>,
    targetGraphId: string,
    proposerUserId: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    focus?: CanonEvidenceFocus,
): Promise<HydratedCanonEvidenceExcerpts> {
    const chunkIds = new UUIDSet();
    const itemIds = new UUIDSet();
    const conceptIds = new UUIDSet();
    const edgeIds = new UUIDSet();
    const noteIds = new UUIDSet();

    for (const s of sources) {
        if (s.SourceGraphConceptID) conceptIds.Add(s.SourceGraphConceptID);
        if (s.SourceGraphEdgeID) edgeIds.Add(s.SourceGraphEdgeID);
        if (s.SourceNoteID) noteIds.Add(s.SourceNoteID);
        if (s.SourceEntityID && s.SourceRecordID) {
            const entName = entitiesById.Get(s.SourceEntityID)?.Name ?? '';
            if (entName === CONTENT_ITEM_CHUNKS_ENTITY) chunkIds.Add(s.SourceRecordID);
            else if (entName === CONTENT_ITEMS_ENTITY) itemIds.Add(s.SourceRecordID);
        }
    }

    const rv = RunView.FromMetadataProvider(provider);
    const ChunkExcerpts = new UUIDMap<string>();
    const ItemExcerpts = new UUIDMap<string>();
    const ConceptExcerpts = new UUIDMap<string>();
    const EdgeExcerpts = new UUIDMap<string>();
    const NoteExcerpts = new UUIDMap<string>();
    const hasHydratableSources =
        chunkIds.Size + itemIds.Size + conceptIds.Size + edgeIds.Size + noteIds.Size > 0;

    const authorizedProposer = await resolveAuthorizedProposerForTargetGraph(
        proposerUserId,
        targetGraphId,
        contextUser,
        provider,
    );
    if (!authorizedProposer) {
        return {
            ChunkExcerpts,
            ItemExcerpts,
            ConceptExcerpts,
            EdgeExcerpts,
            NoteExcerpts,
            ChunkHighlights: new UUIDMap<CanonReviewBriefEvidenceHighlight>(),
            ExcerptsWithheld: hasHydratableSources,
            ExcerptsWithheldReason: hasHydratableSources
                ? 'Evidence excerpts withheld because proposer read access on the target graph could not be verified.'
                : null,
        };
    }

    let withheldCount = 0;

    const loadRowsOrWithhold = async (entityName: string, ids: UUIDSet, fields: string[]): Promise<Record<string, unknown>[]> => {
        if (ids.Size === 0) return [];
        const list = Array.from(ids);
        const entityMeta = provider.EntityByName?.(entityName);
        if (!entityMeta) {
            // Finding 975: count missing entity metadata as withheld rather than silently returning [].
            withheldCount += list.length;
            return [];
        }
        // Findings 908 & 950: check entity Read permission directly via metadata before querying so a proposer
        // lacking Read on an evidence entity withholds excerpts cleanly without regex-matching error text.
        if (
            typeof entityMeta.GetUserPermisions === 'function' &&
            !entityMeta.GetUserPermisions(authorizedProposer).CanRead
        ) {
            withheldCount += list.length;
            return [];
        }
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: `[ID] IN (${list.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                OrderBy: 'ID ASC',
                MaxRows: list.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            authorizedProposer,
        );
        if (!res.Success) {
            throw new Error(`Failed hydrating evidence excerpts from '${entityName}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results ?? [];
    };

    const [chunkRows, directItemRows, conceptRows, edgeRows, noteRows] = await Promise.all([
        loadRowsOrWithhold(CONTENT_ITEM_CHUNKS_ENTITY, chunkIds, ['ID', 'ContentItemID', 'Text']),
        loadRowsOrWithhold(CONTENT_ITEMS_ENTITY, itemIds, ['ID', 'ContentSourceID', 'Name', 'Description', 'Text']),
        loadRowsOrWithhold(GRAPH_CONCEPTS_ENTITY, conceptIds, ['ID', 'GraphID', 'Status', 'Name', 'Description']),
        loadRowsOrWithhold(GRAPH_EDGES_ENTITY, edgeIds, ['ID', 'GraphID', 'Status', 'EdgeType', 'Description']),
        loadRowsOrWithhold(AGENT_NOTES_ENTITY, noteIds, ['ID', 'UserID', 'Status', 'IsCanonical', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'Note']),
    ]);

    for (const r of conceptRows) {
        const c = r as Partial<MJGraphConceptEntity>;
        if (!c.ID || !c.GraphID || !UUIDsEqual(c.GraphID, targetGraphId)) { withheldCount++; continue; }
        if (c.Status === 'Rejected' || c.Status === 'Deprecated') continue;
        const ex = clampExcerpt([c.Name, c.Description].filter(Boolean).join(': ') || null);
        if (ex) ConceptExcerpts.Set(c.ID, ex);
    }
    for (const r of edgeRows) {
        const e = r as Partial<MJGraphEdgeEntity>;
        if (!e.ID || !e.GraphID || !UUIDsEqual(e.GraphID, targetGraphId)) { withheldCount++; continue; }
        if (e.Status === 'Rejected') continue;
        const ex = clampExcerpt([e.EdgeType, e.Description].filter(Boolean).join(': ') || null);
        if (ex) EdgeExcerpts.Set(e.ID, ex);
    }
    const graphsEntityId = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;
    for (const r of noteRows) {
        const n = r as Partial<MJAIAgentNoteEntity>;
        if (!n.ID || n.Status !== 'Active') continue;
        const ownedByProposer = Boolean(proposerUserId && n.UserID && UUIDsEqual(n.UserID, proposerUserId));
        if (!n.IsCanonical && !ownedByProposer) { withheldCount++; continue; }
        // Finding 905: fail closed on any note scoped to another graph OR to a non-Graphs entity whose graph cannot be verified.
        const scopedRecordId = n.PrimaryScopeRecordID?.trim() ?? '';
        const scopedEntityId = n.PrimaryScopeEntityID?.trim() ?? '';
        if (scopedRecordId.length > 0 || scopedEntityId.length > 0) {
            const matchesTargetGraph =
                scopedRecordId.length > 0 &&
                UUIDsEqual(scopedRecordId, targetGraphId) &&
                (!graphsEntityId || !scopedEntityId || UUIDsEqual(scopedEntityId, graphsEntityId));
            if (!matchesTargetGraph) {
                withheldCount++;
                continue;
            }
        }
        const ex = clampExcerpt(typeof n.Note === 'string' ? n.Note : null);
        if (ex) NoteExcerpts.Set(n.ID, ex);
    }

    const itemSourceById = new UUIDMap<string>();
    const contentSourceIds = new UUIDSet();
    for (const r of directItemRows) {
        const it = r as Partial<MJContentItemEntity>;
        if (it.ID && it.ContentSourceID) {
            itemSourceById.Set(it.ID, it.ContentSourceID);
            contentSourceIds.Add(it.ContentSourceID);
        }
    }
    const chunkItemIdsToLookup = new UUIDSet();
    for (const r of chunkRows) {
        const ch = r as Partial<MJContentItemChunkEntity>;
        if (ch.ContentItemID && !itemSourceById.Has(ch.ContentItemID)) {
            chunkItemIdsToLookup.Add(ch.ContentItemID);
        }
    }
    if (chunkItemIdsToLookup.Size > 0) {
        const parentItems = await loadRowsOrWithhold(CONTENT_ITEMS_ENTITY, chunkItemIdsToLookup, ['ID', 'ContentSourceID']);
        for (const r of parentItems) {
            const it = r as Partial<MJContentItemEntity>;
            if (it.ID && it.ContentSourceID) {
                itemSourceById.Set(it.ID, it.ContentSourceID);
                contentSourceIds.Add(it.ContentSourceID);
            }
        }
    }
    const allowedSourceIds = await resolveAllowedContentSourceIdsForGraph(contentSourceIds, targetGraphId, authorizedProposer, provider);
    for (const r of directItemRows) {
        const it = r as Partial<MJContentItemEntity>;
        if (!it.ID || !it.ContentSourceID || !allowedSourceIds.Has(it.ContentSourceID)) { withheldCount++; continue; }
        const ex = clampExcerpt(it.Text ?? it.Description ?? it.Name ?? null);
        if (ex) ItemExcerpts.Set(it.ID, ex);
    }
    const readableChunkText = new UUIDMap<string>();
    for (const r of chunkRows) {
        const ch = r as Partial<MJContentItemChunkEntity>;
        const srcId = ch.ContentItemID ? itemSourceById.Get(ch.ContentItemID) : undefined;
        if (!ch.ID || !srcId || !allowedSourceIds.Has(srcId)) { withheldCount++; continue; }
        const ex = clampExcerpt(typeof ch.Text === 'string' ? ch.Text : null);
        if (ex) ChunkExcerpts.Set(ch.ID, ex);
        if (typeof ch.Text === 'string') readableChunkText.Set(ch.ID, ch.Text);
    }

    const focusEvidence = await loadFocusEdgeEvidence(focus, readableChunkText, targetGraphId, authorizedProposer, provider);
    const ChunkHighlights = BuildChunkHighlights(readableChunkText, focusEvidence);

    return {
        ChunkExcerpts,
        ItemExcerpts,
        ConceptExcerpts,
        EdgeExcerpts,
        NoteExcerpts,
        ChunkHighlights,
        ExcerptsWithheld: withheldCount > 0,
        ExcerptsWithheldReason:
            withheldCount > 0
                ? `${withheldCount} evidence excerpt(s) were withheld due to graph or scope access boundaries.`
                : null,
    };
}

/** Located evidence from one focus edge, and the chunk its offsets point into when the edge targets a chunk. */
export interface FocusEdgeEvidence {
    readonly TargetChunkID: string | null;
    readonly Evidence: StoredEdgeEvidence;
}

/**
 * Loads the stored extraction evidence for the proposal's own edge and, for a concept, its `SourcedFrom` edges to
 * the cited chunks. Reads run as the authorized proposer and are restricted to the target graph; a failed read
 * leaves the brief without highlights rather than failing the review.
 */
async function loadFocusEdgeEvidence(
    focus: CanonEvidenceFocus | undefined,
    readableChunkText: UUIDMap<string>,
    targetGraphId: string,
    authorizedProposer: UserInfo,
    provider: IMetadataProvider,
): Promise<FocusEdgeEvidence[]> {
    const edgeFilter = buildFocusEdgeFilter(focus, readableChunkText);
    const edgesMeta = provider.EntityByName?.(GRAPH_EDGES_ENTITY);
    if (!edgeFilter || !edgesMeta) {
        return [];
    }
    // Same tolerance as loadRowsOrWithhold: check Read when the metadata exposes permissions.
    if (typeof edgesMeta.GetUserPermisions === 'function' && !edgesMeta.GetUserPermisions(authorizedProposer).CanRead) {
        return [];
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEdgeEntity, 'ID' | 'GraphID' | 'TargetRecordID' | 'Attributes'>>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            Fields: ['ID', 'GraphID', 'TargetRecordID', 'Attributes'],
            ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraphId)}' AND (${edgeFilter})`,
            OrderBy: 'ID ASC',
            MaxRows: readableChunkText.Size + 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        authorizedProposer,
    );
    if (!res.Success) {
        LogError(`Canon review brief: could not load evidence for focus edges: ${res.ErrorMessage ?? 'unknown error'}`);
        return [];
    }
    const out: FocusEdgeEvidence[] = [];
    for (const row of res.Results ?? []) {
        const evidence = ParseStoredEdgeEvidence(row.Attributes);
        if (evidence) {
            const target = row.TargetRecordID && readableChunkText.Has(row.TargetRecordID) ? row.TargetRecordID : null;
            out.push({ TargetChunkID: target, Evidence: evidence });
        }
    }
    return out;
}

/** `ID = <edge>` and/or `SourceRecordID = <concept> AND TargetRecordID IN (<cited chunks>)`; null when there is nothing to load. */
function buildFocusEdgeFilter(focus: CanonEvidenceFocus | undefined, readableChunkText: UUIDMap<string>): string | null {
    if (!focus || readableChunkText.Size === 0) {
        return null;
    }
    const clauses: string[] = [];
    const edgeId = focus.GraphEdgeID?.trim();
    if (edgeId) {
        clauses.push(`[ID] = '${EscapeSQLString(edgeId)}'`);
    }
    const conceptId = focus.GraphConceptID?.trim();
    if (conceptId) {
        const chunkList = Array.from(readableChunkText.Keys()).map((id) => `'${EscapeSQLString(id)}'`).join(',');
        clauses.push(`([SourceRecordID] = '${EscapeSQLString(conceptId)}' AND [TargetRecordID] IN (${chunkList}))`);
    }
    return clauses.length > 0 ? clauses.join(' OR ') : null;
}

/**
 * Pairs focus evidence with readable chunk text. Evidence on an edge that targets a chunk applies to that chunk;
 * evidence on any other edge (for example a `RelatedTo` between two concepts) applies to whichever cited chunk
 * actually contains its passage. Only the first highlight per chunk is kept.
 */
export function BuildChunkHighlights(
    readableChunkText: UUIDMap<string>,
    focusEvidence: readonly FocusEdgeEvidence[],
): UUIDMap<CanonReviewBriefEvidenceHighlight> {
    const highlights = new UUIDMap<CanonReviewBriefEvidenceHighlight>();
    for (const item of focusEvidence) {
        const candidates = item.TargetChunkID ? [item.TargetChunkID] : Array.from(readableChunkText.Keys());
        for (const chunkId of candidates) {
            if (highlights.Has(chunkId)) continue;
            const highlight = BuildEvidenceHighlight(readableChunkText.Get(chunkId), item.Evidence);
            if (highlight) {
                highlights.Set(chunkId, highlight);
                break;
            }
        }
    }
    return highlights;
}
