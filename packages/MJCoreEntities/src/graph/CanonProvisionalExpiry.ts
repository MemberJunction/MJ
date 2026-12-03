/**
 * @fileoverview Configurable D28 Provisional `ReviewByDate` window, bounds validation,
 * and expired-provisional ratification request generator (Finding 609).
 *
 * @module @memberjunction/core-entities
 */

import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import {
    FormatNeutralProposalReviewRequestText,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
} from './CanonProposalLedger';
import { GraphEngine } from './GraphEngine';

const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const APPLICATIONS_ENTITY = 'MJ: Applications';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const GRAPHS_ENTITY = 'MJ: Graphs';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';

/** Host setting key in `MJ: Application Settings` (Knowledge Hub) for D28 Provisional review window days (Finding 609). */
export const PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY = 'canon.provisional.reviewWindowDays';
/** Default provisional review window in days when setting is absent or invalid (D28 / D61). */
export const DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE = 30; // Configurable via canon.provisional.reviewWindowDays
/** Minimum permitted D28 Provisional review window in days (Finding 609). */
export const MIN_PROVISIONAL_REVIEW_WINDOW_DAYS = 1; // Rejects past or zero-day ReviewByDate values
/** Maximum permitted D28 Provisional review window in days (Finding 609). */
export const MAX_PROVISIONAL_REVIEW_WINDOW_DAYS = 365; // Caps ReviewByDate at 1 year to prevent unbounded deferrals
const MILLIS_PER_DAY = 86_400_000;
const DEFAULT_MAX_EXPIRED_SCAN_ROWS = 100; // Bounds expired-provisional ratification scan batch size per run

/** Result returned by {@link ProcessExpiredProvisionalProposals} (Finding 609). */
export interface ExpiredProvisionalProcessingResult {
    readonly GraphID: string;
    readonly CheckedCount: number;
    readonly ExpiredCount: number;
    readonly RaisedProposalIDs: readonly string[];
    readonly RaisedApprovalRequestIDs: readonly string[];
    readonly SkippedAlreadyOpenCount: number;
}

/** Options controlling {@link ProcessExpiredProvisionalProposals}. */
export interface ProcessExpiredProvisionalOptions {
    readonly Now?: Date;
    readonly MaxRows?: number;
}

/**
 * Reads `canon.provisional.reviewWindowDays` scoped strictly to the `Knowledge Hub` application
 * in `MJ: Application Settings`, logging errors or out-of-range values and defaulting to 30 days
 * (Finding 609).
 */
export async function ReadProvisionalReviewWindowDays(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    if (!provider || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY) || !provider.EntityByName?.(APPLICATIONS_ENTITY)) {
        return DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE;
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
        if (!appId) {
            return DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE;
        }
        const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[Name] = '${EscapeSQLString(PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY)}' AND [ApplicationID] = '${EscapeSQLString(appId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE;
        }
        const rawValue = res.Results[0].Value;
        const parsed = Number(rawValue);
        if (
            Number.isFinite(parsed) &&
            parsed >= MIN_PROVISIONAL_REVIEW_WINDOW_DAYS &&
            parsed <= MAX_PROVISIONAL_REVIEW_WINDOW_DAYS
        ) {
            return Math.floor(parsed);
        }
        LogError(
            `CanonProvisionalExpiry: ignoring out-of-range '${PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY}' value '${String(rawValue)}' (must be ${MIN_PROVISIONAL_REVIEW_WINDOW_DAYS}..${MAX_PROVISIONAL_REVIEW_WINDOW_DAYS}); using default ${DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE}.`,
        );
        return DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonProvisionalExpiry.ReadProvisionalReviewWindowDays failed; using default: ${msg}`);
        return DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE;
    }
}

/**
 * Validates a caller-supplied `reviewByDate` string on Provisional settlement (Finding 609):
 * must parse to a valid Date strictly in the future (`> now`) and no more than
 * {@link MAX_PROVISIONAL_REVIEW_WINDOW_DAYS} (365) days ahead.
 */
export function ValidateProvisionalReviewByDate(rawValue: string, now: Date = new Date()): Date {
    const trimmed = rawValue.trim();
    const parsedMs = Date.parse(trimmed);
    if (!trimmed || Number.isNaN(parsedMs)) {
        throw new Error(
            `Invalid reviewByDate '${rawValue}': must be a valid ISO-8601 date strictly in the future and within ${MAX_PROVISIONAL_REVIEW_WINDOW_DAYS} days (D28).`,
        );
    }
    const maxMs = now.getTime() + MAX_PROVISIONAL_REVIEW_WINDOW_DAYS * MILLIS_PER_DAY;
    if (parsedMs <= now.getTime()) {
        throw new Error(
            `Invalid reviewByDate '${trimmed}': must be strictly in the future (after ${now.toISOString()}, D28).`,
        );
    }
    if (parsedMs > maxMs) {
        throw new Error(
            `Invalid reviewByDate '${trimmed}': exceeds maximum Provisional review window of ${MAX_PROVISIONAL_REVIEW_WINDOW_DAYS} days (D28).`,
        );
    }
    return new Date(parsedMs);
}

/**
 * Scans applied Provisional proposals on `graphId` whose `ReviewByDate <= now` and whose target
 * concept or edge is STILL `'Provisional'`, raising an idempotent non-waking ratification review
 * request for each expired item so D28 Provisional windows actively trigger steward ratification
 * (Finding 609).
 */
export async function ProcessExpiredProvisionalProposals(
    graphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: ProcessExpiredProvisionalOptions,
): Promise<ExpiredProvisionalProcessingResult> {
    const trimmedGraphId = (graphId ?? '').trim();
    if (!trimmedGraphId) {
        throw new Error('ProcessExpiredProvisionalProposals requires a non-empty graphId.');
    }
    const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, trimmedGraphId, provider);
    if (!canUse) {
        throw new Error(
            `User '${contextUser.Name || contextUser.ID}' lacks Use permission on graph '${trimmedGraphId}' to process expired Provisional items (A36).`,
        );
    }
    const now = options?.Now ?? new Date();
    const maxRows = Math.max(1, Math.min(500, Math.floor(options?.MaxRows ?? DEFAULT_MAX_EXPIRED_SCAN_ROWS)));
    const rv = RunView.FromMetadataProvider(provider);
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const escapedGraph = EscapeSQLString(trimmedGraphId);

    const propRes = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalEntity,
            'ID' | 'Title' | 'Claim' | 'ReviewByDate' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'
        >
    >(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'Title', 'Claim', 'ReviewByDate', 'AppliedGraphConceptID', 'AppliedGraphEdgeID'],
            ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] = '${escapedGraph}' AND [Status] = 'Applied' AND [ReviewByDate] IS NOT NULL`,
            OrderBy: 'ReviewByDate ASC',
            MaxRows: maxRows,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!propRes.Success) {
        throw new Error(`ProcessExpiredProvisionalProposals failed querying proposals: ${propRes.ErrorMessage ?? 'unknown error'}`);
    }

    const candidates = (propRes.Results ?? []).filter((p) => {
        if (!p.ReviewByDate) return false;
        const reviewMs = p.ReviewByDate instanceof Date ? p.ReviewByDate.getTime() : Date.parse(String(p.ReviewByDate));
        return Number.isFinite(reviewMs) && reviewMs <= now.getTime();
    });
    if (candidates.length === 0) {
        return {
            GraphID: trimmedGraphId,
            CheckedCount: propRes.Results?.length ?? 0,
            ExpiredCount: 0,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: 0,
        };
    }

    const { provisionalConceptIds, provisionalEdgeIds } = await loadStillProvisionalTargets(candidates, contextUser, provider);
    const expiredCandidates = candidates.filter(
        (c) =>
            (c.AppliedGraphConceptID && provisionalConceptIds.Has(c.AppliedGraphConceptID)) ||
            (c.AppliedGraphEdgeID && provisionalEdgeIds.Has(c.AppliedGraphEdgeID)),
    );
    if (expiredCandidates.length === 0) {
        return {
            GraphID: trimmedGraphId,
            CheckedCount: propRes.Results?.length ?? 0,
            ExpiredCount: 0,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: 0,
        };
    }

    const openProblemKeys = await loadOpenExpiryProblemKeys(trimmedGraphId, graphsEntityId, contextUser, provider);
    const sourcesByProposalId = await loadOriginalProposalSources(
        expiredCandidates.map((c) => c.ID),
        contextUser,
        provider,
    );

    const raisedProposalIDs: string[] = [];
    const raisedApprovalRequestIDs: string[] = [];
    let skippedAlreadyOpen = 0;

    for (const item of expiredCandidates) {
        const isConcept = Boolean(item.AppliedGraphConceptID && provisionalConceptIds.Has(item.AppliedGraphConceptID));
        const targetId = isConcept ? item.AppliedGraphConceptID! : item.AppliedGraphEdgeID!;
        const problemKey = `canon:provisional-expiry:${isConcept ? 'concept' : 'edge'}:${NormalizeUUID(targetId)}`;
        if (openProblemKeys.has(problemKey)) {
            skippedAlreadyOpen++;
            continue;
        }
        openProblemKeys.add(problemKey);
        const copiedSources = sourcesByProposalId.Get(item.ID) ?? [];
        const reviewByIso =
            item.ReviewByDate instanceof Date ? item.ReviewByDate.toISOString() : String(item.ReviewByDate);
        const proposalType = isConcept ? 'Revise Concept' : 'Create Graph Edge';
        const recorded = await RecordCanonProposal(
            {
                ProposalType: proposalType,
                SamplerStrategy: 'Usage Retrospective',
                GraphID: trimmedGraphId,
                Title: `Ratify expired Provisional item (${item.Title})`.slice(0, 255),
                Claim: `Provisional review window expired on ${reviewByIso}; steward ratification or retirement required (D28). Original claim: ${item.Claim}`,
                Rationale: `D28 Provisional ReviewByDate (${reviewByIso}) passed while target remained Provisional.`,
                ProblemKey: problemKey,
                AppliedGraphConceptID: isConcept ? targetId : null,
                AppliedGraphEdgeID: isConcept ? null : targetId,
                ProposedPayload: {
                    proposalKind: 'ProvisionalExpiryRatification',
                    graphId: trimmedGraphId,
                    ...(isConcept ? { conceptId: targetId } : { edgeId: targetId }),
                    originProposalId: item.ID,
                    expiredReviewByDate: reviewByIso,
                },
                Sources: copiedSources,
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: proposalType,
                        GraphID: trimmedGraphId,
                        ...(isConcept ? { ConceptID: targetId } : { EdgeID: targetId }),
                    }),
                    RequestForUserID: null,
                },
            },
            contextUser,
            provider,
        );
        raisedProposalIDs.push(recorded.ProposalID);
        if (recorded.ApprovalRequestID) {
            raisedApprovalRequestIDs.push(recorded.ApprovalRequestID);
        }
    }

    return {
        GraphID: trimmedGraphId,
        CheckedCount: propRes.Results?.length ?? 0,
        ExpiredCount: expiredCandidates.length,
        RaisedProposalIDs: raisedProposalIDs,
        RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
        SkippedAlreadyOpenCount: skippedAlreadyOpen,
    };
}

async function loadStillProvisionalTargets(
    candidates: readonly Pick<MJAIAgentLearningCycleProposalEntity, 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'>[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly provisionalConceptIds: UUIDSet; readonly provisionalEdgeIds: UUIDSet }> {
    const rv = RunView.FromMetadataProvider(provider);
    const conceptIds = Array.from(
        new UUIDSet(candidates.map((c) => c.AppliedGraphConceptID).filter((id): id is string => Boolean(id))),
    );
    const edgeIds = Array.from(
        new UUIDSet(candidates.map((c) => c.AppliedGraphEdgeID).filter((id): id is string => Boolean(id))),
    );
    const provisionalConceptIds = new UUIDSet();
    const provisionalEdgeIds = new UUIDSet();

    if (conceptIds.length > 0) {
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Status'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'Status'],
                ExtraFilter: `[ID] IN (${conceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [Status] = 'Provisional'`,
                MaxRows: conceptIds.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (res.Success) {
            for (const row of res.Results ?? []) {
                if (row.ID) provisionalConceptIds.Add(row.ID);
            }
        }
    }

    if (edgeIds.length > 0) {
        const res = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'Status'>>(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['ID', 'Status'],
                ExtraFilter: `[ID] IN (${edgeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [Status] = 'Provisional'`,
                MaxRows: edgeIds.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (res.Success) {
            for (const row of res.Results ?? []) {
                if (row.ID) provisionalEdgeIds.Add(row.ID);
            }
        }
    }

    return { provisionalConceptIds, provisionalEdgeIds };
}

async function loadOpenExpiryProblemKeys(
    graphId: string,
    graphsEntityId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<string>> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ProblemKey'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ProblemKey'],
            ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] = '${EscapeSQLString(graphId)}' AND [Status] IN ('Draft', 'Awaiting Approval') AND [ProblemKey] LIKE 'canon:provisional-expiry:%'`,
            MaxRows: 500,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    const keys = new Set<string>();
    if (res.Success) {
        for (const row of res.Results ?? []) {
            if (row.ProblemKey) keys.add(row.ProblemKey);
        }
    }
    return keys;
}

async function loadOriginalProposalSources(
    proposalIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<CanonProposalSourceInput[]>> {
    const map = new UUIDMap<CanonProposalSourceInput[]>();
    if (proposalIds.length === 0) return map;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'ProposalID'
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceEntityID'
            | 'SourceRecordID'
            | 'Role'
            | 'TrustTierAtSnapshot'
        >
    >(
        {
            EntityName: PROPOSAL_SOURCE_ENTITY,
            Fields: [
                'ProposalID',
                'SourceNoteID',
                'SourceAgentRunID',
                'SourceConversationDetailID',
                'SourceGraphConceptID',
                'SourceGraphEdgeID',
                'SourceEntityID',
                'SourceRecordID',
                'Role',
                'TrustTierAtSnapshot',
            ],
            ExtraFilter: `[ProposalID] IN (${proposalIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            MaxRows: proposalIds.length * 20,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) return map;
    for (const s of res.Results ?? []) {
        const list = map.Get(s.ProposalID) ?? [];
        if (s.SourceEntityID && s.SourceRecordID) {
            list.push({ Kind: 'Record', EntityID: s.SourceEntityID, RecordID: s.SourceRecordID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        } else if (s.SourceGraphConceptID) {
            list.push({ Kind: 'GraphConcept', GraphConceptID: s.SourceGraphConceptID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        } else if (s.SourceGraphEdgeID) {
            list.push({ Kind: 'GraphEdge', GraphEdgeID: s.SourceGraphEdgeID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        } else if (s.SourceNoteID) {
            list.push({ Kind: 'Note', NoteID: s.SourceNoteID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        } else if (s.SourceAgentRunID) {
            list.push({ Kind: 'AgentRun', AgentRunID: s.SourceAgentRunID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        } else if (s.SourceConversationDetailID) {
            list.push({ Kind: 'ConversationDetail', ConversationDetailID: s.SourceConversationDetailID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
        }
        map.Set(s.ProposalID, list);
    }
    return map;
}
