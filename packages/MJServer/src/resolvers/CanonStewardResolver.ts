/**
 * @fileoverview GraphQL resolver exposing server-authoritative Canon Steward Review Queue
 * grouping (D67), direct-client-boundary single-row batch settlement, D41 counts-only Fleet View,
 * and D43 interactive pre-delete sole-source checks (Wave 5 Slice 5.4, Findings 598–601).
 *
 * Delegates every operation to the single canonical implementation in `@memberjunction/clustering-engine`
 * (`CanonReviewRequestClusterer`) so browser components never duplicate server logic.
 *
 * @module @memberjunction/server
 */

import { Resolver, Query, Mutation, Arg, Ctx, ObjectType, InputType, Field, Int } from 'type-graphql';
import { AppContext } from '../types.js';
import { IMetadataProvider, LogError, ServerOperationScopeManager } from '@memberjunction/core';
import type {
    MJAIAgentLearningCycleProposalEntity,
    ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import {
    BatchSettleReviewRequests,
    BuildCanonFleetView,
    CheckDocumentSoleSourceApprovedConcepts,
    LoadAndGroupCanonReviewQueue,
} from '@memberjunction/clustering-engine';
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

    @Field(() => String, { nullable: true })
    SummaryMessage?: string;

    @Field(() => String)
    AffectedConceptsJSON!: string;
}

@RefuseScopeLimitedPrincipals()
@Resolver()
export class CanonStewardResolver extends ResolverBase {
    /** Server-side D67 ClusteringEngine grouping over pending Canon review queue requests. */
    @Query(() => CanonReviewQueueGroupsResult)
    async CanonReviewQueueGroups(
        @Arg('input', () => CanonReviewQueueGroupsInput, { nullable: true }) input?: CanonReviewQueueGroupsInput,
        @Ctx() context: AppContext = {} as AppContext,
    ): Promise<CanonReviewQueueGroupsResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return { Success: false, ErrorMessage: 'Unable to determine current user', IsSuggestionOnly: true, GroupsJSON: '[]' };
            }
            const provider = GetReadWriteProvider(context.providers) as unknown as IMetadataProvider;
            const rawImpact = input?.ImpactFilter?.trim() || 'All';
            const impactFilter = VALID_IMPACT_FILTERS.has(rawImpact as NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']> | 'All')
                ? (rawImpact as NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']> | 'All')
                : 'All';

            const grouped = await LoadAndGroupCanonReviewQueue(currentUser, provider, {
                GraphID: input?.GraphID?.trim() || null,
                ImpactFilter: impactFilter,
            });
            return {
                Success: true,
                IsSuggestionOnly: grouped.IsSuggestionOnly,
                GroupsJSON: JSON.stringify(grouped.Groups),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonReviewQueueGroups failed: ${msg}`);
            return { Success: false, ErrorMessage: msg, IsSuggestionOnly: true, GroupsJSON: '[]' };
        }
    }

    /**
     * Direct-human-client single-row batch settlement of N similar Canon review requests (Finding 601).
     * Runs inside `RunInClientCrudBoundary` so every `MJ: AI Agent Requests` save passes
     * `MJAIAgentRequestEntityServer`'s direct human client boundary and persists singly.
     */
    @Mutation(() => CanonBatchSettleReviewRequestsResult)
    async CanonBatchSettleReviewRequests(
        @Arg('input', () => CanonBatchSettleReviewRequestsInput) input: CanonBatchSettleReviewRequestsInput,
        @Ctx() context: AppContext = {} as AppContext,
    ): Promise<CanonBatchSettleReviewRequestsResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return {
                    Success: false,
                    ErrorMessage: 'Unable to determine current user',
                    TotalRequested: 0,
                    SucceededCount: 0,
                    FailedCount: 0,
                    ResultsJSON: '[]',
                };
            }
            const decision = input.Decision as ProposalSettlementDecision;
            if (!VALID_SETTLEMENT_DECISIONS.has(decision)) {
                return {
                    Success: false,
                    ErrorMessage: `Unsupported settlement decision '${input.Decision}'. Expected Approved, Rejected, or Provisional.`,
                    TotalRequested: 0,
                    SucceededCount: 0,
                    FailedCount: 0,
                    ResultsJSON: '[]',
                };
            }
            const provider = GetReadWriteProvider(context.providers) as unknown as IMetadataProvider;
            const result = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                BatchSettleReviewRequests(input.RequestIDs, decision, currentUser, provider, {
                    HumanOverruleReason: input.HumanOverruleReason ?? null,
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
                // fls-guard: BatchReviewRequestSettlementItem contains only request IDs, settlement statuses, and error text for the acting steward; no entity field bags are serialized
                ResultsJSON: JSON.stringify(result.Results),
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`CanonBatchSettleReviewRequests failed: ${msg}`);
            return {
                Success: false,
                ErrorMessage: msg,
                TotalRequested: input.RequestIDs?.length ?? 0,
                SucceededCount: 0,
                FailedCount: input.RequestIDs?.length ?? 0,
                ResultsJSON: '[]',
            };
        }
    }

    /** Server-side D41 counts-only Fleet View across graphs readable by the current user (Finding 600). */
    @Query(() => CanonFleetViewGQLResult)
    async CanonFleetView(@Ctx() context: AppContext = {} as AppContext): Promise<CanonFleetViewGQLResult> {
        try {
            const currentUser = this.GetUserFromPayload(context.userPayload);
            if (!currentUser) {
                return { Success: false, ErrorMessage: 'Unable to determine current user', FleetViewJSON: '{}' };
            }
            const provider = GetReadWriteProvider(context.providers) as unknown as IMetadataProvider;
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

    /** Server-side D43 interactive pre-delete sole-source Approved concept check (Finding 599). */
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
                    AffectedConceptsJSON: '[]',
                };
            }
            const provider = GetReadWriteProvider(context.providers) as unknown as IMetadataProvider;
            const result = await CheckDocumentSoleSourceApprovedConcepts(
                documentRecordId,
                documentEntityName,
                currentUser,
                provider,
            );
            return {
                Success: true,
                HasWarnings: result.HasWarnings,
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
                AffectedConceptsJSON: '[]',
            };
        }
    }
}
