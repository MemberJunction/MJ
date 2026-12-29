/**
 * @fileoverview GraphQL resolver exposing server-authoritative Canon Steward Review Queue
 * loading & grouping (D67 / A53), direct-human-session single-row batch settlement (D67 / A54 / Frozen Test 9),
 * D41 counts-only Fleet View, and D43 interactive pre-delete sole-source checks
 * (Wave 5 Slice 5.4, Findings 598–601, 977, 984, 985, 1013, 1014, 1061, 1081).
 *
 * Why a bespoke GraphQL resolver instead of `BaseRemotableOperation` (`guides/REMOTE_OPERATIONS_GUIDE.md`):
 * `CanonBatchSettleReviewRequests` must explicitly reject API-key authenticated callers (Frozen Test 9)
 * and wrap execution in `ServerOperationScopeManager.Instance.RunInClientCrudBoundary(...)` so each
 * single-row `MJ: AI Agent Requests` save satisfies `MJAIAgentRequestEntityServer`'s direct human
 * client boundary — semantics `ExecuteRemoteOperationResolver` does not provide. All read operations
 * enforce the same `CheckAPIKeyScopeAuthorization('view:run', ...)` checks as `RunViewResolver`.
 *
 * @module @memberjunction/server
 */

import { Resolver, Query, Mutation, Arg, Ctx, ObjectType, InputType, Field, Int, Float } from 'type-graphql';
import { AppContext } from '../types.js';
import { LogError, ServerOperationScopeManager } from '@memberjunction/core';
import {
    RedactUnsettledBlindReviewBrief,
    type MJAIAgentLearningCycleProposalEntity,
    type ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import {
    BatchSettleReviewRequests,
    BuildCanonFleetView,
    CheckDocumentSoleSourceApprovedConcepts,
    LoadAndGroupCanonReviewQueue,
    type CanonReviewQueueItem,
} from '@memberjunction/clustering-engine';
import { SafeJSONParse } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadWriteProvider } from '../util.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';

const VALID_SETTLEMENT_DECISIONS: ReadonlySet<ProposalSettlementDecision> = new Set([
    'Approved',
    'Rejected',
    'Provisional',
]);

const VALID_IMPACT_FILTERS: ReadonlySet<NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']> | 'All'> = new Set([
    'All',
    'Critical',
    'High',
    'Medium',
    'Low',
]);

@InputType()
export class CanonReviewQueueGroupsInput {
    @Field(() => String, { nullable: true })
    GraphID?: string;

    @Field(() => String, { nullable: true })
    ImpactFilter?: string;
}

@ObjectType()
export class CanonReviewQueueGroupsResult {
    @Field(() => Boolean)
    Success!: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => Boolean)
    IsSuggestionOnly!: boolean;

    @Field(() => String)
    GroupingBasis!: string;

    @Field(() => Float)
    EffectiveEpsilon!: number;

    @Field(() => Int)
    EffectiveMinPoints!: number;

    @Field(() => String)
    ItemsJSON!: string;

    @Field(() => String)
    GroupsJSON!: string;
}

@InputType()
export class CanonBatchSettleReviewRequestsInput {
    @Field(() => [String])
    RequestIDs!: string[];

    @Field(() => String)
    Decision!: string;

    @Field(() => String, { nullable: true })
    HumanOverruleReason?: string;

    @Field(() => String, { nullable: true })
    ItemOverruleReasonsJSON?: string;

    @Field(() => String, { nullable: true })
    ExtensionReason?: string;

    @Field(() => String, { nullable: true })
    ResponseText?: string;
}

@ObjectType()
export class CanonBatchSettleReviewRequestsResult {
    @Field(() => Boolean)
    Success!: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => Int)
    TotalRequested!: number;

    @Field(() => Int)
    SucceededCount!: number;

    @Field(() => Int)
    FailedCount!: number;

    @Field(() => Int)
    MaxBatchSize!: number;

    @Field(() => Boolean)
    BatchSizeLimitReached!: boolean;

    @Field(() => String)
    ResultsJSON!: string;
}

@ObjectType()
export class CanonFleetViewGQLResult {
    @Field(() => Boolean)
    Success!: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String)
    FleetViewJSON!: string;
}

@ObjectType()
export class CanonSoleSourceWarningGQLResult {
    @Field(() => Boolean)
    Success!: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => Boolean)
    HasWarnings!: boolean;

    @Field(() => Int)
    UnreadableAffectedConceptCount!: number;

    @Field(() => String, { nullable: true })
    SummaryMessage?: string;

    @Field(() => String)
    AffectedConceptsJSON!: string;
}

/** Projects a server queue item down to only fields rendered by the Explorer review queue UI (Finding 985). */
function projectQueueItemForClient(item: CanonReviewQueueItem): Record<string, unknown> {
    return {
        RequestID: item.RequestID,
        ProposalID: item.ProposalID,
        GraphID: item.GraphID,
        GraphName: item.GraphName ?? null,
        Title: item.Title,
        Claim: item.Claim ?? null,
        Rationale: item.Rationale ?? null,
        ProposalType: item.ProposalType,
        ConceptTypeName: item.ConceptTypeName ?? null,
        DecisionClass: item.DecisionClass ?? null,
        ImpactLevel: item.ImpactLevel,
        ConfidenceScore: item.ConfidenceScore,
        PromotionRoute: item.PromotionRoute ?? null,
        IsProvisional: item.IsProvisional ?? false,
        ReviewByDate: item.ReviewByDate ?? null,
        RequestedAt: item.RequestedAt,
        IsBlindSample: item.IsBlindSample ?? false,
        // Finding 773: ensure CaseFor, CaseAgainst, and Recommendation are absent from queue payload for unsettled blind items.
        ReviewBrief: item.IsBlindSample ? RedactUnsettledBlindReviewBrief(item.ReviewBrief) : (item.ReviewBrief ?? null),
        AIReviewerDecision: item.IsBlindSample ? null : (item.AIReviewerDecision ?? null),
        AIReviewerRationale: item.IsBlindSample ? null : (item.AIReviewerRationale ?? null),
        AIReviewerConfidence: item.IsBlindSample ? null : (item.AIReviewerConfidence ?? null),
        AIReviewerModelID: item.IsBlindSample ? null : (item.AIReviewerModelID ?? null),
        AIReviewState: item.AIReviewState ?? null,
        AIReviewAttemptCount: item.AIReviewAttemptCount ?? 0,
        // Opus R7-L3: Hide internal durable lease markers (`__claim:<token>:<expiry>`) from the Steward UI banner.
        AIReviewLastError:
            typeof item.AIReviewLastError === 'string' && item.AIReviewLastError.trim().startsWith('__claim:')
                ? null
                : (item.AIReviewLastError ?? null),
        OverruleRequiredForDecisions: item.IsBlindSample ? [] : (item.OverruleRequiredForDecisions ?? []),
        CanApprove: item.CanApprove ?? false,
        ProvisionalExtensionsUsed: item.ProvisionalExtensionsUsed ?? null,
        ProvisionalExtensionsRemaining: item.ProvisionalExtensionsRemaining ?? null,
        MaxProvisionalExtensions: item.MaxProvisionalExtensions ?? null,
    };
}

function parseItemOverruleReasons(rawJson: string | undefined): Record<string, string> | undefined {
    if (!rawJson || rawJson.trim().length === 0) return undefined;
    const parsed = SafeJSONParse<Record<string, unknown>>(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.trim().length > 0) {
            out[k] = v.trim();
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

@RefuseScopeLimitedPrincipals()
@Resolver()
export class CanonStewardResolver extends ResolverBase {
    /** Server-side D67 queue loading & wording-based ClusteringEngine grouping (A53 / Findings 598, 977, 980, 985). */
    @Query(() => CanonReviewQueueGroupsResult)
    async CanonReviewQueueGroups(
        @Arg('input', () => CanonReviewQueueGroupsInput, { nullable: true }) input?: CanonReviewQueueGroupsInput,
        @Ctx() context: AppContext = {} as AppContext,
    ): Promise<CanonReviewQueueGroupsResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return this.emptyQueueError('Unable to determine current user');
            }
            // Findings 977 & 1061: enforce API-key view:run scope checks on every entity read by the queue query.
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: AI Agent Requests', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: AI Agent Learning Cycle Proposals', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graphs', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graph Concepts', context.userPayload);

            const rawImpact = input?.ImpactFilter?.trim() || 'All';
            if (!VALID_IMPACT_FILTERS.has(rawImpact as NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']> | 'All')) {
                return this.emptyQueueError(
                    `Unsupported ImpactFilter '${rawImpact}'. Expected All, Critical, High, Medium, or Low.`,
                );
            }
            const impactFilter = rawImpact as NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']> | 'All';
            const provider = GetReadWriteProvider(context.providers);

            const grouped = await LoadAndGroupCanonReviewQueue(currentUser, provider, {
                GraphID: input?.GraphID?.trim() || null,
                ImpactFilter: impactFilter,
            });
            const wireGroups = grouped.Groups.map((g) => ({
                GroupID: g.GroupID,
                ClusterIndex: g.ClusterIndex,
                Label: g.Label,
                Color: g.Color,
                BatchEligible: g.BatchEligible,
                ProposalTypeSummary: g.ProposalTypeSummary,
                HighestImpactLevel: g.HighestImpactLevel,
                // Compact group member references (full items are sent once in ItemsJSON; Finding 985).
                Items: g.Items.map((i) => ({
                    RequestID: i.RequestID,
                    ConceptTypeName: i.ConceptTypeName ?? null,
                })),
            }));
            return {
                Success: true,
                IsSuggestionOnly: grouped.IsSuggestionOnly,
                GroupingBasis: grouped.GroupingBasis,
                EffectiveEpsilon: grouped.EffectiveEpsilon,
                EffectiveMinPoints: grouped.EffectiveMinPoints,
                // fls-guard: projectQueueItemForClient returns only Canon steward queue display fields already filtered by CanUserReadGraph and blind-sample redaction
                ItemsJSON: JSON.stringify(grouped.Items.map(projectQueueItemForClient)),
                GroupsJSON: JSON.stringify(wireGroups),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonReviewQueueGroups failed: ${msg}`);
            return this.emptyQueueError(msg);
        }
    }

    /**
     * Direct-human-session single-row settlement of 1 or N Canon review requests (A54 / Findings 601, 977, 1014, 1061).
     * Explicitly refuses API-key authenticated callers (Frozen Test 9) before entering `RunInClientCrudBoundary`.
     */
    @Mutation(() => CanonBatchSettleReviewRequestsResult)
    async CanonBatchSettleReviewRequests(
        @Arg('input', () => CanonBatchSettleReviewRequestsInput) input: CanonBatchSettleReviewRequestsInput,
        @Ctx() context: AppContext = {} as AppContext,
    ): Promise<CanonBatchSettleReviewRequestsResult> {
        const reqCount = input.RequestIDs?.length ?? 0;
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return this.emptyBatchError('Unable to determine current user', reqCount);
            }
            // Findings 977 & 1061 (Frozen Test 9): direct human steward settlement refuses API-key callers outright.
            if (context.userPayload?.apiKeyHash) {
                return this.emptyBatchError(
                    'CanonBatchSettleReviewRequests requires an interactive human session; API key callers are refused (Frozen Test 9).',
                    reqCount,
                );
            }

            const decision = input.Decision as ProposalSettlementDecision;
            if (!VALID_SETTLEMENT_DECISIONS.has(decision)) {
                return this.emptyBatchError(
                    `Unsupported settlement decision '${input.Decision}'. Expected Approved, Rejected, or Provisional.`,
                    reqCount,
                );
            }
            const provider = GetReadWriteProvider(context.providers);
            const itemOverruleReasons = parseItemOverruleReasons(input.ItemOverruleReasonsJSON);
            const result = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests(input.RequestIDs, decision, currentUser, provider, {
                    HumanOverruleReason: input.HumanOverruleReason ?? null,
                    ItemOverruleReasons: itemOverruleReasons,
                    ExtensionReason: input.ExtensionReason ?? null,
                    ResponseText: input.ResponseText ?? null,
                    ResponseSource: 'Dashboard',
                }),
            );
            return {
                Success: result.FailedCount === 0,
                ErrorMessage:
                    result.FailedCount > 0
                        ? result.Results.filter((r) => !r.Succeeded)
                              .map((r) => r.ErrorMessage || `Failed settling ${r.RequestID}`)
                              .join('; ')
                        : undefined,
                TotalRequested: result.TotalRequested,
                SucceededCount: result.SucceededCount,
                FailedCount: result.FailedCount,
                MaxBatchSize: result.MaxBatchSize,
                BatchSizeLimitReached: result.BatchSizeLimitReached,
                // fls-guard: BatchReviewRequestSettlementItem contains only request IDs, settlement statuses, and error text for the acting steward; no entity field bags are serialized
                ResultsJSON: JSON.stringify(result.Results),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonBatchSettleReviewRequests failed: ${msg}`);
            return this.emptyBatchError(msg, reqCount);
        }
    }

    /** Server-side D41 counts-only Fleet View across graphs readable by the current user (Findings 600 & 977). */
    @Query(() => CanonFleetViewGQLResult)
    async CanonFleetView(@Ctx() context: AppContext = {} as AppContext): Promise<CanonFleetViewGQLResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return { Success: false, ErrorMessage: 'Unable to determine current user', FleetViewJSON: '{}' };
            }
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graphs', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graph Decision Classes', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: AI Agent Learning Cycle Proposals', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: AI Agent Requests', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graph Concepts', context.userPayload);

            const provider = GetReadWriteProvider(context.providers);
            const fleet = await BuildCanonFleetView(currentUser, provider);
            return {
                Success: true,
                FleetViewJSON: JSON.stringify(fleet),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonFleetView failed: ${msg}`);
            return { Success: false, ErrorMessage: msg, FleetViewJSON: '{}' };
        }
    }

    /** Server-side D43 interactive pre-delete sole-source Approved concept check (Findings 599, 977 & 984). */
    @Query(() => CanonSoleSourceWarningGQLResult)
    async CanonCheckDocumentSoleSourceApprovedConcepts(
        @Arg('documentEntityName', () => String) documentEntityName: string,
        @Arg('documentRecordId', () => String) documentRecordId: string,
        @Ctx() context: AppContext = {} as AppContext,
    ): Promise<CanonSoleSourceWarningGQLResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return {
                    Success: false,
                    ErrorMessage: 'Unable to determine current user',
                    HasWarnings: false,
                    UnreadableAffectedConceptCount: 0,
                    AffectedConceptsJSON: '[]',
                };
            }
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graph Concepts', context.userPayload);
            await this.CheckAPIKeyScopeAuthorization('view:run', 'MJ: Graph Edges', context.userPayload);
            if (documentEntityName?.trim()) {
                await this.CheckAPIKeyScopeAuthorization('view:run', documentEntityName.trim(), context.userPayload);
            }

            const provider = GetReadWriteProvider(context.providers);
            const result = await CheckDocumentSoleSourceApprovedConcepts(
                documentRecordId,
                documentEntityName,
                currentUser,
                provider,
            );
            return {
                Success: true,
                HasWarnings: result.HasWarnings,
                UnreadableAffectedConceptCount: result.UnreadableAffectedConceptCount,
                SummaryMessage: result.SummaryMessage ?? undefined,
                AffectedConceptsJSON: JSON.stringify(result.AffectedConcepts),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonCheckDocumentSoleSourceApprovedConcepts failed: ${msg}`);
            return {
                Success: false,
                ErrorMessage: msg,
                HasWarnings: false,
                UnreadableAffectedConceptCount: 0,
                AffectedConceptsJSON: '[]',
            };
        }
    }

    private emptyQueueError(errorMessage: string): CanonReviewQueueGroupsResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            IsSuggestionOnly: true,
            GroupingBasis: 'wording',
            EffectiveEpsilon: 0,
            EffectiveMinPoints: 0,
            ItemsJSON: '[]',
            GroupsJSON: '[]',
        };
    }

    private emptyBatchError(errorMessage: string, reqCount: number): CanonBatchSettleReviewRequestsResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            TotalRequested: reqCount,
            SucceededCount: 0,
            FailedCount: reqCount,
            MaxBatchSize: 0,
            BatchSizeLimitReached: false,
            ResultsJSON: '[]',
        };
    }
}
