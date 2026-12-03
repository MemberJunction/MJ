/**
 * @fileoverview Single canonical server helpers for Canon decision-class agreement statistics,
 * human-only settlement verification, concept-type resolution, Knowledge Hub settings reads
 * under server authority, and index-friendly case-insensitive UUID predicates
 * (Wave 5 Findings 600, 601, 753, 787, 839, 979, 980, 981, 987).
 *
 * Shared by both `@memberjunction/clustering-engine` (`BuildCanonFleetView`,
 * `LoadAndGroupCanonReviewQueue`, `CheckDocumentSoleSourceApprovedConcepts`) and
 * `@memberjunction/ai-agents` (`CanonProposalReviewBatchRunner`, `CanonProposalAIReviewer`)
 * so Fleet View and the AI review batch advisor always agree.
 *
 * @module @memberjunction/core-entities
 */

import {
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
} from '../generated/entity_subclasses';
import {
    ComputeDecisionClassAutonomySuggestionsFromSettings,
    type DecisionClassAgreementRecord,
    type DecisionClassAutonomySuggestion,
} from './CanonAutonomySuggestionAdvisor';
import { AGENT_REQUESTS_ENTITY, PROPOSAL_LEDGER_ENTITY } from './CanonProposalLedger';
import { EvaluateHumanAIAgreement } from './CanonProposalOverrule';
import { FormatDecisionClassKey } from './CanonPromotionRouter';

const APPLICATIONS_ENTITY = 'MJ: Applications';
const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const SQL_IN_CHUNK_SIZE = 100; // Keeps SQL IN lists comfortably below SQL Server & PG limits
const DEFAULT_DECISION_CLASS_MODE: MJGraphDecisionClassEntity['Mode'] = 'Review';

/** Canonical Knowledge Hub `MJ: Application Settings` key for per-graph Fleet View & autonomy-advisor history cap (Finding 980). */
export const CANON_FLEET_HISTORY_CAP_SETTING_KEY = 'canon.aiReview.maxAutonomyHistoryRows';
/** Legacy alias checked only if `canon.aiReview.maxAutonomyHistoryRows` is unset. */
export const CANON_FLEET_HISTORY_CAP_LEGACY_KEY = 'canon.fleet.maxProposalHistoryRowsPerGraph';
/** Default per-graph settled proposal scan cap (overridable via `canon.aiReview.maxAutonomyHistoryRows`). */
export const DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH = 500;
/** Minimum allowed value for per-graph autonomy/fleet history cap. */
export const MIN_CANON_FLEET_HISTORY_CAP = 10;
/** Maximum allowed value for per-graph autonomy/fleet history cap. */
export const MAX_CANON_FLEET_HISTORY_CAP = 5000;

/**
 * Expands valid UUIDs into both lowercase and uppercase canonical forms so SQL `IN (...)`
 * predicates against `VARCHAR`/`NVARCHAR` polymorphic record-ID columns (`PrimaryScopeRecordID`,
 * `TargetRecordID`, `SourceRecordID`) stay SARGable (index-friendly) while matching case-insensitively
 * on PostgreSQL (Finding 987).
 */
export function BuildCaseInsensitiveUUIDInValues(ids: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
        const trimmed = raw?.trim() ?? '';
        if (trimmed.length === 0) continue;
        if (IsValidUUID(trimmed)) {
            const lower = trimmed.toLowerCase();
            const upper = trimmed.toUpperCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                out.push(lower);
            }
            if (!seen.has(upper)) {
                seen.add(upper);
                out.push(upper);
            }
        } else if (!seen.has(trimmed)) {
            seen.add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Reads `Knowledge Hub` `MJ: Application Settings` entries using server system-user authority
 * (`WellKnownUserSource.Instance.GetSystemUser`) so two callers with different read permissions
 * never observe divergent operational settings (Finding 981). Logs every missing entity/app or
 * read failure rather than falling back silently.
 */
export async function ReadKnowledgeHubSettingsWithSystemAuthority(
    settingNames: readonly string[],
    fallbackUser: UserInfo | null | undefined,
    provider: IMetadataProvider,
    callerLabel: string,
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (settingNames.length === 0) return out;
    if (!provider.EntityByName?.(APPLICATIONS_ENTITY) || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)) {
        LogError(
            `${callerLabel}: '${APPLICATIONS_ENTITY}' or '${APPLICATION_SETTINGS_ENTITY}' metadata unavailable; using operational defaults.`,
        );
        return out;
    }

    let readUser: UserInfo | null = null;
    try {
        readUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    } catch (err: unknown) {
        LogError(
            `${callerLabel}: failed resolving MJ system user for settings read: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    if (!readUser) {
        if (!fallbackUser) {
            LogError(`${callerLabel}: neither system user nor fallback user available for settings read; using operational defaults.`);
            return out;
        }
        LogError(`${callerLabel}: MJ system user unavailable for Knowledge Hub settings read; falling back to caller user context.`);
        readUser = fallbackUser;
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
            readUser,
        );
        if (!appRes.Success) {
            LogError(
                `${callerLabel}: failed resolving '${KNOWLEDGE_HUB_APP_NAME}' application for settings read; using defaults: ${appRes.ErrorMessage ?? 'unknown error'}`,
            );
            return out;
        }
        const appId = appRes.Results?.[0]?.ID?.trim() || null;
        if (!appId) {
            LogError(`${callerLabel}: '${KNOWLEDGE_HUB_APP_NAME}' application row not found; using operational defaults.`);
            return out;
        }

        const nameIn = settingNames.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
        const settingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[ApplicationID] = '${EscapeSQLString(appId)}' AND [Name] IN (${nameIn})`,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!settingRes.Success) {
            LogError(
                `${callerLabel}: failed reading Knowledge Hub settings (${settingNames.join(', ')}); using defaults: ${settingRes.ErrorMessage ?? 'unknown error'}`,
            );
            return out;
        }
        for (const row of settingRes.Results ?? []) {
            if (row.Name && row.Value != null) {
                out.set(row.Name, String(row.Value));
            }
        }
    } catch (err: unknown) {
        LogError(
            `${callerLabel}: unexpected error reading Knowledge Hub settings; using defaults: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return out;
}

/**
 * Reads the shared per-graph autonomy/fleet history cap (`canon.aiReview.maxAutonomyHistoryRows`,
 * falling back to `canon.fleet.maxProposalHistoryRowsPerGraph` if unset) scoped to Knowledge Hub
 * with server authority, logging any non-numeric or out-of-range value instead of falling back
 * silently (Findings 980 & 981).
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
    if (Number.isFinite(parsed) && parsed >= MIN_CANON_FLEET_HISTORY_CAP && parsed <= MAX_CANON_FLEET_HISTORY_CAP) {
        return Math.floor(parsed);
    }
    LogError(
        `ReadCanonFleetHistoryCapPerGraph: ignoring out-of-range '${activeKey}' value '${rawStr}' ` +
            `(expected [${MIN_CANON_FLEET_HISTORY_CAP}, ${MAX_CANON_FLEET_HISTORY_CAP}]); using default ${DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH}.`,
    );
    return DEFAULT_CANON_FLEET_HISTORY_CAP_PER_GRAPH;
}

/**
 * Extracts an optional `conceptType` / `conceptTypeName` hint from a proposal's `ProposedPayload` JSON.
 * Single canonical fallback shared by Review Queue, Fleet View, and Batch Autonomy Advisor (Finding 979).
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

/** Resolves a proposal's canonical concept-type label from `AppliedGraphConceptID` with `ProposedPayload` fallback (Finding 979). */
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

/** Single canonical per-graph decision-class agreement + autonomy-suggestion row (Finding 980). */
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
 * Single canonical per-graph human-AI agreement & D41 autonomy-suggestion aggregator shared by
 * BOTH `BuildCanonFleetView` (`@memberjunction/clustering-engine`) and
 * `CanonProposalReviewBatchRunner.computeReadOnlyAutonomySuggestions` (`@memberjunction/ai-agents`)
 * (Findings 600, 979 & 980).
 */
export async function AggregatePerGraphDecisionClassAgreement(params: {
    readonly GraphID: string;
    readonly ConfiguredClasses: readonly CanonicalDecisionClassConfigRow[];
    readonly SettledProposals: readonly CanonicalAgreementProposalRow[];
    readonly HumanSettledRequestIds: UUIDSet;
    readonly ConceptTypeById: UUIDMap<string>;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<CanonicalDecisionClassAgreementSummary[]> {
    const configByKey = new Map<string, CanonicalDecisionClassConfigRow>();
    const statsByKey = new Map<string, AgreementStatsBucket>();

    for (const dc of params.ConfiguredClasses) {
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
    if (sortedKeys.length === 0) return [];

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
    const suggestions = await ComputeDecisionClassAutonomySuggestionsFromSettings(
        advisorInputs,
        params.ContextUser,
        params.Provider,
    );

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
