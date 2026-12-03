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
    InsertBlindReviewInTx,
    LockAndReadProposalRowInTx,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RunWithInMemoryProposalLock,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJAIAgentRequestEntity,
    type MJApplicationEntity,
    type MJApplicationSettingEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type CanonAIReviewerDecisionValue,
    type CanonReviewBrief,
    type CanonReviewBriefDependent,
    type CanonReviewBriefEvidenceLink,
} from './CanonReviewBriefBuilder';
import { HydrateCanonProposalEvidenceExcerpts } from './CanonProposalEvidenceHydrator';

const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const APPLICATIONS_ENTITY = 'MJ: Applications';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const SQL_IN_CHUNK_SIZE = 100;

/** Named Knowledge Hub setting keys controlling AI Review batch caps (Findings 731, 733 & 833). */
export const CANON_AI_REVIEW_BATCH_SETTING_KEYS = {
    DefaultBatchSize: 'canon.aiReview.defaultBatchSize',
    MaxBatchSize: 'canon.aiReview.maxBatchSize',
    MaxEvidenceLinks: 'canon.aiReview.maxEvidenceLinks',
    MaxDependents: 'canon.aiReview.maxDependents',
    MaxReviewAttempts: 'canon.aiReview.maxReviewAttempts',
    MaxAutonomyHistoryRows: 'canon.aiReview.maxAutonomyHistoryRows',
    MaxExpiryPagesPerGraph: 'canon.provisional.maxExpiryPagesPerGraph',
} as const;

const DEFAULT_BATCH_SIZE = 20; // Default proposals per run; overridable via canon.aiReview.defaultBatchSize
const DEFAULT_MAX_BATCH_SIZE = 100; // Default batch ceiling; overridable via canon.aiReview.maxBatchSize
const DEFAULT_MAX_EVIDENCE_LINKS = 50; // Default evidence cap; overridable via canon.aiReview.maxEvidenceLinks
const DEFAULT_MAX_DEPENDENTS = 25; // Default dependents cap; overridable via canon.aiReview.maxDependents
const DEFAULT_MAX_REVIEW_ATTEMPTS = 3; // Default retry ceiling before marking ReviewState=Failed
const DEFAULT_MAX_AUTONOMY_HISTORY_ROWS = 500; // Default settled proposal history cap
const DEFAULT_MAX_EXPIRY_PAGES_PER_GRAPH = 100; // Default D28 provisional expiry page cap (Findings 833 & 945, matches metadata seed)

/** Resolved operational caps applied to a batch invocation (Findings 733 & 833). */
export interface CanonProposalReviewBatchCaps {
    readonly DefaultBatchSize: number;
    readonly MaxBatchSize: number;
    readonly EffectiveBatchSize: number;
    readonly MaxEvidenceLinks: number;
    readonly MaxDependents: number;
    readonly MaxReviewAttempts: number;
    readonly MaxAutonomyHistoryRows: number;
    readonly MaxExpiryPagesPerGraph: number;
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
    let maxExpiryPages = DEFAULT_MAX_EXPIRY_PAGES_PER_GRAPH;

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
                            case CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxExpiryPagesPerGraph:
                                maxExpiryPages = readInt(row.Value, 1, 10000, DEFAULT_MAX_EXPIRY_PAGES_PER_GRAPH, row.Name);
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
        MaxExpiryPagesPerGraph: maxExpiryPages,
    };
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
): Promise<{
    readonly Links: CanonReviewBriefEvidenceLink[];
    readonly Truncated: boolean;
    readonly TotalCount: number;
    readonly ExcerptsWithheld: boolean;
    readonly ExcerptsWithheldReason: string | null;
}> {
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
        ? await HydrateCanonProposalEvidenceExcerpts(rows, entitiesById, targetGraphId, options?.ProposerUserID, contextUser, provider)
        : {
              ChunkExcerpts: new UUIDMap<string>(),
              ItemExcerpts: new UUIDMap<string>(),
              ConceptExcerpts: new UUIDMap<string>(),
              EdgeExcerpts: new UUIDMap<string>(),
              NoteExcerpts: new UUIDMap<string>(),
              ExcerptsWithheld: rows.length > 0,
              ExcerptsWithheldReason: rows.length > 0 ? 'Target graph ID was not supplied; excerpts withheld.' : null,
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

    return {
        Links: links,
        Truncated: truncated,
        TotalCount: totalCount,
        ExcerptsWithheld: excerpts.ExcerptsWithheld,
        ExcerptsWithheldReason: excerpts.ExcerptsWithheldReason,
    };
}

/** Loads bounded downstream dependents scoped strictly to the proposal's graph; throws on read error (Findings 732, 733, 747 & 780). */
export async function LoadProposalDependentsForReview(
    proposal: MJAIAgentLearningCycleProposalEntity,
    maxDependents: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    targetGraphId?: string | null,
): Promise<{ readonly Dependents: CanonReviewBriefDependent[]; readonly Truncated: boolean; readonly TotalCount: number }> {
    const effectiveGraphId = (targetGraphId ?? proposal.PrimaryScopeRecordID ?? '').trim();
    if (!effectiveGraphId) {
        return { Dependents: [], Truncated: false, TotalCount: 0 };
    }
    const escapedGraphId = EscapeSQLString(effectiveGraphId);
    const rv = RunView.FromMetadataProvider(provider);
    const targetConceptId = proposal.AppliedGraphConceptID?.trim();
    if (targetConceptId) {
        const escaped = EscapeSQLString(targetConceptId);
        const res = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'EdgeType' | 'SourceRecordID' | 'TargetRecordID'>>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                Fields: ['ID', 'EdgeType', 'SourceRecordID', 'TargetRecordID'],
                ExtraFilter: `[GraphID] = '${escapedGraphId}' AND ([SourceRecordID] = '${escaped}' OR [TargetRecordID] = '${escaped}') AND [Status] IN ('Approved', 'Provisional')`,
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
    // Findings 758, 780 & 838: filter by [GraphID] BEFORE slicing so other-graph IDs never push out
    // same-graph concepts or inflate TotalCount.
    const allIds = Array.from(relatedConceptIds).sort();
    const matchedRows: Array<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>> = [];
    for (let offset = 0; offset < allIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = allIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'Name', 'ConceptType'],
                ExtraFilter: `[GraphID] = '${escapedGraphId}' AND [ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                OrderBy: 'ID ASC',
                MaxRows: chunk.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading referenced concepts for proposal '${proposal.ID}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        matchedRows.push(...(res.Results ?? []));
    }
    const truncated = matchedRows.length > maxDependents;
    const totalCount = matchedRows.length;
    const dependents = matchedRows.slice(0, maxDependents).map((c) => ({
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

/**
 * Loads IDs of `MJ: AI Agent Requests` rows settled by a real human (`ResponseByUserID IS NOT NULL`
 * and NOT the MJ system user). Fails closed (throws) on read error and chunks large `IN (...)` lists
 * (Findings 753 & 787).
 */
export async function LoadHumanSettledRequestIds(
    requestIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const humanIds = new UUIDSet();
    const uniqueIds = Array.from(new UUIDSet(requestIds.filter((id) => typeof id === 'string' && id.trim().length > 0)));
    if (uniqueIds.length === 0) {
        return humanIds;
    }
    if (!provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        throw new Error(
            `LoadHumanSettledRequestIds: '${AGENT_REQUESTS_ENTITY}' entity metadata is unavailable; cannot verify human settlement (Finding 787).`,
        );
    }
    // Finding 839: fail closed if the system user cannot be resolved — never silently treat system settlements as human.
    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!sysUser?.ID) {
        throw new Error(
            `LoadHumanSettledRequestIds: failed resolving MJ system user; cannot distinguish human vs system settlements (Finding 839).`,
        );
    }
    const systemUserId = sysUser.ID;
    const rv = RunView.FromMetadataProvider(provider);
    for (let offset = 0; offset < uniqueIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const res = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
            {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'ResponseByUserID'],
                ExtraFilter: `[ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [ResponseByUserID] IS NOT NULL`,
                MaxRows: chunk.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `LoadHumanSettledRequestIds: failed loading human settlement request flags: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        for (const r of res.Results ?? []) {
            if (!r.ID || !r.ResponseByUserID?.trim()) continue;
            if (systemUserId && UUIDsEqual(r.ResponseByUserID, systemUserId)) continue;
            humanIds.Add(r.ID);
        }
    }
    return humanIds;
}

/**
 * Decision A50 + Findings 754 & 781: fails closed unless a transactable provider is available (and
 * when blind-sampled, `MJ: AI Agent Proposal Blind Reviews` entity metadata resolves). Atomically
 * locks the proposal row inside `RunInEntityTransaction`, verifies `Status === 'Awaiting Approval'`
 * and `AIReviewedAt == null`, writes the secret blind answer to `MJ: AI Agent Proposal Blind Reviews`
 * (when blind-sampled), and stamps the ledger row inside the SAME database transaction.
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
    if (!resolvedProvider) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' without a metadata provider (Finding 781).`,
        );
    }
    const txProvider = toTransactableProvider(resolvedProvider);
    if (!txProvider) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' without an entity-transaction-capable provider (Finding 781).`,
        );
    }
    const isBlind = brief.IsRecommendationHidden === true;
    if (isBlind && !resolvedProvider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY)) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp blind-sampled proposal '${proposal.ID}' because '${PROPOSAL_BLIND_REVIEW_ENTITY}' entity metadata is unavailable (Decision A50 / Finding 781).`,
        );
    }

    const ledgerBriefJson = isBlind
        ? JSON.stringify({ ...brief, Recommendation: null, DisplayedRecommendation: null })
        : JSON.stringify(brief);

    const executeInLock = async (): Promise<void> => {
        // Finding 807: fail closed when provider lacks ExecuteSQL instead of skipping the row lock.
        if (typeof (resolvedProvider as { ExecuteSQL?: unknown }).ExecuteSQL !== 'function') {
            throw new Error(
                `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' because provider lacks ExecuteSQL row-locking support (Finding 807).`,
            );
        }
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
            if (isBlind) {
                await InsertBlindReviewInTx({
                    ProposalID: proposal.ID,
                    AIReviewerDecision: params.Decision,
                    AIReviewerRationale: params.Rationale,
                    AIReviewerConfidence: params.CalibratedConfidence,
                    RecommendationJSON: JSON.stringify(brief.Recommendation ?? null),
                    ContextUser: contextUser,
                    Provider: resolvedProvider,
                });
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

    await RunWithInMemoryProposalLock(
        proposal.ID,
        resolvedProvider,
        `Proposal '${proposal.ID}' is already being reviewed or settled concurrently.`,
        () => RunInEntityTransaction(txProvider, executeInLock),
    );
}

/** Shared chunked loader mapping `MJ: Graph Concepts` IDs to their `ConceptType` label (Finding 788). */
export async function LoadConceptTypesById(
    conceptIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<string>> {
    const map = new UUIDMap<string>();
    const uniqueIds = Array.from(new UUIDSet(conceptIds.filter((id) => typeof id === 'string' && id.trim().length > 0)));
    if (uniqueIds.length === 0 || !provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY)) {
        return map;
    }
    const rv = RunView.FromMetadataProvider(provider);
    for (let offset = 0; offset < uniqueIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'ConceptType'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'ConceptType'],
                ExtraFilter: `[ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                MaxRows: chunk.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading concept types for decision-class key resolution: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        for (const c of res.Results ?? []) {
            if (c.ID && c.ConceptType) map.Set(c.ID, c.ConceptType);
        }
    }
    return map;
}
