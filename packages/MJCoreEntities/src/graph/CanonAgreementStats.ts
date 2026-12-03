/**
 * @fileoverview Single canonical server helpers for Canon decision-class agreement statistics,
 * settled proposal history loading, human-only settlement verification, and concept-type
 * resolution (Wave 5 Findings 600, 601, 753, 787, 839, 979, 980, 981, 987, 1054, 1056, 1058).
 *
 * Shared by both `@memberjunction/clustering-engine` (`BuildCanonFleetView`) and
 * `@memberjunction/ai-agents` (`CanonProposalReviewBatchRunner`, `CanonProposalAIReviewer`)
 * so Fleet View and the AI review batch advisor always read identical history, caps, and thresholds.
 *
 * @module @memberjunction/core-entities
 */

import {
    IMetadataProvider,
    LogError,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    NormalizeUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
} from '../generated/entity_subclasses';
import {
    ComputeDecisionClassAutonomySuggestion,
    ReadAutonomySuggestionThresholds,
    type AutonomySuggestionThresholds,
    type DecisionClassAgreementRecord,
    type DecisionClassAutonomySuggestion,
} from './CanonAutonomySuggestionAdvisor';
import {
    BuildCaseInsensitiveUUIDInValues,
    ReadKnowledgeHubSettingsWithSystemAuthority,
} from './CanonKnowledgeHubSettings';
import { AGENT_REQUESTS_ENTITY, PROPOSAL_LEDGER_ENTITY } from './CanonProposalLedger';
import { EvaluateHumanAIAgreement } from './CanonProposalOverrule';
import { GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION } from './CanonProposalScorer';
import { FormatDecisionClassKey } from './CanonPromotionRouter';

const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const SQL_IN_CHUNK_SIZE = 100; // Keeps SQL IN lists comfortably below SQL Server & PG limits
const DEFAULT_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/** Canonical Knowledge Hub `MJ: Application Settings` key for per-graph Fleet View & autonomy-advisor history cap (Findings 980 & 1054). */
export const CANON_FLEET_HISTORY_CAP_SETTING_KEY = 'canon.aiReview.maxAutonomyHistoryRows';
/** Legacy alias checked only if `canon.aiReview.maxAutonomyHistoryRows` is unset. */
export const CANON_FLEET_HISTORY_CAP_LEGACY_KEY = 'canon.fleet.maxProposalHistoryRowsPerGraph';
/** Default per-graph settled proposal scan cap (overridable via `canon.aiReview.maxAutonomyHistoryRows`). */
export const DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH = 500;
/** Minimum allowed value for per-graph autonomy/fleet history cap (no artificial upper cutoff, Finding 1058). */
export const MIN_CANON_FLEET_HISTORY_CAP = 10;

/**
 * Reads the shared per-graph autonomy/fleet history cap (`canon.aiReview.maxAutonomyHistoryRows`,
 * falling back to `canon.fleet.maxProposalHistoryRowsPerGraph` if unset) scoped to Knowledge Hub
 * under server system-user authority. Honors any finite integer `>= 10` configured by an admin
 * without silently cutting large configured values (Findings 980, 981, 1054 & 1058).
 */
export async function ReadCanonFleetHistoryCapPerGraph(
    fallbackUser: UserInfo | null | undefined,
    provider: IMetadataProvider,
): Promise<number> {
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [CANON_FLEET_HISTORY_CAP_SETTING_KEY, CANON_FLEET_HISTORY_CAP_LEGACY_KEY],
        fallbackUser,
        provider,
        'ReadCanonFleetHistoryCapPerGraph',
    );
    const activeKey = map.has(CANON_FLEET_HISTORY_CAP_SETTING_KEY)
        ? CANON_FLEET_HISTORY_CAP_SETTING_KEY
        : CANON_FLEET_HISTORY_CAP_LEGACY_KEY;
    const rawStr = map.get(activeKey);
    if (rawStr === undefined) {
        return DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH;
    }
    const parsed = Number(rawStr);
    if (Number.isFinite(parsed) && parsed >= MIN_CANON_FLEET_HISTORY_CAP) {
        return Math.floor(parsed);
    }
    LogError(
        `ReadCanonFleetHistoryCapPerGraph: ignoring invalid '${activeKey}' value '${rawStr}' ` +
            `(expected finite number >= ${MIN_CANON_FLEET_HISTORY_CAP}); using default ${DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH}.`,
    );
    return DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH;
}

/**
 * Extracts an optional `conceptType` / `conceptTypeName` hint from a proposal's `ProposedPayload` JSON.
 * Single canonical fallback shared by Review Queue, Fleet View, AI Reviewer calibration, and Batch Advisor (Findings 979 & 1055).
 */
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

/** Resolves a proposal's canonical concept-type label from `AppliedGraphConceptID` with `ProposedPayload` fallback (Findings 979 & 1055). */
export function ResolveProposalConceptTypeName(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'AppliedGraphConceptID' | 'ProposedPayload'>,
    conceptTypeById: UUIDMap<string>,
): string | null {
    const fromConcept = proposal.AppliedGraphConceptID ? (conceptTypeById.Get(proposal.AppliedGraphConceptID) ?? null) : null;
    return fromConcept ?? ExtractConceptTypeFromPayload(proposal.ProposedPayload);
}

/** Single canonical chunked loader mapping `MJ: Graph Concepts` IDs to their `ConceptType` label (Findings 788 & 980). */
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
            if (c.ID && c.ConceptType?.trim()) {
                map.Set(c.ID, c.ConceptType.trim());
            }
        }
    }
    return map;
}

/**
 * Single canonical loader of `MJ: AI Agent Requests` IDs settled by a real human
 * (`ResponseByUserID IS NOT NULL` and NOT the MJ system user). Fails closed (throws) on missing
 * entity metadata, unresolved system user, or read error (Findings 753, 787, 839 & 980).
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
    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!sysUser?.ID) {
        throw new Error(
            'LoadHumanSettledRequestIds: failed resolving MJ system user; cannot distinguish human vs system settlements (Finding 839).',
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
            if (UUIDsEqual(r.ResponseByUserID, systemUserId)) continue;
            humanIds.Add(r.ID);
        }
    }
    return humanIds;
}

/**
 * Normalizes a free-text `HumanOverruleReason` into a fixed counts-only category label so D41
 * summaries never surface raw proposal or steward text.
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

/** Settled proposal fields required for canonical per-graph decision-class agreement aggregation (zero raw Title/Claim/Rationale). */
export type CanonicalAgreementProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'PrimaryScopeRecordID'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'ProposedPayload'
    | 'ApprovalRequestID'
    | 'PromotionRoute'
    | 'Status'
    | 'AIReviewerDecision'
    | 'HumanOverruleReason'
    | 'ReviewBrief'
>;

/** Configured `MJ: Graph Decision Classes` row passed into canonical per-graph aggregation. */
export type CanonicalDecisionClassConfigRow = Pick<
    MJGraphDecisionClassEntity,
    'ID' | 'GraphID' | 'DecisionClass' | 'Mode' | 'LastChangedByUserID' | 'LastChangedByUser' | 'LastChangedAt'
>;

/** Counts-only overrule category bucket. */
export interface CanonicalOverruleCategoryCount {
    readonly Category: string;
    readonly Count: number;
}

/** Single canonical per-graph decision-class agreement + autonomy-suggestion row (Findings 980 & 1054). */
export interface CanonicalDecisionClassAgreementSummary {
    readonly GraphID: string;
    readonly DecisionClassID: string | null;
    readonly DecisionClass: string;
    readonly Mode: MJGraphDecisionClassEntity['Mode'];
    readonly LastChangedByUserID: string | null;
    readonly LastChangedByUser: string | null;
    readonly LastChangedAt: Date | null;
    readonly DecisionCount: number;
    readonly BlindDecisionCount: number;
    readonly BlindAgreedCount: number;
    readonly BlindOverruledCount: number;
    readonly BlindAgreementRate: number | null;
    readonly OverallAgreedCount: number;
    readonly OverallOverruledCount: number;
    readonly OverallAgreementRate: number | null;
    readonly OverruleReasonCounts: CanonicalOverruleCategoryCount[];
    readonly Suggestion: DecisionClassAutonomySuggestion;
}

/** Unified history payload returned by {@link LoadCanonSettledAgreementHistory} (Finding 1054). */
export interface LoadedCanonSettledAgreementHistory {
    readonly HistoryLimitPerGraph: number;
    readonly ClassesByGraph: UUIDMap<CanonicalDecisionClassConfigRow[]>;
    readonly ProposalsByGraph: UUIDMap<CanonicalAgreementProposalRow[]>;
    readonly TruncatedGraphIds: UUIDSet;
    readonly HumanSettledRequestIds: UUIDSet;
    readonly ConceptTypeById: UUIDMap<string>;
    readonly Thresholds: Required<AutonomySuggestionThresholds>;
}

interface AgreementStatsBucket {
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
 * Single canonical loader of decision-class configs, per-graph settled proposals, human-settlement
 * request IDs, concept types, and autonomy thresholds shared by BOTH `BuildCanonFleetView` and
 * `CanonProposalReviewBatchRunner.computeReadOnlyAutonomySuggestions` (Finding 1054).
 *
 * Callers MUST authorize `graphIds` before invoking this loader (Fleet View checks `CanUserReadGraph`;
 * Batch Runner checks `CanUserApproveGraph` / `Owner`). Both callers execute the exact same query
 * under `RunWithAuthority`, the exact same status filter (all settled proposals), no artificial cap
 * on `MJ: Graph Decision Classes`, and the exact same per-graph `ReadCanonFleetHistoryCapPerGraph`.
 */
export async function LoadCanonSettledAgreementHistory(params: {
    readonly GraphIDs: readonly string[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly HistoryLimitPerGraph?: number;
}): Promise<LoadedCanonSettledAgreementHistory> {
    const uniqueGraphIds = Array.from(new UUIDSet(params.GraphIDs.filter((id) => id.trim().length > 0)));
    const historyLimit =
        params.HistoryLimitPerGraph ?? (await ReadCanonFleetHistoryCapPerGraph(params.ContextUser, params.Provider));
    const thresholds = await ReadAutonomySuggestionThresholds(params.ContextUser, params.Provider);

    if (uniqueGraphIds.length === 0) {
        return {
            HistoryLimitPerGraph: historyLimit,
            ClassesByGraph: new UUIDMap(),
            ProposalsByGraph: new UUIDMap(),
            TruncatedGraphIds: new UUIDSet(),
            HumanSettledRequestIds: new UUIDSet(),
            ConceptTypeById: new UUIDMap(),
            Thresholds: thresholds,
        };
    }

    const rv = RunView.FromMetadataProvider(params.Provider);
    const graphsEntityId = params.Provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const hasDecisionClassEntity = Boolean(params.Provider.EntityByName?.(GRAPH_DECISION_CLASSES_ENTITY));
    const graphInClause = uniqueGraphIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');

    const perGraphProposalQueries = uniqueGraphIds.map((gid) => {
        const gidValues = BuildCaseInsensitiveUUIDInValues([gid])
            .map((v) => `'${EscapeSQLString(v)}'`)
            .join(', ');
        return {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: CANONICAL_AGREEMENT_PROPOSAL_FIELDS,
            ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] IN (${gidValues}) AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: historyLimit + 1,
            ResultType: 'simple' as const,
            BypassCache: true,
        };
    });

    const [classRes, perGraphPropResults] = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY, GRAPH_DECISION_CLASSES_ENTITY],
            userId: params.ContextUser.ID,
        },
        async () => {
            const views = [
                ...(hasDecisionClassEntity
                    ? [
                          {
                              EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                              Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode', 'LastChangedByUserID', 'LastChangedByUser', 'LastChangedAt'],
                              ExtraFilter: `[GraphID] IN (${graphInClause})`,
                              OrderBy: 'DecisionClass ASC',
                              IgnoreMaxRows: true,
                              ResultType: 'simple' as const,
                              BypassCache: true,
                          },
                      ]
                    : []),
                ...perGraphProposalQueries,
            ];
            const results = await rv.RunViews(views, params.ContextUser);
            return hasDecisionClassEntity
                ? [results[0], results.slice(1)]
                : [{ Success: true, Results: [], TotalRowCount: 0, ErrorMessage: '' }, results];
        },
    );

    if (!classRes.Success) {
        throw new Error(`LoadCanonSettledAgreementHistory failed loading decision classes: ${classRes.ErrorMessage ?? 'unknown error'}`);
    }

    const allowedGraphSet = new UUIDSet(uniqueGraphIds);
    const classesByGraph = new UUIDMap<CanonicalDecisionClassConfigRow[]>();
    for (const c of (classRes.Results ?? []) as CanonicalDecisionClassConfigRow[]) {
        if (!allowedGraphSet.Has(c.GraphID)) continue;
        const list = classesByGraph.Get(c.GraphID) ?? [];
        list.push(c);
        classesByGraph.Set(c.GraphID, list);
    }

    const proposalsByGraph = new UUIDMap<CanonicalAgreementProposalRow[]>();
    const truncatedGraphIds = new UUIDSet();
    const allRequestIds: string[] = [];
    const allConceptIds: string[] = [];

    for (let i = 0; i < uniqueGraphIds.length; i++) {
        const graphId = uniqueGraphIds[i];
        const normalizedGraphId = NormalizeUUID(graphId);
        const res = perGraphPropResults[i];
        if (!res?.Success) {
            throw new Error(
                `LoadCanonSettledAgreementHistory failed loading settled proposals: ${res?.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const rawRows = ((res.Results ?? []) as CanonicalAgreementProposalRow[]).filter((p) => {
            const pGraph = p.PrimaryScopeRecordID?.trim() ?? '';
            return pGraph.length > 0 && NormalizeUUID(pGraph) === normalizedGraphId;
        });
        if (rawRows.length > historyLimit) truncatedGraphIds.Add(graphId);
        const bounded = rawRows.slice(0, historyLimit);
        proposalsByGraph.Set(graphId, bounded);
        for (const p of bounded) {
            if (p.ApprovalRequestID) allRequestIds.push(p.ApprovalRequestID);
            if (p.AppliedGraphConceptID) allConceptIds.push(p.AppliedGraphConceptID);
        }
    }

    const [humanSettledRequestIds, conceptTypeById] = await Promise.all([
        LoadHumanSettledRequestIds(allRequestIds, params.ContextUser, params.Provider),
        LoadConceptTypesById(allConceptIds, params.ContextUser, params.Provider),
    ]);

    return {
        HistoryLimitPerGraph: historyLimit,
        ClassesByGraph: classesByGraph,
        ProposalsByGraph: proposalsByGraph,
        TruncatedGraphIds: truncatedGraphIds,
        HumanSettledRequestIds: humanSettledRequestIds,
        ConceptTypeById: conceptTypeById,
        Thresholds: thresholds,
    };
}

function createEmptyBucket(displayName: string): AgreementStatsBucket {
    return {
        DisplayName: displayName,
        DecisionCount: 0,
        BlindDecisionCount: 0,
        BlindAgreedCount: 0,
        BlindOverruledCount: 0,
        OverallAgreedCount: 0,
        OverallOverruledCount: 0,
        OverruleCategories: new Map(),
    };
}

/**
 * Single canonical per-graph human-AI agreement & D41 autonomy-suggestion aggregator shared by
 * BOTH `BuildCanonFleetView` (`@memberjunction/clustering-engine`) and
 * `CanonProposalReviewBatchRunner.computeReadOnlyAutonomySuggestions` (`@memberjunction/ai-agents`)
 * (Findings 600, 979, 980 & 1054).
 */
export async function AggregatePerGraphDecisionClassAgreement(params: {
    readonly GraphID: string;
    readonly ConfiguredClasses: readonly CanonicalDecisionClassConfigRow[];
    readonly SettledProposals: readonly CanonicalAgreementProposalRow[];
    readonly HumanSettledRequestIds: UUIDSet;
    readonly ConceptTypeById: UUIDMap<string>;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Thresholds?: Required<AutonomySuggestionThresholds>;
}): Promise<CanonicalDecisionClassAgreementSummary[]> {
    const configByKey = new Map<string, CanonicalDecisionClassConfigRow>();
    const statsByKey = new Map<string, AgreementStatsBucket>();

    for (const dc of params.ConfiguredClasses) {
        const key = dc.DecisionClass.trim().toLowerCase();
        configByKey.set(key, dc);
        statsByKey.set(key, createEmptyBucket(dc.DecisionClass.trim()));
    }

    for (const proposal of params.SettledProposals) {
        const evalResult = EvaluateHumanAIAgreement(proposal, {
            HumanSettledRequestIds: params.HumanSettledRequestIds,
        });
        if (!evalResult.IsHumanSettled) continue;

        const conceptType = ResolveProposalConceptTypeName(proposal, params.ConceptTypeById);
        const displayName = FormatDecisionClassKey(proposal.ProposalType, conceptType);
        const key = displayName.toLowerCase();
        let bucket = statsByKey.get(key);
        if (!bucket) {
            bucket = createEmptyBucket(displayName);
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
    if (sortedKeys.length === 0) return [];

    const thresholds = params.Thresholds ?? (await ReadAutonomySuggestionThresholds(params.ContextUser, params.Provider));
    const advisorInputs: DecisionClassAgreementRecord[] = sortedKeys.map((key) => {
        const cfg = configByKey.get(key);
        const st = statsByKey.get(key)!;
        return {
            GraphID: params.GraphID,
            DecisionClass: st.DisplayName,
            CurrentMode: cfg?.Mode ?? DEFAULT_DECISION_CLASS_MODE,
            DecisionCount: st.BlindDecisionCount,
            AgreementCount: st.BlindAgreedCount,
        };
    });
    const suggestions = ComputeDecisionClassAutonomySuggestion(advisorInputs, thresholds);

    return sortedKeys.map((key, idx) => {
        const cfg = configByKey.get(key);
        const st = statsByKey.get(key)!;
        const blindRate = st.BlindDecisionCount > 0 ? st.BlindAgreedCount / st.BlindDecisionCount : null;
        const overallCompared = st.OverallAgreedCount + st.OverallOverruledCount;
        const overallRate = overallCompared > 0 ? st.OverallAgreedCount / overallCompared : null;
        const overruleReasonCounts: CanonicalOverruleCategoryCount[] = [...st.OverruleCategories.entries()]
            .map(([Category, Count]) => ({ Category, Count }))
            .sort((a, b) => b.Count - a.Count || a.Category.localeCompare(b.Category));

        return {
            GraphID: params.GraphID,
            DecisionClassID: cfg?.ID ?? null,
            DecisionClass: st.DisplayName,
            Mode: cfg?.Mode ?? DEFAULT_DECISION_CLASS_MODE,
            LastChangedByUserID: cfg?.LastChangedByUserID ?? null,
            LastChangedByUser: cfg?.LastChangedByUser ?? null,
            LastChangedAt: cfg?.LastChangedAt ?? null,
            DecisionCount: st.DecisionCount,
            BlindDecisionCount: st.BlindDecisionCount,
            BlindAgreedCount: st.BlindAgreedCount,
            BlindOverruledCount: st.BlindOverruledCount,
            BlindAgreementRate: blindRate,
            OverallAgreedCount: st.OverallAgreedCount,
            OverallOverruledCount: st.OverallOverruledCount,
            OverallAgreementRate: overallRate,
            OverruleReasonCounts: overruleReasonCounts,
            Suggestion: suggestions[idx],
        };
    });
}

/** Fields projected for settled proposal agreement queries (never pulls Title, Claim, or Rationale). */
export const CANONICAL_AGREEMENT_PROPOSAL_FIELDS: string[] = [
    'ID',
    'PrimaryScopeRecordID',
    'ProposalType',
    'AppliedGraphConceptID',
    'ProposedPayload',
    'ApprovalRequestID',
    'PromotionRoute',
    'Status',
    'AIReviewerDecision',
    'HumanOverruleReason',
    'ReviewBrief',
];

/** Entity name re-reference kept internal-only for `CanonAgreementStats` callers. */
export const CANONICAL_AGREEMENT_PROPOSAL_ENTITY = PROPOSAL_LEDGER_ENTITY;
