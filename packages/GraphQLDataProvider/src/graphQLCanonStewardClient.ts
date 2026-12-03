/**
 * @fileoverview Typed GraphQL client for Canon Steward Review Queue loading & grouping (D67 / A53),
 * direct-human-session single-row settlement (D67 / A54 / 1014), D41 counts-only Fleet View,
 * and D43 interactive pre-delete sole-source checks (Wave 5 Slice 5.4, Findings 598–601, 977–985).
 *
 * Calls `CanonStewardResolver` on MJServer so Explorer UI components stay thin and never
 * duplicate server queue loading, clustering, fleet aggregation, or sole-source evaluation logic.
 *
 * @module @memberjunction/graphql-dataprovider
 */

import { type IMetadataProvider, LogError } from '@memberjunction/core';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import { gql } from 'graphql-request';
import { GraphQLDataProvider } from './graphQLDataProvider';

export interface CanonReviewQueueItemWire {
    readonly RequestID: string;
    readonly ProposalID: string;
    readonly GraphID: string | null;
    readonly GraphName?: string | null;
    readonly Title: string;
    readonly Claim?: string | null;
    readonly Rationale?: string | null;
    readonly ProposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'];
    readonly ConceptTypeName?: string | null;
    readonly DecisionClass?: string | null;
    readonly ImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
    readonly ConfidenceScore: MJAIAgentLearningCycleProposalEntity['ConfidenceScore'];
    readonly PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'];
    readonly IsProvisional?: boolean;
    readonly ReviewByDate?: string | Date | null;
    readonly RequestedAt: string | Date;
    readonly IsBlindSample?: boolean;
    readonly ReviewBrief?: string | null;
    readonly AIReviewerDecision?: MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
    readonly AIReviewerRationale?: string | null;
    readonly AIReviewerConfidence?: number | null;
    readonly AIReviewerModelID?: string | null;
    readonly AIReviewState?: MJAIAgentLearningCycleProposalEntity['AIReviewState'];
    readonly AIReviewAttemptCount?: number | null;
    readonly AIReviewLastError?: string | null;
    readonly OverruleRequiredForDecisions?: ProposalSettlementDecision[];
    readonly CanApprove?: boolean;
    readonly ProvisionalExtensionsUsed?: number | null;
    readonly ProvisionalExtensionsRemaining?: number | null;
    readonly MaxProvisionalExtensions?: number | null;
}

export interface CanonReviewQueueGroupMemberRefWire {
    readonly RequestID: string;
    readonly ConceptTypeName?: string | null;
}

export interface CanonReviewQueueGroupWire {
    readonly GroupID: string;
    readonly ClusterIndex: number;
    readonly Label: string;
    readonly Color: string;
    readonly Items: CanonReviewQueueGroupMemberRefWire[];
    readonly BatchEligible: boolean;
    readonly ProposalTypeSummary: string;
    readonly HighestImpactLevel: MJAIAgentLearningCycleProposalEntity['ImpactLevel'];
}

export interface CanonReviewQueueGroupsClientResult {
    readonly Success: boolean;
    readonly ErrorMessage?: string;
    readonly IsSuggestionOnly: boolean;
    readonly GroupingBasis: string;
    readonly EffectiveEpsilon: number;
    readonly EffectiveMinPoints: number;
    readonly Items: CanonReviewQueueItemWire[];
    readonly Groups: CanonReviewQueueGroupWire[];
}

export interface CanonBatchSettleItemWire {
    readonly RequestID: string;
    readonly Succeeded: boolean;
    readonly ErrorMessage: string | null;
    readonly RecordedStatus: MJAIAgentRequestEntity['Status'] | null;
}

export interface CanonBatchSettleClientResult {
    readonly Success: boolean;
    readonly ErrorMessage?: string;
    readonly TotalRequested: number;
    readonly SucceededCount: number;
    readonly FailedCount: number;
    readonly MaxBatchSize: number;
    readonly BatchSizeLimitReached: boolean;
    readonly Results: CanonBatchSettleItemWire[];
}

export interface CanonFleetOverruleReasonCountWire {
    readonly Category: string;
    readonly Count: number;
}

export interface CanonFleetDecisionClassRowWire {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly DecisionClassID: string | null;
    readonly DecisionClass: string;
    readonly Mode: MJGraphDecisionClassEntity['Mode'];
    readonly LastChangedByUserID: string | null;
    readonly LastChangedByUser: string | null;
    readonly LastChangedAt: string | Date | null;
    readonly DecisionCount: number;
    readonly BlindDecisionCount: number;
    readonly AgreedWithAICount: number;
    readonly OverruledAICount: number;
    readonly AgreementRate: number | null;
    readonly OverallAgreedWithAICount: number;
    readonly OverallOverruledAICount: number;
    readonly OverallAgreementRate: number | null;
    readonly OverruleReasonCounts: CanonFleetOverruleReasonCountWire[];
    readonly AutonomySuggestion: boolean;
    readonly AutonomySuggestionNote: string | null;
}

export interface CanonFleetGraphSummaryWire {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly GraphType: string;
    readonly IsCanon: boolean;
    readonly CanApprove: boolean;
    readonly HistoryTruncated: boolean;
    readonly TotalDecisions: number;
    readonly Classes: CanonFleetDecisionClassRowWire[];
}

export interface CanonFleetAutonomyThresholdsWire {
    readonly MinDecisionCount: number;
    readonly MinAgreementRate: number;
}

export interface CanonFleetViewPayloadWire {
    readonly ViewerUserID: string;
    readonly GeneratedAt: string | Date;
    readonly HistoryLimitPerGraph: number;
    readonly HistoryTruncated: boolean;
    readonly TruncatedGraphNames: string[];
    readonly AutonomySuggestionThresholds?: CanonFleetAutonomyThresholdsWire;
    readonly Graphs: CanonFleetGraphSummaryWire[];
    readonly Rows: CanonFleetDecisionClassRowWire[];
}

export interface CanonFleetViewClientResult {
    readonly Success: boolean;
    readonly ErrorMessage?: string;
    readonly FleetView: CanonFleetViewPayloadWire | null;
}

export interface CanonSoleSourceConceptWarningWire {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
    readonly WarningMessage: string;
}

export interface CanonSoleSourceWarningClientResult {
    readonly Success: boolean;
    readonly ErrorMessage?: string;
    readonly HasWarnings: boolean;
    readonly UnreadableAffectedConceptCount: number;
    readonly SummaryMessage: string | null;
    readonly AffectedConcepts: CanonSoleSourceConceptWarningWire[];
}

const CANON_REVIEW_QUEUE_GROUPS_QUERY = gql`
    query CanonReviewQueueGroups($input: CanonReviewQueueGroupsInput) {
        CanonReviewQueueGroups(input: $input) {
            Success
            ErrorMessage
            IsSuggestionOnly
            GroupingBasis
            EffectiveEpsilon
            EffectiveMinPoints
            ItemsJSON
            GroupsJSON
        }
    }
`;

const CANON_BATCH_SETTLE_MUTATION = gql`
    mutation CanonBatchSettleReviewRequests($input: CanonBatchSettleReviewRequestsInput!) {
        CanonBatchSettleReviewRequests(input: $input) {
            Success
            ErrorMessage
            TotalRequested
            SucceededCount
            FailedCount
            MaxBatchSize
            BatchSizeLimitReached
            ResultsJSON
        }
    }
`;

const CANON_FLEET_VIEW_QUERY = gql`
    query CanonFleetView {
        CanonFleetView {
            Success
            ErrorMessage
            FleetViewJSON
        }
    }
`;

const CANON_SOLE_SOURCE_WARNING_QUERY = gql`
    query CanonCheckDocumentSoleSourceApprovedConcepts($documentEntityName: String!, $documentRecordId: String!) {
        CanonCheckDocumentSoleSourceApprovedConcepts(
            documentEntityName: $documentEntityName
            documentRecordId: $documentRecordId
        ) {
            Success
            ErrorMessage
            HasWarnings
            UnreadableAffectedConceptCount
            SummaryMessage
            AffectedConceptsJSON
        }
    }
`;

/** GraphQL transport client for server-authoritative Canon Steward operations (Wave 5 Slice 5.4). */
export class GraphQLCanonStewardClient {
    constructor(private readonly provider: GraphQLDataProvider) {}

    public async GetReviewQueueGroups(input?: {
        readonly GraphID?: string | null;
        readonly ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All';
    }): Promise<CanonReviewQueueGroupsClientResult> {
        try {
            const raw = await this.provider.ExecuteGQL(CANON_REVIEW_QUEUE_GROUPS_QUERY, {
                input: {
                    GraphID: input?.GraphID ?? undefined,
                    ImpactFilter: input?.ImpactFilter ?? 'All',
                },
            }) as {
                CanonReviewQueueGroups?: {
                    Success: boolean;
                    ErrorMessage?: string;
                    IsSuggestionOnly: boolean;
                    GroupingBasis: string;
                    EffectiveEpsilon: number;
                    EffectiveMinPoints: number;
                    ItemsJSON: string;
                    GroupsJSON: string;
                };
            };
            const payload = raw?.CanonReviewQueueGroups;
            if (!payload) {
                return this.emptyQueueResult('Empty CanonReviewQueueGroups response from server.');
            }
            const items = SafeJSONParse<CanonReviewQueueItemWire[]>(payload.ItemsJSON) ?? [];
            const groups = SafeJSONParse<CanonReviewQueueGroupWire[]>(payload.GroupsJSON) ?? [];
            return {
                Success: payload.Success,
                ErrorMessage: payload.ErrorMessage,
                IsSuggestionOnly: payload.IsSuggestionOnly,
                GroupingBasis: payload.GroupingBasis || 'wording',
                EffectiveEpsilon: payload.EffectiveEpsilon ?? 0,
                EffectiveMinPoints: payload.EffectiveMinPoints ?? 0,
                Items: Array.isArray(items) ? items : [],
                Groups: Array.isArray(groups) ? groups : [],
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphQLCanonStewardClient.GetReviewQueueGroups failed: ${msg}`);
            return this.emptyQueueResult(msg);
        }
    }

    public async BatchSettleReviewRequests(input: {
        readonly RequestIDs: readonly string[];
        readonly Decision: ProposalSettlementDecision;
        readonly HumanOverruleReason?: string | null;
        readonly ItemOverruleReasons?: Readonly<Record<string, string>>;
        readonly ExtensionReason?: string | null;
        readonly ResponseText?: string | null;
    }): Promise<CanonBatchSettleClientResult> {
        try {
            const hasItemReasons = input.ItemOverruleReasons && Object.keys(input.ItemOverruleReasons).length > 0;
            const raw = await this.provider.ExecuteGQL(CANON_BATCH_SETTLE_MUTATION, {
                input: {
                    RequestIDs: [...input.RequestIDs],
                    Decision: input.Decision,
                    HumanOverruleReason: input.HumanOverruleReason ?? undefined,
                    ItemOverruleReasonsJSON: hasItemReasons ? JSON.stringify(input.ItemOverruleReasons) : undefined,
                    ExtensionReason: input.ExtensionReason ?? undefined,
                    ResponseText: input.ResponseText ?? undefined,
                },
            }) as {
                CanonBatchSettleReviewRequests?: {
                    Success: boolean;
                    ErrorMessage?: string;
                    TotalRequested: number;
                    SucceededCount: number;
                    FailedCount: number;
                    MaxBatchSize: number;
                    BatchSizeLimitReached: boolean;
                    ResultsJSON: string;
                };
            };
            const payload = raw?.CanonBatchSettleReviewRequests;
            if (!payload) {
                return this.emptyBatchResult('Empty CanonBatchSettleReviewRequests response from server.', input.RequestIDs.length);
            }
            const results = SafeJSONParse<CanonBatchSettleItemWire[]>(payload.ResultsJSON) ?? [];
            return {
                Success: payload.Success,
                ErrorMessage: payload.ErrorMessage,
                TotalRequested: payload.TotalRequested,
                SucceededCount: payload.SucceededCount,
                FailedCount: payload.FailedCount,
                MaxBatchSize: payload.MaxBatchSize ?? 0,
                BatchSizeLimitReached: payload.BatchSizeLimitReached ?? false,
                Results: Array.isArray(results) ? results : [],
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphQLCanonStewardClient.BatchSettleReviewRequests failed: ${msg}`);
            return this.emptyBatchResult(msg, input.RequestIDs.length);
        }
    }

    public async GetCanonFleetView(): Promise<CanonFleetViewClientResult> {
        try {
            const raw = await this.provider.ExecuteGQL(CANON_FLEET_VIEW_QUERY, {}) as {
                CanonFleetView?: {
                    Success: boolean;
                    ErrorMessage?: string;
                    FleetViewJSON: string;
                };
            };
            const payload = raw?.CanonFleetView;
            if (!payload) {
                return { Success: false, ErrorMessage: 'Empty CanonFleetView response from server.', FleetView: null };
            }
            const parsed = payload.Success ? SafeJSONParse<CanonFleetViewPayloadWire>(payload.FleetViewJSON) : null;
            return {
                Success: payload.Success,
                ErrorMessage: payload.ErrorMessage,
                FleetView: parsed ?? null,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphQLCanonStewardClient.GetCanonFleetView failed: ${msg}`);
            return { Success: false, ErrorMessage: msg, FleetView: null };
        }
    }

    public async CheckDocumentSoleSourceApprovedConcepts(
        documentEntityName: string,
        documentRecordId: string,
    ): Promise<CanonSoleSourceWarningClientResult> {
        try {
            const raw = await this.provider.ExecuteGQL(CANON_SOLE_SOURCE_WARNING_QUERY, {
                documentEntityName,
                documentRecordId,
            }) as {
                CanonCheckDocumentSoleSourceApprovedConcepts?: {
                    Success: boolean;
                    ErrorMessage?: string;
                    HasWarnings: boolean;
                    UnreadableAffectedConceptCount: number;
                    SummaryMessage?: string;
                    AffectedConceptsJSON: string;
                };
            };
            const payload = raw?.CanonCheckDocumentSoleSourceApprovedConcepts;
            if (!payload) {
                return {
                    Success: false,
                    ErrorMessage: 'Empty CanonCheckDocumentSoleSourceApprovedConcepts response from server.',
                    HasWarnings: false,
                    UnreadableAffectedConceptCount: 0,
                    SummaryMessage: null,
                    AffectedConcepts: [],
                };
            }
            const affected = SafeJSONParse<CanonSoleSourceConceptWarningWire[]>(payload.AffectedConceptsJSON) ?? [];
            return {
                Success: payload.Success,
                ErrorMessage: payload.ErrorMessage,
                HasWarnings: payload.HasWarnings,
                UnreadableAffectedConceptCount: payload.UnreadableAffectedConceptCount ?? 0,
                SummaryMessage: payload.SummaryMessage ?? null,
                AffectedConcepts: Array.isArray(affected) ? affected : [],
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphQLCanonStewardClient.CheckDocumentSoleSourceApprovedConcepts failed: ${msg}`);
            return {
                Success: false,
                ErrorMessage: msg,
                HasWarnings: false,
                UnreadableAffectedConceptCount: 0,
                SummaryMessage: null,
                AffectedConcepts: [],
            };
        }
    }

    private emptyQueueResult(errorMessage: string): CanonReviewQueueGroupsClientResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            IsSuggestionOnly: true,
            GroupingBasis: 'wording',
            EffectiveEpsilon: 0,
            EffectiveMinPoints: 0,
            Items: [],
            Groups: [],
        };
    }

    private emptyBatchResult(errorMessage: string, reqCount: number): CanonBatchSettleClientResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            TotalRequested: reqCount,
            SucceededCount: 0,
            FailedCount: reqCount,
            MaxBatchSize: 0,
            BatchSizeLimitReached: false,
            Results: [],
        };
    }
}

/**
 * Single canonical client wrapper for invoking the server D43 interactive pre-delete sole-source
 * check across entity forms, source management tabs, and `<app-kh-canon-delete-warning>`
 * (Findings 599, 984, 1012 & 1085). Logs every transport/provider/server failure via `LogError`
 * and returns a structured `{ Success: false, ErrorMessage }` result so UI callers always disclose
 * unavailability rather than swallowing errors.
 */
export async function CheckCanonDocumentSoleSourceWithLogging(params: {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Provider: IMetadataProvider | null | undefined;
    readonly CheckHandler?: ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>) | null;
}): Promise<CanonSoleSourceWarningClientResult> {
    let result: CanonSoleSourceWarningClientResult;
    try {
        if (params.CheckHandler) {
            result = await params.CheckHandler(params.EntityName, params.RecordID);
        } else {
            const candidate = params.Provider;
            if (!candidate || !('ExecuteGQL' in candidate) || typeof (candidate as GraphQLDataProvider).ExecuteGQL !== 'function') {
                result = {
                    Success: false,
                    ErrorMessage: 'GraphQL provider is unavailable to run the Canon sole-source provenance check.',
                    HasWarnings: false,
                    UnreadableAffectedConceptCount: 0,
                    SummaryMessage: null,
                    AffectedConcepts: [],
                };
            } else {
                const client = new GraphQLCanonStewardClient(candidate as GraphQLDataProvider);
                result = await client.CheckDocumentSoleSourceApprovedConcepts(params.EntityName, params.RecordID);
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result = {
            Success: false,
            ErrorMessage: msg,
            HasWarnings: false,
            UnreadableAffectedConceptCount: 0,
            SummaryMessage: null,
            AffectedConcepts: [],
        };
    }

    if (!result.Success) {
        const errorText = result.ErrorMessage || 'Unknown error running Canon sole-source check.';
        LogError(`D43 pre-delete check failed for ${params.EntityName} (${params.RecordID}): ${errorText}`);
        return {
            Success: false,
            ErrorMessage: errorText,
            HasWarnings: false,
            UnreadableAffectedConceptCount: 0,
            SummaryMessage: null,
            AffectedConcepts: [],
        };
    }
    return result;
}
