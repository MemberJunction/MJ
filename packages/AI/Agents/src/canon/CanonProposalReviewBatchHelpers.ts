/**
 * @fileoverview Settings-backed cap loaders and evidence/dependent hydration helpers for
 * `CanonProposalReviewBatchRunner` and `CanonProposalAIReviewer` (Findings 731, 732, 733, 747 & 750).
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    LogWarning,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION,
    LockAndReadProposalRowInTx,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RunWithInMemoryProposalLock,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentProposalBlindReviewEntity,
    type MJAIAgentRequestEntity,
    type MJApplicationEntity,
    type MJApplicationSettingEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS,
    type CanonAIReviewerDecisionValue,
    type CanonReviewBrief,
    type CanonReviewBriefDependent,
    type CanonReviewBriefEvidenceLink,
} from './CanonReviewBriefBuilder';

const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const APPLICATIONS_ENTITY = 'MJ: Applications';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';

/** Named Knowledge Hub setting keys controlling AI Review batch caps (Findings 731 & 733). */
export const CANON_AI_REVIEW_BATCH_SETTING_KEYS = {
    DefaultBatchSize: 'canon.aiReview.defaultBatchSize',
    MaxBatchSize: 'canon.aiReview.maxBatchSize',
    MaxEvidenceLinks: 'canon.aiReview.maxEvidenceLinks',
    MaxDependents: 'canon.aiReview.maxDependents',
    MaxReviewAttempts: 'canon.aiReview.maxReviewAttempts',
    MaxAutonomyHistoryRows: 'canon.aiReview.maxAutonomyHistoryRows',
} as const;

const DEFAULT_BATCH_SIZE = 20; // Default proposals per run; overridable via canon.aiReview.defaultBatchSize
const DEFAULT_MAX_BATCH_SIZE = 100; // Default batch ceiling; overridable via canon.aiReview.maxBatchSize
const DEFAULT_MAX_EVIDENCE_LINKS = 50; // Default evidence cap; overridable via canon.aiReview.maxEvidenceLinks
const DEFAULT_MAX_DEPENDENTS = 25; // Default dependents cap; overridable via canon.aiReview.maxDependents
const DEFAULT_MAX_REVIEW_ATTEMPTS = 3; // Default retry ceiling before marking ReviewState=Failed
const DEFAULT_MAX_AUTONOMY_HISTORY_ROWS = 500; // Default settled proposal history cap

/** Resolved operational caps applied to a batch invocation (Finding 733). */
export interface CanonProposalReviewBatchCaps {
    readonly DefaultBatchSize: number;
    readonly MaxBatchSize: number;
    readonly EffectiveBatchSize: number;
    readonly MaxEvidenceLinks: number;
    readonly MaxDependents: number;
    readonly MaxReviewAttempts: number;
    readonly MaxAutonomyHistoryRows: number;
}

/**
 * Shared Knowledge Hub numeric setting reader with logged fallback (Findings 595, 733 & 750).
 */
export async function ReadCanonKnowledgeHubNumericSetting(
    settingKey: string,
    defaultValue: number,
    minValue: number,
    maxValue: number,
    isInteger: boolean,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<number> {
    const resolvedProvider = provider ?? contextUser?.OwningProvider;
    if (
        !resolvedProvider ||
        !resolvedProvider.EntityByName?.(APPLICATION_SETTINGS_ENTITY) ||
        !resolvedProvider.EntityByName?.(APPLICATIONS_ENTITY)
    ) {
        LogWarning(
            `CanonProposalAIReviewer: '${APPLICATION_SETTINGS_ENTITY}'/'${APPLICATIONS_ENTITY}' metadata unavailable while reading '${settingKey}'; using default ${defaultValue}.`,
        );
        return defaultValue;
    }
    try {
        const rv = RunView.FromMetadataProvider(resolvedProvider);
        const appRes = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
            {
                EntityName: APPLICATIONS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[Name] = '${EscapeSQLString(KNOWLEDGE_HUB_APP_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        const appId = appRes.Success ? appRes.Results?.[0]?.ID?.trim() || null : null;
        if (!appId) {
            LogWarning(
                `CanonProposalAIReviewer: '${KNOWLEDGE_HUB_APP_NAME}' application not found while reading '${settingKey}'; using default ${defaultValue}.`,
            );
            return defaultValue;
        }
        const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[Name] = '${EscapeSQLString(settingKey)}' AND [ApplicationID] = '${EscapeSQLString(appId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            LogWarning(
                `CanonProposalAIReviewer: failed reading setting '${settingKey}' (${res.ErrorMessage ?? 'unknown error'}); using default ${defaultValue}.`,
            );
            return defaultValue;
        }
        if (!res.Results || res.Results.length === 0) {
            LogWarning(
                `CanonProposalAIReviewer: setting '${settingKey}' not found for '${KNOWLEDGE_HUB_APP_NAME}'; using default ${defaultValue}.`,
            );
            return defaultValue;
        }
        const parsed = Number(res.Results[0].Value);
        if (Number.isFinite(parsed) && parsed >= minValue && parsed <= maxValue) {
            return isInteger ? Math.floor(parsed) : parsed;
        }
        LogError(
            `CanonProposalAIReviewer: ignoring out-of-range '${settingKey}' value '${String(res.Results[0].Value)}' (must be in [${minValue}, ${maxValue}]); using default ${defaultValue}.`,
        );
        return defaultValue;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonProposalAIReviewer: error reading '${settingKey}'; using default ${defaultValue}: ${msg}`);
        return defaultValue;
    }
}

/** Reads all AI-review batch caps from `MJ: Application Settings` (`Knowledge Hub`, Findings 731 & 733). */
export async function ReadCanonReviewBatchCaps(
    requestedMaxProposals: number | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonProposalReviewBatchCaps> {
    let defaultBatch = DEFAULT_BATCH_SIZE;
    let maxBatch = DEFAULT_MAX_BATCH_SIZE;
    let maxEvidence = DEFAULT_MAX_EVIDENCE_LINKS;
    let maxDependents = DEFAULT_MAX_DEPENDENTS;
    let maxAttempts = DEFAULT_MAX_REVIEW_ATTEMPTS;
    let maxAutonomyHistory = DEFAULT_MAX_AUTONOMY_HISTORY_ROWS;

    if (provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY) && provider.EntityByName?.(APPLICATIONS_ENTITY)) {
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const appRes = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
                {
                    EntityName: APPLICATIONS_ENTITY,
                    Fields: ['ID'],
                    ExtraFilter: `[Name] = '${EscapeSQLString(KNOWLEDGE_HUB_APP_NAME)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            );
            const appId = appRes.Success ? appRes.Results?.[0]?.ID?.trim() || null : null;
            if (appId) {
                const keys = Object.values(CANON_AI_REVIEW_BATCH_SETTING_KEYS)
                    .map((k) => `'${EscapeSQLString(k)}'`)
                    .join(',');
                const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
                    {
                        EntityName: APPLICATION_SETTINGS_ENTITY,
                        Fields: ['Name', 'Value'],
                        ExtraFilter: `[ApplicationID] = '${EscapeSQLString(appId)}' AND [Name] IN (${keys})`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    contextUser,
                );
                if (res.Success) {
                    const readInt = (raw: string | null | undefined, min: number, max: number, fallback: number, name: string): number => {
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= min && n <= max) return Math.floor(n);
                        LogWarning(`RunCanonProposalReviewBatch: ignoring out-of-range setting '${name}'='${String(raw)}'; using ${fallback}.`);
                        return fallback;
                    };
                    for (const row of res.Results ?? []) {
                        switch (row.Name) {
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.DefaultBatchSize:
                                defaultBatch = readInt(row.Value, 1, 1000, DEFAULT_BATCH_SIZE, row.Name);
                                break;
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxBatchSize:
                                maxBatch = readInt(row.Value, 1, 1000, DEFAULT_MAX_BATCH_SIZE, row.Name);
                                break;
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxEvidenceLinks:
                                maxEvidence = readInt(row.Value, 1, 500, DEFAULT_MAX_EVIDENCE_LINKS, row.Name);
                                break;
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxDependents:
                                maxDependents = readInt(row.Value, 1, 500, DEFAULT_MAX_DEPENDENTS, row.Name);
                                break;
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxReviewAttempts:
                                maxAttempts = readInt(row.Value, 1, 20, DEFAULT_MAX_REVIEW_ATTEMPTS, row.Name);
                                break;
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxAutonomyHistoryRows:
                                maxAutonomyHistory = readInt(row.Value, 10, 10000, DEFAULT_MAX_AUTONOMY_HISTORY_ROWS, row.Name);
                                break;
                        }
                    }
                }
            }
        } catch (err: unknown) {
            LogWarning(`RunCanonProposalReviewBatch: failed reading cap settings; using defaults: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    const effectiveBatchSize = Math.max(1, Math.min(maxBatch, Math.floor(requestedMaxProposals ?? defaultBatch)));
    return {
        DefaultBatchSize: defaultBatch,
        MaxBatchSize: maxBatch,
        EffectiveBatchSize: effectiveBatchSize,
        MaxEvidenceLinks: maxEvidence,
        MaxDependents: maxDependents,
        MaxReviewAttempts: maxAttempts,
        MaxAutonomyHistoryRows: maxAutonomyHistory,
    };
}

function clampExcerpt(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const singleLine = raw.replace(/\s+/g, ' ').trim();
    if (!singleLine) return null;
    return singleLine.length <= DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS
        ? singleLine
        : `${singleLine.slice(0, DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS - 1).trimEnd()}…`;
}

interface ContentSourceOverlayConfigShape {
    GraphOverlay?: { GraphID?: string; GraphIDs?: string[]; graphId?: string; graphIds?: string[] };
    graphOverlay?: { GraphID?: string; GraphIDs?: string[]; graphId?: string; graphIds?: string[] };
}

function contentSourceBelongsToGraph(configJson: string | null | undefined, targetGraphId: string): boolean {
    if (!configJson || !targetGraphId) return false;
    const parsed = SafeJSONParse<ContentSourceOverlayConfigShape>(configJson);
    const overlay = parsed?.GraphOverlay ?? parsed?.graphOverlay;
    if (!overlay) return false;
    const single = overlay.GraphID ?? overlay.graphId;
    if (single && UUIDsEqual(single, targetGraphId)) return true;
    const multi = overlay.GraphIDs ?? overlay.graphIds;
    return Array.isArray(multi) && multi.some((gid) => typeof gid === 'string' && UUIDsEqual(gid, targetGraphId));
}

async function resolveAllowedContentSourceIdsForGraph(
    sourceIds: UUIDSet,
    targetGraphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const allowed = new UUIDSet();
    if (sourceIds.Size === 0 || !provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        return allowed;
    }
    const list = Array.from(sourceIds);
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJContentSourceEntity, 'ID' | 'Configuration'>>(
        {
            EntityName: CONTENT_SOURCES_ENTITY,
            Fields: ['ID', 'Configuration'],
            ExtraFilter: `[ID] IN (${list.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            OrderBy: 'ID ASC',
            MaxRows: list.length,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed verifying Content Source graph scope for excerpt hydration: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (row.ID && contentSourceBelongsToGraph(row.Configuration, targetGraphId)) {
            allowed.Add(row.ID);
        }
    }
    return allowed;
}

async function hydrateEvidenceExcerpts(
    sources: readonly Pick<
        MJAIAgentLearningCycleProposalSourceEntity,
        'SourceEntityID' | 'SourceRecordID' | 'SourceGraphConceptID' | 'SourceGraphEdgeID' | 'SourceNoteID'
    >[],
    entitiesById: UUIDMap<{ ID: string; Name: string }>,
    targetGraphId: string,
    proposerUserId: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly ChunkExcerpts: UUIDMap<string>;
    readonly ItemExcerpts: UUIDMap<string>;
    readonly ConceptExcerpts: UUIDMap<string>;
    readonly EdgeExcerpts: UUIDMap<string>;
    readonly NoteExcerpts: UUIDMap<string>;
}> {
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

    const loadRowsOrThrow = async (entityName: string, ids: UUIDSet, fields: string[]): Promise<Record<string, unknown>[]> => {
        if (ids.Size === 0 || !provider.EntityByName?.(entityName)) return [];
        const list = Array.from(ids);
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
            contextUser,
        );
        // Finding 758: fail the item on read error instead of silently substituting null excerpts.
        if (!res.Success) {
            throw new Error(`Failed hydrating evidence excerpts from '${entityName}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results ?? [];
    };

    const [chunkRows, directItemRows, conceptRows, edgeRows, noteRows] = await Promise.all([
        loadRowsOrThrow(CONTENT_ITEM_CHUNKS_ENTITY, chunkIds, ['ID', 'ContentItemID', 'Text']),
        loadRowsOrThrow(CONTENT_ITEMS_ENTITY, itemIds, ['ID', 'ContentSourceID', 'Name', 'Description', 'Text']),
        loadRowsOrThrow(GRAPH_CONCEPTS_ENTITY, conceptIds, ['ID', 'GraphID', 'Status', 'Name', 'Description']),
        loadRowsOrThrow(GRAPH_EDGES_ENTITY, edgeIds, ['ID', 'GraphID', 'Status', 'EdgeType', 'Description']),
        loadRowsOrThrow(AGENT_NOTES_ENTITY, noteIds, ['ID', 'UserID', 'Status', 'IsCanonical', 'Note']),
    ]);

    // Finding 759: enforce same-graph / scope confidentiality before copying ANY excerpt text into ReviewBrief.
    for (const r of conceptRows) {
        const c = r as Partial<MJGraphConceptEntity>;
        if (!c.ID || !c.GraphID || !UUIDsEqual(c.GraphID, targetGraphId)) continue;
        if (c.Status === 'Rejected' || c.Status === 'Deprecated') continue;
        const ex = clampExcerpt([c.Name, c.Description].filter(Boolean).join(': ') || null);
        if (ex) ConceptExcerpts.Set(c.ID, ex);
    }
    for (const r of edgeRows) {
        const e = r as Partial<MJGraphEdgeEntity>;
        if (!e.ID || !e.GraphID || !UUIDsEqual(e.GraphID, targetGraphId)) continue;
        if (e.Status === 'Rejected') continue;
        const ex = clampExcerpt([e.EdgeType, e.Description].filter(Boolean).join(': ') || null);
        if (ex) EdgeExcerpts.Set(e.ID, ex);
    }
    for (const r of noteRows) {
        const n = r as Partial<MJAIAgentNoteEntity>;
        if (!n.ID || n.Status !== 'Active') continue;
        // Only hydrate canonical/shared notes or notes belonging to the proposal's own proposer.
        const ownedByProposer = Boolean(proposerUserId && n.UserID && UUIDsEqual(n.UserID, proposerUserId));
        if (!n.IsCanonical && !ownedByProposer) continue;
        const ex = clampExcerpt(typeof n.Note === 'string' ? n.Note : null);
        if (ex) NoteExcerpts.Set(n.ID, ex);
    }

    // Resolve ContentSourceID for chunks & items so cross-graph content text is never copied into ReviewBrief.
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
        const parentItems = await loadRowsOrThrow(CONTENT_ITEMS_ENTITY, chunkItemIdsToLookup, ['ID', 'ContentSourceID']);
        for (const r of parentItems) {
            const it = r as Partial<MJContentItemEntity>;
            if (it.ID && it.ContentSourceID) {
                itemSourceById.Set(it.ID, it.ContentSourceID);
                contentSourceIds.Add(it.ContentSourceID);
            }
        }
    }
    const allowedSourceIds = await resolveAllowedContentSourceIdsForGraph(contentSourceIds, targetGraphId, contextUser, provider);
    for (const r of directItemRows) {
        const it = r as Partial<MJContentItemEntity>;
        if (!it.ID || !it.ContentSourceID || !allowedSourceIds.Has(it.ContentSourceID)) continue;
        const ex = clampExcerpt(it.Text ?? it.Description ?? it.Name ?? null);
        if (ex) ItemExcerpts.Set(it.ID, ex);
    }
    for (const r of chunkRows) {
        const ch = r as Partial<MJContentItemChunkEntity>;
        const srcId = ch.ContentItemID ? itemSourceById.Get(ch.ContentItemID) : undefined;
        if (!ch.ID || !srcId || !allowedSourceIds.Has(srcId)) continue;
        const ex = clampExcerpt(typeof ch.Text === 'string' ? ch.Text : null);
        if (ex) ChunkExcerpts.Set(ch.ID, ex);
    }

    return { ChunkExcerpts, ItemExcerpts, ConceptExcerpts, EdgeExcerpts, NoteExcerpts };
}

/**
 * Loads bounded evidence links with deterministic ordering and graph-scoped excerpt hydration;
 * throws on read error (Findings 732, 733, 747, 758 & 759).
 */
export async function LoadProposalEvidenceLinksForReview(
    proposalId: string,
    maxEvidenceLinks: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: { readonly TargetGraphID?: string | null; readonly ProposerUserID?: string | null },
): Promise<{ readonly Links: CanonReviewBriefEvidenceLink[]; readonly Truncated: boolean; readonly TotalCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'SourceEntityID'
            | 'SourceRecordID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'TrustTierAtSnapshot'
            | 'Role'
        >
    >(
        {
            EntityName: PROPOSAL_SOURCE_ENTITY,
            Fields: [
                'SourceEntityID',
                'SourceRecordID',
                'SourceGraphConceptID',
                'SourceGraphEdgeID',
                'SourceNoteID',
                'SourceAgentRunID',
                'SourceConversationDetailID',
                'TrustTierAtSnapshot',
                'Role',
            ],
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposalId)}'`,
            OrderBy: 'ID ASC',
            MaxRows: maxEvidenceLinks + 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading proposal evidence links for '${proposalId}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const rawRows = res.Results ?? [];
    const truncated = rawRows.length > maxEvidenceLinks || (typeof res.TotalRowCount === 'number' && res.TotalRowCount > maxEvidenceLinks);
    const totalCount = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rawRows.length ? res.TotalRowCount : rawRows.length;
    const rows = rawRows.slice(0, maxEvidenceLinks);
    const entitiesById = IndexByUUID(provider.Entities ?? []);
    const targetGraphId = options?.TargetGraphID?.trim() ?? '';
    const excerpts = targetGraphId
        ? await hydrateEvidenceExcerpts(rows, entitiesById, targetGraphId, options?.ProposerUserID, contextUser, provider)
        : {
              ChunkExcerpts: new UUIDMap<string>(),
              ItemExcerpts: new UUIDMap<string>(),
              ConceptExcerpts: new UUIDMap<string>(),
              EdgeExcerpts: new UUIDMap<string>(),
              NoteExcerpts: new UUIDMap<string>(),
          };

    const links = rows.map((s): CanonReviewBriefEvidenceLink => {
        if (s.SourceEntityID && s.SourceRecordID) {
            const entName = entitiesById.Get(s.SourceEntityID)?.Name ?? s.SourceEntityID;
            const excerpt =
                entName === CONTENT_ITEM_CHUNKS_ENTITY
                    ? (excerpts.ChunkExcerpts.Get(s.SourceRecordID) ?? null)
                    : entName === CONTENT_ITEMS_ENTITY
                      ? (excerpts.ItemExcerpts.Get(s.SourceRecordID) ?? null)
                      : null;
            return { SourceEntityName: entName, SourceRecordID: s.SourceRecordID, Label: `${entName} (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpt };
        }
        if (s.SourceGraphConceptID) {
            return { SourceEntityName: GRAPH_CONCEPTS_ENTITY, SourceRecordID: s.SourceGraphConceptID, Label: `Graph Concept (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.ConceptExcerpts.Get(s.SourceGraphConceptID) ?? null };
        }
        if (s.SourceGraphEdgeID) {
            return { SourceEntityName: GRAPH_EDGES_ENTITY, SourceRecordID: s.SourceGraphEdgeID, Label: `Graph Edge (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.EdgeExcerpts.Get(s.SourceGraphEdgeID) ?? null };
        }
        if (s.SourceNoteID) {
            return { SourceEntityName: AGENT_NOTES_ENTITY, SourceRecordID: s.SourceNoteID, Label: `Agent Note (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.NoteExcerpts.Get(s.SourceNoteID) ?? null };
        }
        if (s.SourceAgentRunID) {
            return { SourceEntityName: 'MJ: AI Agent Runs', SourceRecordID: s.SourceAgentRunID, Label: `Agent Run (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        return { SourceEntityName: 'MJ: Conversation Details', SourceRecordID: s.SourceConversationDetailID ?? '', Label: `Conversation Detail (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
    });

    return { Links: links, Truncated: truncated, TotalCount: totalCount };
}

/** Loads bounded downstream dependents (or referenced payload concepts for new concepts); throws on read error (Findings 732, 733 & 747). */
export async function LoadProposalDependentsForReview(
    proposal: MJAIAgentLearningCycleProposalEntity,
    maxDependents: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Dependents: CanonReviewBriefDependent[]; readonly Truncated: boolean; readonly TotalCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const targetConceptId = proposal.AppliedGraphConceptID?.trim();
    if (targetConceptId) {
        const escaped = EscapeSQLString(targetConceptId);
        const res = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'EdgeType' | 'SourceRecordID' | 'TargetRecordID'>>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                Fields: ['ID', 'EdgeType', 'SourceRecordID', 'TargetRecordID'],
                ExtraFilter: `([SourceRecordID] = '${escaped}' OR [TargetRecordID] = '${escaped}') AND [Status] IN ('Approved', 'Provisional')`,
                OrderBy: 'ID ASC',
                MaxRows: maxDependents + 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading downstream dependents for concept '${targetConceptId}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        const rawRows = res.Results ?? [];
        const truncated = rawRows.length > maxDependents || (typeof res.TotalRowCount === 'number' && res.TotalRowCount > maxDependents);
        const totalCount = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rawRows.length ? res.TotalRowCount : rawRows.length;
        const dependents = rawRows.slice(0, maxDependents).map((e) => ({
            Kind: 'GraphEdge',
            ID: e.ID,
            Name: e.EdgeType ?? 'Edge',
            Relationship: e.EdgeType ?? 'Related',
        }));
        return { Dependents: dependents, Truncated: truncated, TotalCount: totalCount };
    }

    const parsedPayload = proposal.ProposedPayload ? SafeJSONParse<Record<string, unknown>>(proposal.ProposedPayload) : null;
    const relatedConceptIds = new UUIDSet();
    if (parsedPayload && typeof parsedPayload === 'object') {
        for (const key of ['parentId', 'sourceRecordId', 'targetRecordId', 'conceptId'] as const) {
            const val = parsedPayload[key];
            if (typeof val === 'string' && val.trim().length > 0) {
                relatedConceptIds.Add(val.trim());
            }
        }
    }
    if (relatedConceptIds.Size === 0) {
        return { Dependents: [], Truncated: false, TotalCount: 0 };
    }
    // Finding 758: compute total & truncation BEFORE slicing the ID list, and enforce deterministic OrderBy.
    const allIds = Array.from(relatedConceptIds).sort();
    const truncatedByIdCap = allIds.length > maxDependents;
    const idList = allIds.slice(0, maxDependents + 1);
    const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            Fields: ['ID', 'Name', 'ConceptType'],
            ExtraFilter: `[ID] IN (${idList.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            OrderBy: 'ID ASC',
            MaxRows: maxDependents + 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading referenced concepts for proposal '${proposal.ID}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const rawRows = res.Results ?? [];
    const truncated = truncatedByIdCap || rawRows.length > maxDependents;
    const totalCount = Math.max(allIds.length, rawRows.length);
    const dependents = rawRows.slice(0, maxDependents).map((c) => ({
        Kind: 'GraphConcept',
        ID: c.ID,
        Name: c.Name ?? c.ID,
        Relationship: c.ConceptType ?? 'ReferencedConcept',
    }));
    return { Dependents: dependents, Truncated: truncated, TotalCount: totalCount };
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider | undefined): TransactableProvider {
    return provider &&
        'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/** Loads IDs of `MJ: AI Agent Requests` rows settled by a human (`ResponseByUserID IS NOT NULL`, Finding 753). */
export async function LoadHumanSettledRequestIds(
    requestIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet | null> {
    if (requestIds.length === 0 || !provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const humanIds = new UUIDSet();
    const res = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
        {
            EntityName: AGENT_REQUESTS_ENTITY,
            Fields: ['ID', 'ResponseByUserID'],
            ExtraFilter: `[ID] IN (${requestIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [ResponseByUserID] IS NOT NULL`,
            MaxRows: requestIds.length,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        LogWarning(
            `CanonProposalAIReviewer: failed loading human settlement request flags: ${res.ErrorMessage ?? 'unknown error'}`,
        );
        return null;
    }
    for (const r of res.Results ?? []) {
        if (r.ID && r.ResponseByUserID) {
            humanIds.Add(r.ID);
        }
    }
    return humanIds;
}

/**
 * Decision A50 + Finding 754: atomically locks the proposal row inside `RunInEntityTransaction`,
 * verifies `Status === 'Awaiting Approval'` and `AIReviewedAt == null`, writes the secret blind
 * answer to `MJ: AI Agent Proposal Blind Reviews` (when blind-sampled) and stamps the ledger row
 * inside the SAME database transaction. Restores in-memory fields on failure (Finding 755).
 */
export async function PersistCanonAIReviewStampAtomically(params: {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly Brief: CanonReviewBrief;
    readonly EffectiveReviewerModelID: string;
    readonly Decision: CanonAIReviewerDecisionValue;
    readonly Rationale: string;
    readonly CalibratedConfidence: number;
    readonly ReviewedAt: Date;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider | undefined;
}): Promise<void> {
    const { Proposal: proposal, Brief: brief, ContextUser: contextUser } = params;
    const resolvedProvider = params.Provider ?? contextUser?.OwningProvider;
    const isBlind = brief.IsRecommendationHidden === true;

    const ledgerBriefJson = isBlind
        ? JSON.stringify({ ...brief, Recommendation: null, DisplayedRecommendation: null })
        : JSON.stringify(brief);

    const executeInLock = async (): Promise<void> => {
        if (resolvedProvider && typeof (resolvedProvider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            const stored = await LockAndReadProposalRowInTx(proposal.ID, contextUser, resolvedProvider, 'AI review');
            if (stored.Status !== 'Awaiting Approval') {
                throw new Error(
                    `CanonProposalAIReviewer: proposal '${proposal.ID}' changed status to '${stored.Status}' concurrently and cannot be stamped (Finding 754).`,
                );
            }
            if (stored.AIReviewedAt != null) {
                throw new Error(
                    `CanonProposalAIReviewer: proposal '${proposal.ID}' was already AI-reviewed concurrently at ${String(stored.AIReviewedAt)}; refusing duplicate stamp (Finding 728).`,
                );
            }
        }

        const prevSnapshot = {
            AIReviewerModelID: proposal.AIReviewerModelID,
            AIReviewerDecision: proposal.AIReviewerDecision,
            AIReviewerRationale: proposal.AIReviewerRationale,
            AIReviewerConfidence: proposal.AIReviewerConfidence,
            AIReviewedAt: proposal.AIReviewedAt,
            ReviewBrief: proposal.ReviewBrief,
            AIReviewState: proposal.AIReviewState,
            AIReviewLastError: proposal.AIReviewLastError,
        };

        try {
            if (isBlind && resolvedProvider?.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY)) {
                const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(resolvedProvider)) ?? contextUser;
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_BLIND_REVIEW_ENTITY],
                        userId: systemUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    async () => {
                        const blindRec = await resolvedProvider.GetEntityObject<MJAIAgentProposalBlindReviewEntity>(
                            PROPOSAL_BLIND_REVIEW_ENTITY,
                            systemUser,
                        );
                        blindRec.NewRecord();
                        blindRec.ProposalID = proposal.ID;
                        blindRec.AIReviewerDecision = params.Decision;
                        blindRec.AIReviewerRationale = params.Rationale;
                        blindRec.AIReviewerConfidence = params.CalibratedConfidence;
                        blindRec.RecommendationJSON = JSON.stringify(brief.Recommendation ?? null);
                        if (!(await blindRec.Save())) {
                            throw new Error(
                                `ReviewCanonProposalWithAI: failed saving server-only blind review record for proposal '${proposal.ID}': ${blindRec.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    },
                );
            }

            proposal.AIReviewerModelID = params.EffectiveReviewerModelID;
            proposal.AIReviewerDecision = isBlind ? null : params.Decision;
            proposal.AIReviewerRationale = isBlind ? null : params.Rationale;
            proposal.AIReviewerConfidence = isBlind ? null : params.CalibratedConfidence;
            proposal.AIReviewedAt = params.ReviewedAt;
            proposal.ReviewBrief = ledgerBriefJson;
            proposal.AIReviewState = 'Completed';
            proposal.AIReviewLastError = null;

            const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: proposal.ContextCurrentUser?.ID ?? contextUser.ID,
                    targetRecordId: proposal.ID,
                },
                () => proposal.Save(),
            );
            if (!saved) {
                throw new Error(
                    `ReviewCanonProposalWithAI: failed saving proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        } catch (err: unknown) {
            proposal.AIReviewerModelID = prevSnapshot.AIReviewerModelID;
            proposal.AIReviewerDecision = prevSnapshot.AIReviewerDecision;
            proposal.AIReviewerRationale = prevSnapshot.AIReviewerRationale;
            proposal.AIReviewerConfidence = prevSnapshot.AIReviewerConfidence;
            proposal.AIReviewedAt = prevSnapshot.AIReviewedAt;
            proposal.ReviewBrief = prevSnapshot.ReviewBrief;
            proposal.AIReviewState = prevSnapshot.AIReviewState;
            proposal.AIReviewLastError = prevSnapshot.AIReviewLastError;
            throw err;
        }
    };

    const txProvider = toTransactableProvider(resolvedProvider);
    if (resolvedProvider && txProvider) {
        await RunWithInMemoryProposalLock(
            proposal.ID,
            resolvedProvider,
            `Proposal '${proposal.ID}' is already being reviewed or settled concurrently.`,
            () => RunInEntityTransaction(txProvider, executeInLock),
        );
    } else if (resolvedProvider) {
        await RunWithInMemoryProposalLock(
            proposal.ID,
            resolvedProvider,
            `Proposal '${proposal.ID}' is already being reviewed or settled concurrently.`,
            executeInLock,
        );
    } else {
        await executeInLock();
    }
}
