/**
 * @fileoverview Settings-backed cap loaders and evidence/dependent hydration helpers for
 * `CanonProposalReviewBatchRunner` and `CanonProposalAIReviewer` (Findings 731, 732, 733, 747 & 750).
 *
 * @module @memberjunction/ai-agents
 */

import { LogError, LogWarning, Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    PROPOSAL_SOURCE_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentNoteEntity,
    type MJApplicationEntity,
    type MJApplicationSettingEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, SafeJSONParse, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS,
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
    const resolvedProvider = provider ?? contextUser?.OwningProvider ?? Metadata.Provider;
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

async function hydrateEvidenceExcerpts(
    sources: readonly Pick<
        MJAIAgentLearningCycleProposalSourceEntity,
        'SourceEntityID' | 'SourceRecordID' | 'SourceGraphConceptID' | 'SourceGraphEdgeID' | 'SourceNoteID'
    >[],
    entitiesById: UUIDMap<{ ID: string; Name: string }>,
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

    const loadMap = async (
        entityName: string,
        ids: UUIDSet,
        fields: string[],
        extract: (row: Record<string, unknown>) => string | null,
        target: UUIDMap<string>,
    ): Promise<void> => {
        if (ids.Size === 0 || !provider.EntityByName?.(entityName)) return;
        const list = Array.from(ids);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: `[ID] IN (${list.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                MaxRows: list.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            LogWarning(`RunCanonProposalReviewBatch: failed hydrating excerpts from '${entityName}': ${res.ErrorMessage ?? 'unknown error'}`);
            return;
        }
        for (const row of res.Results ?? []) {
            const id = typeof row['ID'] === 'string' ? row['ID'] : null;
            const excerpt = clampExcerpt(extract(row));
            if (id && excerpt) target.Set(id, excerpt);
        }
    };

    await Promise.all([
        loadMap(CONTENT_ITEM_CHUNKS_ENTITY, chunkIds, ['ID', 'Text'], (r) => (typeof (r as Partial<MJContentItemChunkEntity>).Text === 'string' ? (r as Partial<MJContentItemChunkEntity>).Text! : null), ChunkExcerpts),
        loadMap(CONTENT_ITEMS_ENTITY, itemIds, ['ID', 'Name', 'Description', 'Text'], (r) => { const it = r as Partial<MJContentItemEntity>; return it.Text ?? it.Description ?? it.Name ?? null; }, ItemExcerpts),
        loadMap(GRAPH_CONCEPTS_ENTITY, conceptIds, ['ID', 'Name', 'Description'], (r) => { const c = r as Partial<MJGraphConceptEntity>; return [c.Name, c.Description].filter(Boolean).join(': ') || null; }, ConceptExcerpts),
        loadMap(GRAPH_EDGES_ENTITY, edgeIds, ['ID', 'EdgeType', 'Description'], (r) => { const e = r as Partial<MJGraphEdgeEntity>; return [e.EdgeType, e.Description].filter(Boolean).join(': ') || null; }, EdgeExcerpts),
        loadMap(AGENT_NOTES_ENTITY, noteIds, ['ID', 'Note'], (r) => (typeof (r as Partial<MJAIAgentNoteEntity>).Note === 'string' ? (r as Partial<MJAIAgentNoteEntity>).Note! : null), NoteExcerpts),
    ]);

    return { ChunkExcerpts, ItemExcerpts, ConceptExcerpts, EdgeExcerpts, NoteExcerpts };
}

/** Loads bounded evidence links with real excerpt hydration; throws on read error (Findings 732, 733 & 747). */
export async function LoadProposalEvidenceLinksForReview(
    proposalId: string,
    maxEvidenceLinks: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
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
    const excerpts = await hydrateEvidenceExcerpts(rows, entitiesById, contextUser, provider);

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
    const idList = Array.from(relatedConceptIds).slice(0, maxDependents);
    const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            Fields: ['ID', 'Name', 'ConceptType'],
            ExtraFilter: `[ID] IN (${idList.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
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
    const truncated = rawRows.length > maxDependents;
    const dependents = rawRows.slice(0, maxDependents).map((c) => ({
        Kind: 'GraphConcept',
        ID: c.ID,
        Name: c.Name ?? c.ID,
        Relationship: c.ConceptType ?? 'ReferencedConcept',
    }));
    return { Dependents: dependents, Truncated: truncated, TotalCount: rawRows.length };
}
