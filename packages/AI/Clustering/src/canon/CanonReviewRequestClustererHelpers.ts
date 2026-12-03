/**
 * @fileoverview Focused helper utilities for {@link CanonReviewRequestClusterer} (Wave 5 Slice 5.4).
 *
 * Keeps content-aware vectorization, Knowledge Hub application setting lookups, D41 Fleet View
 * aggregation (using canonical `FormatDecisionClassKey`, `EvaluateHumanAIAgreement`, and
 * `ComputeDecisionClassAutonomySuggestionsFromSettings`), and D43 document/source endpoint
 * expansion modular and well below per-function/per-file size caps (Findings 598–601, 617–618).
 *
 * @module @memberjunction/clustering-engine
 */

import {
    CompositeKey,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    ComputeDecisionClassAutonomySuggestionsFromSettings,
    EvaluateHumanAIAgreement,
    FormatDecisionClassKey,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    type DecisionClassAgreementRecord,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    NormalizeUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type { ClusterInputVector } from '../types';
import type {
    BatchReviewRequestSettlementItem,
    CanonFleetDecisionClassRow,
    CanonFleetOverruleReasonCount,
    CanonReviewQueueItem,
} from './CanonReviewRequestClusterer';

const APPLICATIONS_ENTITY = 'MJ: Applications';
const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';
const CONTENT_ITEMS_ENTITY_NAME = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY_NAME = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY_NAME = 'MJ: Content Sources';
const DEFAULT_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/** Host setting keys in `Knowledge Hub` (`MJ: Application Settings`) for Slice 5.4 clustering & fleet caps. */
export const CANON_REVIEW_CLUSTER_SETTING_KEYS = {
    ClusterEpsilon: 'canon.reviewQueue.clusterEpsilon',
    ClusterMinPoints: 'canon.reviewQueue.clusterMinPoints',
    FleetHistoryCapPerGraph: 'canon.fleet.maxProposalHistoryRowsPerGraph',
} as const;

export const DEFAULT_CANON_CLUSTER_EPSILON = 0.16; // Default DBSCAN epsilon (SimpleVectorService cosine score threshold 1 - 0.16 = 0.84 => raw cosine >= 0.68; overridable via canon.reviewQueue.clusterEpsilon)
export const DEFAULT_CANON_CLUSTER_MIN_POINTS = 2; // Default minimum requests to form a D67 batch suggestion (overridable via canon.reviewQueue.clusterMinPoints)
export const DEFAULT_FLEET_HISTORY_CAP_PER_GRAPH = 500; // Default per-graph settled history scan cap (overridable via canon.fleet.maxProposalHistoryRowsPerGraph)
const MIN_FLEET_HISTORY_CAP = 10; // Lower bound so small overrides still inspect recent decisions
const MAX_FLEET_HISTORY_CAP = 5000; // Upper bound to keep per-graph Fleet View scan bounded
const SQL_IN_CHUNK_SIZE = 100; // Bounds SQL IN clause width across SQL Server and PostgreSQL

const CONTENT_FEATURE_OFFSET = 16; // First 16 slots hold structured metadata; remaining 128 hold content tokens
const CONTENT_FEATURE_WIDTH = 128; // Hashed TF-weighted content token & bigram subspace (Finding 598)
const TOTAL_FEATURE_DIMENSIONS = CONTENT_FEATURE_OFFSET + CONTENT_FEATURE_WIDTH;

const STOP_WORDS = new Set<string>([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'of',
    'on', 'or', 'that', 'the', 'this', 'to', 'with', 'into', 'per', 'via', 'all', 'not',
]);

/** Settled proposal statistical row loaded by `BuildCanonFleetView` (ZERO proposal text fields). */
export type FleetSettledProposalStatRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'PrimaryScopeRecordID'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'ApprovalRequestID'
    | 'PromotionRoute'
    | 'Status'
    | 'AIReviewerDecision'
    | 'HumanOverruleReason'
    | 'ReviewBrief'
>;

/** Configured decision-class row loaded by `BuildCanonFleetView`. */
export type FleetDecisionClassConfigRow = Pick<
    MJGraphDecisionClassEntity,
    'ID' | 'GraphID' | 'DecisionClass' | 'Mode' | 'LastChangedByUserID' | 'LastChangedByUser' | 'LastChangedAt'
>;

/** Document endpoint key used for D43 sole-source checks (supports Content Sources -> Items -> Chunks). */
export interface DocumentEndpointTarget {
    readonly EntityName: string;
    readonly EntityID: string | null;
    readonly RecordID: string;
}

/** Resolved Knowledge Hub clustering settings (`canon.reviewQueue.*`). */
export interface CanonReviewClusterSettings {
    readonly Epsilon: number;
    readonly MinPoints: number;
}

function impactSortRank(impactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel']): number {
    switch (impactLevel) {
        case 'Critical': return 0;
        case 'High': return 1;
        case 'Medium': return 2;
        case 'Low': return 3;
        default: return 4;
    }
}

function fnv1aHash(token: string): number {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash;
}

function accumulateHashedFeature(
    vec: number[],
    token: string,
    weight: number,
    offset: number,
    width: number,
): void {
    const hash = fnv1aHash(token);
    const slotA = offset + (Math.abs(hash) % width);
    const slotB = offset + (Math.abs(hash >>> 8) % width);
    const signA = (hash & 1) === 0 ? 1 : -1;
    const signB = (hash & 2) === 0 ? 1 : -1;
    vec[slotA] += weight * signA;
    if (slotB !== slotA) {
        vec[slotB] += weight * 0.5 * signB;
    }
}

function tokenizeContentText(text: string): string[] {
    const cleaned = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!cleaned) return [];
    const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
    const features: string[] = [...tokens];
    for (let i = 0; i + 1 < tokens.length; i++) {
        features.push(`${tokens[i]}_${tokens[i + 1]}`);
    }
    return features;
}

/**
 * Builds content-aware normalized vectors for {@link ClusteringEngine.RunPipeline} (Finding 598).
 * Uses caller/server-supplied embeddings when all items carry uniform finite vectors; otherwise
 * constructs a 64-dim vector combining structured proposal metadata (`ProposalType`, `ConceptTypeName`,
 * `GraphID`, `ImpactLevel`, `ConfidenceScore`, `AIReviewerDecision`) with TF-weighted hashed content
 * tokens/bigrams from `Title`, `Claim`, and `Rationale` so distinct topics do not collapse together.
 */
export function BuildReviewRequestInputVectors<T extends CanonReviewQueueItem>(items: readonly T[]): ClusterInputVector[] {
    const firstDim = items[0]?.Vector?.length ?? 0;
    const allHaveMatchingVectors =
        firstDim > 0 &&
        items.every(
            (item) =>
                Array.isArray(item.Vector) &&
                item.Vector.length === firstDim &&
                item.Vector.every((n) => typeof n === 'number' && Number.isFinite(n)),
        );

    return items.map((item) => ({
        Key: item.RequestID,
        Label: item.Title,
        Vector: allHaveMatchingVectors
            ? [...(item.Vector as readonly number[])]
            : buildContentAndMetadataVector(item),
        Metadata: {
            ProposalID: item.ProposalID,
            ProposalType: item.ProposalType,
            ConceptTypeName: item.ConceptTypeName ?? '',
            ImpactLevel: item.ImpactLevel ?? 'Unknown',
            GraphID: item.GraphID ?? '',
        },
    }));
}

function buildContentAndMetadataVector(item: CanonReviewQueueItem): number[] {
    const vec = new Array<number>(TOTAL_FEATURE_DIMENSIONS).fill(0);
    accumulateHashedFeature(vec, `ptype:${item.ProposalType}`, 1.0, 0, 5);
    accumulateHashedFeature(
        vec,
        `ctype:${(item.ConceptTypeName ?? item.DecisionClass ?? 'general').trim().toLowerCase()}`,
        1.2,
        5,
        4,
    );
    accumulateHashedFeature(vec, `impact:${item.ImpactLevel ?? 'none'}`, 1.4, 9, 4);
    accumulateHashedFeature(vec, `graph:${item.GraphID ? NormalizeUUID(item.GraphID) : 'none'}`, 0.5, 13, 2);
    vec[15] = item.AIReviewerDecision === 'Approve' ? 0.2 : item.AIReviewerDecision === 'Reject' ? -0.2 : 0;

    // Content subspace (128 dims): weighted TF over Title, Claim, and Rationale dominates
    // topic similarity so unrelated topics within the same ProposalType/ConceptType separate cleanly (Finding 598).
    const contentText = [item.Title, item.Claim ?? '', item.Rationale ?? ''].filter(Boolean).join(' ');
    const contentFeatures = tokenizeContentText(contentText);
    if (contentFeatures.length > 0) {
        const tfCounts = new Map<string, number>();
        for (const feat of contentFeatures) {
            tfCounts.set(feat, (tfCounts.get(feat) ?? 0) + 1);
        }
        const scale = 4.2 / Math.sqrt(contentFeatures.length);
        for (const [feat, count] of tfCounts.entries()) {
            accumulateHashedFeature(
                vec,
                `txt:${feat}`,
                (1 + Math.log(count)) * scale,
                CONTENT_FEATURE_OFFSET,
                CONTENT_FEATURE_WIDTH,
            );
        }
    }

    let normSq = 0;
    for (const v of vec) normSq += v * v;
    const norm = Math.sqrt(normSq);
    if (norm <= 0) {
        vec[0] = 1;
        return vec;
    }
    return vec.map((v) => v / norm);
}

/** Reads `Knowledge Hub` `MJ: Application Settings` entries for the given setting keys. */
async function readKnowledgeHubSettingsMap(
    settingNames: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (
        settingNames.length === 0 ||
        !provider.EntityByName?.(APPLICATIONS_ENTITY) ||
        !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)
    ) {
        return out;
    }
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
        if (!appId) return out;
        const nameIn = settingNames.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
        const settingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[ApplicationID] = '${EscapeSQLString(appId)}' AND [Name] IN (${nameIn})`,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!settingRes.Success) {
            LogError(`CanonReviewRequestClusterer: failed reading Knowledge Hub settings: ${settingRes.ErrorMessage}`);
            return out;
        }
        for (const row of settingRes.Results ?? []) {
            if (row.Name && row.Value != null) {
                out.set(row.Name, String(row.Value));
            }
        }
    } catch (err: unknown) {
        LogError(
            `CanonReviewRequestClusterer: unexpected error reading Knowledge Hub settings: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return out;
}

/** Reads `canon.reviewQueue.clusterEpsilon` & `canon.reviewQueue.clusterMinPoints` from Knowledge Hub settings (Finding 598). */
export async function ReadCanonReviewClusterSettings(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonReviewClusterSettings> {
    const map = await readKnowledgeHubSettingsMap(
        [CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon, CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints],
        contextUser,
        provider,
    );
    const rawEps = Number(map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon));
    const rawMin = Number(map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints));
    return {
        Epsilon: Number.isFinite(rawEps) && rawEps > 0 && rawEps <= 2 ? rawEps : DEFAULT_CANON_CLUSTER_EPSILON,
        MinPoints: Number.isFinite(rawMin) && rawMin >= 2 ? Math.floor(rawMin) : DEFAULT_CANON_CLUSTER_MIN_POINTS,
    };
}

/** Reads `canon.fleet.maxProposalHistoryRowsPerGraph` scoped to Knowledge Hub (clamped `[10, 5000]`). */
export async function ReadCanonFleetHistoryCapPerGraph(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    const map = await readKnowledgeHubSettingsMap(
        [CANON_REVIEW_CLUSTER_SETTING_KEYS.FleetHistoryCapPerGraph],
        contextUser,
        provider,
    );
    const raw = Number(map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.FleetHistoryCapPerGraph));
    if (Number.isFinite(raw) && raw >= MIN_FLEET_HISTORY_CAP && raw <= MAX_FLEET_HISTORY_CAP) {
        return Math.floor(raw);
    }
    return DEFAULT_FLEET_HISTORY_CAP_PER_GRAPH;
}

/**
 * Runs chunked `IN (...)` queries so large ID sets stay safely within SQL parameter/clause limits.
 * Pass `caseInsensitive = true` when filtering `VARCHAR`/`NVARCHAR` polymorphic record-ID columns
 * (such as `TargetRecordID` or `SourceRecordID`) so PostgreSQL matches uppercase and lowercase UUID strings alike.
 */
export async function RunChunkedInView<T>(
    rv: RunView,
    entityName: string,
    fields: string[],
    idColumn: string,
    ids: readonly string[],
    extraPredicate: string,
    contextUser: UserInfo,
    caseInsensitive = false,
): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += SQL_IN_CHUNK_SIZE) {
        const chunk = ids.slice(i, i + SQL_IN_CHUNK_SIZE);
        const inClause = chunk
            .map((id) => `'${EscapeSQLString(caseInsensitive ? id.toLowerCase() : id)}'`)
            .join(', ');
        const colExpr = caseInsensitive ? `LOWER([${idColumn}])` : `[${idColumn}]`;
        const filter = extraPredicate
            ? `${colExpr} IN (${inClause}) AND (${extraPredicate})`
            : `${colExpr} IN (${inClause})`;
        const res = await rv.RunView<T>(
            {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: filter,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading ${entityName}: ${res.ErrorMessage}`);
        }
        out.push(...(res.Results ?? []));
    }
    return out;
}

/** Resolves `ConceptType` names for proposals via `AppliedGraphConceptID` and optional `ProposedPayload` fallback. */
export async function ResolveConceptTypeMap(
    rv: RunView,
    conceptIds: readonly string[],
    contextUser: UserInfo,
): Promise<UUIDMap<string>> {
    const map = new UUIDMap<string>();
    const uniqueIds = [...new UUIDSet(conceptIds)];
    if (uniqueIds.length === 0) return map;
    const rows = await RunChunkedInView<Pick<MJGraphConceptEntity, 'ID' | 'ConceptType'>>(
        rv,
        GRAPH_CONCEPTS_ENTITY_NAME,
        ['ID', 'ConceptType'],
        'ID',
        uniqueIds,
        '',
        contextUser,
    );
    for (const row of rows) {
        if (row.ID && row.ConceptType?.trim()) {
            map.Set(row.ID, row.ConceptType.trim());
        }
    }
    return map;
}

/** Extracts an optional `conceptType` / `conceptTypeName` hint from a proposal's `ProposedPayload` JSON. */
export function ExtractConceptTypeFromPayload(proposedPayload: string | null | undefined): string | null {
    if (!proposedPayload || proposedPayload.trim().length === 0) return null;
    const parsed = SafeJSONParse<Record<string, unknown>>(proposedPayload);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    for (const key of ['conceptType', 'ConceptType', 'conceptTypeName', 'ConceptTypeName']) {
        const val = parsed[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return null;
}

/**
 * Loads `MJ: AI Agent Requests` for settled proposals to identify strictly human-settled request IDs
 * (`ResponseByUserID IS NOT NULL` and not the MJ system user) so auto-promoted proposals are never
 * miscounted as human decisions (Finding 600).
 */
export async function LoadHumanSettledRequestIds(
    rv: RunView,
    requestIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const settled = new UUIDSet();
    const uniqueIds = [...new UUIDSet(requestIds)];
    if (uniqueIds.length === 0) return settled;
    // Finding 839: fail closed if the MJ system user cannot be resolved so system settlements are never counted as human.
    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!sysUser?.ID) {
        throw new Error('Failed resolving system user identity; cannot distinguish human vs system settlements in Fleet View.');
    }
    const systemUserId = sysUser.ID;
    const rows = await RunChunkedInView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
        rv,
        AGENT_REQUESTS_ENTITY,
        ['ID', 'ResponseByUserID'],
        'ID',
        uniqueIds,
        `[ResponseByUserID] IS NOT NULL`,
        contextUser,
    );
    for (const row of rows) {
        const responder = row.ResponseByUserID?.trim() ?? '';
        if (responder.length === 0) continue;
        if (systemUserId && UUIDsEqual(responder, systemUserId)) continue;
        settled.Add(row.ID);
    }
    return settled;
}

/**
 * Normalizes a free-text `HumanOverruleReason` into a fixed counts-only category label so the
 * D41 Fleet View never surfaces raw proposal or steward text.
 */
export function CategorizeOverruleReason(rawReason: string | null | undefined): string {
    const text = rawReason?.trim().toLowerCase() ?? '';
    if (text.length === 0) return 'Unspecified';
    if (text.includes('withdraw')) return 'Withdrawn';
    if (text.includes('policy') || text.includes('authority') || text.includes('conflict') || text.includes('bylaw')) return 'Authority / Policy Conflict';
    if (text.includes('evidence') || text.includes('source') || text.includes('citation') || text.includes('unverified')) return 'Insufficient Evidence';
    if (text.includes('scope') || text.includes('narrow') || text.includes('broad') || text.includes('specific')) return 'Scope / Specificity';
    if (text.includes('duplicate') || text.includes('redundant') || text.includes('already exists')) return 'Duplicate / Redundant';
    if (text.includes('incorrect') || text.includes('inaccurate') || text.includes('wrong') || text.includes('hallucinat')) return 'Factual / Accuracy';
    if (text.includes('stale') || text.includes('supersed') || text.includes('outdated') || text.includes('expired')) return 'Timing / Superseded';
    return 'Other';
}

interface FleetClassStatsBucket {
    DisplayName: string;
    DecisionCount: number;
    BlindDecisionCount: number;
    BlindAgreedCount: number;
    BlindOverruledCount: number;
    OverallAgreedCount: number;
    OverallOverruledCount: number;
    OverruleCategories: Map<string, number>;
}

/**
 * Builds canonical D41 Fleet View rows for one readable graph (Finding 600):
 * - Keys decision classes via `FormatDecisionClassKey(ProposalType, ConceptTypeName)` with case-insensitive matching.
 * - Counts ONLY human-settled rows via `EvaluateHumanAIAgreement`.
 * - Delegates read-only autonomy suggestions to `ComputeDecisionClassAutonomySuggestionsFromSettings`
 *   so D32 hard floors and host settings apply identically everywhere.
 */
export async function BuildFleetRowsForGraph(
    graph: Pick<MJGraphEntity, 'ID' | 'Name'>,
    configuredClasses: readonly FleetDecisionClassConfigRow[],
    settledProposals: readonly FleetSettledProposalStatRow[],
    humanSettledRequestIds: UUIDSet,
    conceptTypeById: UUIDMap<string>,
    viewerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonFleetDecisionClassRow[]> {
    const configByKey = new Map<string, FleetDecisionClassConfigRow>();
    const statsByKey = new Map<string, FleetClassStatsBucket>();

    for (const dc of configuredClasses) {
        const key = dc.DecisionClass.trim().toLowerCase();
        configByKey.set(key, dc);
        statsByKey.set(key, {
            DisplayName: dc.DecisionClass.trim(),
            DecisionCount: 0,
            BlindDecisionCount: 0,
            BlindAgreedCount: 0,
            BlindOverruledCount: 0,
            OverallAgreedCount: 0,
            OverallOverruledCount: 0,
            OverruleCategories: new Map(),
        });
    }

    for (const proposal of settledProposals) {
        const evalResult = EvaluateHumanAIAgreement(proposal, {
            HumanSettledRequestIds: humanSettledRequestIds,
        });
        if (!evalResult.IsHumanSettled) continue;

        const conceptType = proposal.AppliedGraphConceptID
            ? conceptTypeById.Get(proposal.AppliedGraphConceptID) ?? null
            : null;
        const displayName = FormatDecisionClassKey(proposal.ProposalType, conceptType);
        const key = displayName.toLowerCase();
        let bucket = statsByKey.get(key);
        if (!bucket) {
            bucket = {
                DisplayName: displayName,
                DecisionCount: 0,
                BlindDecisionCount: 0,
                BlindAgreedCount: 0,
                BlindOverruledCount: 0,
                OverallAgreedCount: 0,
                OverallOverruledCount: 0,
                OverruleCategories: new Map(),
            };
            statsByKey.set(key, bucket);
        }
        bucket.DecisionCount++;
        if (evalResult.AgreedWithAI === true) {
            bucket.OverallAgreedCount++;
            if (evalResult.IsBlindSample) {
                bucket.BlindDecisionCount++;
                bucket.BlindAgreedCount++;
            }
        } else if (evalResult.AgreedWithAI === false) {
            bucket.OverallOverruledCount++;
            if (evalResult.IsBlindSample) {
                bucket.BlindDecisionCount++;
                bucket.BlindOverruledCount++;
            }
            const cat = CategorizeOverruleReason(proposal.HumanOverruleReason);
            bucket.OverruleCategories.set(cat, (bucket.OverruleCategories.get(cat) ?? 0) + 1);
        }
    }

    const sortedKeys = [...statsByKey.keys()].sort((a, b) =>
        statsByKey.get(a)!.DisplayName.localeCompare(statsByKey.get(b)!.DisplayName),
    );
    const advisorInputs: DecisionClassAgreementRecord[] = sortedKeys.map((key) => {
        const cfg = configByKey.get(key);
        const st = statsByKey.get(key)!;
        return {
            GraphID: graph.ID,
            DecisionClass: st.DisplayName,
            CurrentMode: cfg?.Mode ?? DEFAULT_DECISION_CLASS_MODE,
            DecisionCount: st.BlindDecisionCount,
            AgreementCount: st.BlindAgreedCount,
        };
    });
    const suggestions = await ComputeDecisionClassAutonomySuggestionsFromSettings(
        advisorInputs,
        viewerUser,
        provider,
    );

    return sortedKeys.map((key, idx) => {
        const cfg = configByKey.get(key);
        const st = statsByKey.get(key)!;
        const suggestion = suggestions[idx];
        const blindRate = st.BlindDecisionCount > 0 ? st.BlindAgreedCount / st.BlindDecisionCount : null;
        const overallCompared = st.OverallAgreedCount + st.OverallOverruledCount;
        const overallRate = overallCompared > 0 ? st.OverallAgreedCount / overallCompared : null;
        const overruleReasonCounts: CanonFleetOverruleReasonCount[] = [...st.OverruleCategories.entries()]
            .map(([Category, Count]) => ({ Category, Count }))
            .sort((a, b) => b.Count - a.Count || a.Category.localeCompare(b.Category));

        return {
            GraphID: graph.ID,
            GraphName: graph.Name,
            DecisionClassID: cfg?.ID ?? null,
            DecisionClass: st.DisplayName,
            Mode: cfg?.Mode ?? DEFAULT_DECISION_CLASS_MODE,
            LastChangedByUserID: cfg?.LastChangedByUserID ?? null,
            LastChangedByUser: cfg?.LastChangedByUser ?? null,
            LastChangedAt: cfg?.LastChangedAt ?? null,
            DecisionCount: st.DecisionCount,
            BlindDecisionCount: st.BlindDecisionCount,
            AgreedWithAICount: st.BlindAgreedCount,
            OverruledAICount: st.BlindOverruledCount,
            AgreementRate: blindRate,
            OverallAgreedWithAICount: st.OverallAgreedCount,
            OverallOverruledAICount: st.OverallOverruledCount,
            OverallAgreementRate: overallRate,
            OverruleReasonCounts: overruleReasonCounts,
            AutonomySuggestion: suggestion?.ShouldSuggest === true,
            AutonomySuggestionNote: suggestion?.ShouldSuggest === true ? suggestion.Reason : null,
        };
    });
}

/**
 * Expands a document or Content Source being deleted into every `(EntityName, EntityID, RecordID)`
 * endpoint that will vanish with it (Finding 599):
 * - `'MJ: Content Items'` -> the Content Item itself + all its `MJ: Content Item Chunks`.
 * - `'MJ: Content Sources'` -> the Content Source itself + all its `MJ: Content Items` + all their `MJ: Content Item Chunks`.
 * - Any other entity -> just that single `(EntityName, EntityID, RecordID)` endpoint.
 */
export async function ExpandDocumentDeletionEndpoints(
    documentEntityName: string,
    documentRecordId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DocumentEndpointTarget[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const docEntityId = provider.EntityByName?.(documentEntityName)?.ID ?? null;
    const targets: DocumentEndpointTarget[] = [
        { EntityName: documentEntityName, EntityID: docEntityId, RecordID: documentRecordId },
    ];
    const normEntity = documentEntityName.trim().toLowerCase();

    let itemIds: string[] = [];
    if (normEntity === CONTENT_SOURCES_ENTITY_NAME.toLowerCase()) {
        const itemsEntityId = provider.EntityByName?.(CONTENT_ITEMS_ENTITY_NAME)?.ID ?? null;
        if (itemsEntityId) {
            const itemsRes = await rv.RunView<Pick<MJContentItemEntity, 'ID'>>(
                {
                    EntityName: CONTENT_ITEMS_ENTITY_NAME,
                    Fields: ['ID'],
                    ExtraFilter: `[ContentSourceID] = '${EscapeSQLString(documentRecordId)}'`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                contextUser,
            );
            if (!itemsRes.Success) {
                throw new Error(`CheckDocumentSoleSourceApprovedConcepts failed loading Content Items for source: ${itemsRes.ErrorMessage}`);
            }
            itemIds = (itemsRes.Results ?? []).map((r) => r.ID).filter((id): id is string => Boolean(id));
            for (const itemId of itemIds) {
                targets.push({ EntityName: CONTENT_ITEMS_ENTITY_NAME, EntityID: itemsEntityId, RecordID: itemId });
            }
        }
    } else if (normEntity === CONTENT_ITEMS_ENTITY_NAME.toLowerCase()) {
        itemIds = [documentRecordId];
    }

    const chunksEntityId = provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY_NAME)?.ID ?? null;
    if (itemIds.length > 0 && chunksEntityId) {
        const chunks = await RunChunkedInView<Pick<MJContentItemChunkEntity, 'ID'>>(
            rv,
            CONTENT_ITEM_CHUNKS_ENTITY_NAME,
            ['ID'],
            'ContentItemID',
            itemIds,
            '',
            contextUser,
        );
        for (const chunk of chunks) {
            if (chunk.ID) {
                targets.push({ EntityName: CONTENT_ITEM_CHUNKS_ENTITY_NAME, EntityID: chunksEntityId, RecordID: chunk.ID });
            }
        }
    }
    return targets;
}

/** Tests whether a `SourcedFrom` edge targets any endpoint in `deletedTargets`. */
export function MatchesAnyDocumentEndpoint(
    edge: Pick<MJGraphEdgeEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID'>,
    deletedTargets: readonly DocumentEndpointTarget[],
): boolean {
    for (const target of deletedTargets) {
        const recordMatches =
            IsValidUUID(edge.TargetRecordID) && IsValidUUID(target.RecordID)
                ? UUIDsEqual(edge.TargetRecordID, target.RecordID)
                : edge.TargetRecordID.trim().toLowerCase() === target.RecordID.trim().toLowerCase();
        if (!recordMatches) continue;
        if (target.EntityID && edge.TargetEntityID) {
            if (UUIDsEqual(edge.TargetEntityID, target.EntityID)) return true;
            continue;
        }
        if (edge.TargetEntity) {
            if (edge.TargetEntity.trim().toLowerCase() === target.EntityName.trim().toLowerCase()) return true;
            continue;
        }
        return true;
    }
    return false;
}

/** Loads approval request IDs linked to `Ratify Provisional Item` proposals (Finding 841 batch guard). */
export async function LoadRatificationRequestIds(
    requestIds: readonly string[],
    stewardUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const out = new UUIDSet();
    if (requestIds.length === 0 || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) return out;
    const rv = RunView.FromMetadataProvider(provider);
    const rows = await RunChunkedInView<Pick<MJAIAgentLearningCycleProposalEntity, 'ApprovalRequestID' | 'ProposalType'>>(
        rv,
        PROPOSAL_LEDGER_ENTITY,
        ['ApprovalRequestID', 'ProposalType'],
        'ApprovalRequestID',
        requestIds,
        `[ProposalType] = '${EscapeSQLString(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE)}'`,
        stewardUser,
    );
    for (const row of rows) {
        if (row.ApprovalRequestID && row.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE) {
            out.Add(row.ApprovalRequestID);
        }
    }
    return out;
}

/** Persists a single `MJ: AI Agent Requests` settlement row via `InnerLoad` + `Save()` (Finding 601). */
export async function SettleSingleReviewRequest(
    requestId: string,
    targetStatus: MJAIAgentRequestEntity['Status'],
    responseDecisionValue: string,
    responseText: string,
    overruleReason: string,
    responseSource: MJAIAgentRequestEntity['ResponseSource'],
    additionalData: Readonly<Record<string, string | number | boolean | null>> | undefined,
    stewardUser: UserInfo,
    provider: IMetadataProvider,
): Promise<BatchReviewRequestSettlementItem> {
    try {
        const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, stewardUser);
        const loaded = await request.InnerLoad(CompositeKey.FromID(requestId)); // first-pk-ok: MJ: AI Agent Requests single PK ID
        if (!loaded) {
            return { RequestID: requestId, Succeeded: false, ErrorMessage: `Review request '${requestId}' could not be loaded.`, RecordedStatus: null };
        }
        if (request.Status !== 'Requested') {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: `Review request '${request.ID}' is already '${request.Status}' and cannot be settled again.`,
                RecordedStatus: request.Status,
            };
        }

        const payload: Record<string, string | number | boolean | null> = { ...(additionalData ?? {}), decision: responseDecisionValue };
        if (overruleReason.length > 0) payload['humanOverruleReason'] = overruleReason;

        request.Status = targetStatus;
        request.ResponseByUserID = stewardUser.ID;
        request.RespondedAt = new Date();
        request.ResponseSource = responseSource;
        request.Response = responseText;
        request.ResponseData = JSON.stringify(payload);

        const saved = await request.Save();
        if (!saved) {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: request.LatestResult?.CompleteMessage || `Failed to save settlement for request '${request.ID}'.`,
                RecordedStatus: null,
            };
        }

        return { RequestID: request.ID, Succeeded: true, ErrorMessage: null, RecordedStatus: request.Status };
    } catch (err) {
        return { RequestID: requestId, Succeeded: false, ErrorMessage: err instanceof Error ? err.message : String(err), RecordedStatus: null };
    }
}

export function MapDecisionToRequestStatus(decision: ProposalSettlementDecision): MJAIAgentRequestEntity['Status'] {
    switch (decision) {
        case 'Approved': return 'Approved';
        case 'Rejected': return 'Rejected';
        case 'Provisional': return 'Responded';
    }
}

export function MapDecisionToResponseDataValue(decision: ProposalSettlementDecision): string {
    switch (decision) {
        case 'Approved': return 'approved';
        case 'Rejected': return 'rejected';
        case 'Provisional': return 'provisional';
    }
}
