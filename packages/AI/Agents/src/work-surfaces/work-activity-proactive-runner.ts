import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
    DEFAULT_DEDUP_WINDOW_HOURS,
    DEFAULT_PROACTIVE_DELEGATION_POLICY,
    ExtractResearchOpportunities,
    ResolveEffectiveProactiveDelegationPolicy,
    type ProactiveDelegationPolicy,
    type ProactiveOpportunityInput,
    type UserPolicyCeilingSnapshot,
} from './proactive-delegation-policy';
import {
    DefaultProactiveHomeThreadDelivery,
    ExecuteOrProposeDelegation,
    WithUserProactiveDelegationLock,
    type IProactiveHomeThreadDelivery,
} from './proactive-delegation-service';
import type { IProactiveSubAgentRunner } from './proactive-sub-agent-runner';
import {
    DefaultWorkActivityDelegationStore,
    type IProactiveDelegationStateStore,
} from './proactive-delegation-store';
import {
    AnalyzeStrategicDivergence,
    ComputeStrategicDivergenceFingerprint,
    FormatStrategicDivergenceMessage,
    type StrategicDivergenceInput,
} from './strategic-divergence-analyzer';
import { SanitizeWorkSurfaceErrorMessage } from './work-surface-types';

/**
 * Hard safety gate (G3 / SF5): autonomous proactive sub-agent dispatch from observed work
 * surfaces stays hard-off by default until F14 closes. Even if a user policy specifies
 * `AutoWithinBounds`, production runs clamp it to `'Off'` unless explicitly overridden.
 */
export const PROACTIVE_AUTO_MODE_GATED_OFF = true;

/** Optional proactive research delegation & strategic alignment monitoring hooks for `RunWorkActivityAttentionPass`. */
export interface WorkActivityProactiveDelegationOptions {
    /**
     * Explicit opt-in override for isolated test harnesses verifying future F14 `AutoWithinBounds`
     * paths while {@link PROACTIVE_AUTO_MODE_GATED_OFF} keeps production auto-dispatch hard-off (G3).
     */
    AllowAutoDispatchOverride?: boolean;
    /** Resolves the per-user {@link ProactiveDelegationPolicy}; always normalized and intersected with the user's `MJ: AI Agent User Policies` ceiling. */
    PolicyResolver?: (
        ownerUser: UserInfo
    ) => Promise<Partial<ProactiveDelegationPolicy>> | Partial<ProactiveDelegationPolicy>;
    /** Optional resolver for the user's active `MJ: AI Agent User Policies` ceiling snapshot (defaults to `AgentUserPolicyEngine`). */
    UserPolicyCeilingResolver?: (
        ownerUser: UserInfo,
        agentId: string
    ) => Promise<UserPolicyCeilingSnapshot | null> | UserPolicyCeilingSnapshot | null;
    /** Injectable store tracking per-user daily spend, run counts, and deduplication fingerprints. */
    StateStore?: IProactiveDelegationStateStore;
    /** Injectable read-only sub-agent runner for `AutoWithinBounds` dispatches. */
    SubAgentRunner?: IProactiveSubAgentRunner;
    /** Injectable Home Thread delivery adapter for proposals, executive briefs, and strategic divergence alerts. */
    HomeThreadDelivery?: IProactiveHomeThreadDelivery;
    /** Optional provider returning a user's Strategic Plan priorities and recent signals for divergence analysis. */
    StrategicDivergenceInputProvider?: (
        ownerUser: UserInfo,
        now: Date
    ) => Promise<StrategicDivergenceInput | null> | StrategicDivergenceInput | null;
    /** Maximum research opportunities evaluated per user per attention pass (default `5`). */
    MaxOpportunitiesPerUser?: number;
}

/** Counter slice updated by {@link RunProactiveDelegationForUser}. */
export interface ProactiveDelegationCounters {
    ProactiveDelegationsDispatched: number;
    ProactiveDelegationsProposed: number;
    StrategicDivergenceAlertsPosted: number;
    Failures: string[];
}

/**
 * Evaluates extracted research opportunities and Strategic Plan Divergence alerts for a single
 * user during an attention pass, strictly honoring `MJ: AI Agent User Policies` ceilings.
 */
export async function RunProactiveDelegationForUser(params: {
    ownerUser: UserInfo;
    effectiveAgentId: string;
    workActivityEntityId: string;
    defaultWorkSurfaceTypeId: string | null;
    evaluatedActivities: ReadonlyArray<{
        activity: MJWorkActivityEntity;
        surfaceType: MJWorkSurfaceTypeEntity;
    }>;
    proactiveOptions: WorkActivityProactiveDelegationOptions;
    provider?: IMetadataProvider;
    now: Date;
    result: ProactiveDelegationCounters;
}): Promise<void> {
    const {
        ownerUser,
        effectiveAgentId,
        workActivityEntityId,
        defaultWorkSurfaceTypeId,
        evaluatedActivities,
        proactiveOptions,
        provider,
        now,
        result,
    } = params;

    try {
        const rawPolicy = proactiveOptions.PolicyResolver
            ? await proactiveOptions.PolicyResolver(ownerUser)
            : { ...DEFAULT_PROACTIVE_DELEGATION_POLICY };
        let userPolicyCeiling: UserPolicyCeilingSnapshot | null = null;
        if (proactiveOptions.UserPolicyCeilingResolver) {
            userPolicyCeiling = await proactiveOptions.UserPolicyCeilingResolver(
                ownerUser,
                effectiveAgentId
            );
        } else {
            const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                effectiveAgentId,
                ownerUser.ID,
                ownerUser,
                { provider }
            );
            if (lookup.status === 'error') {
                // Fail closed on transient policy lookup errors so Paused/Disabled policies are never relaxed.
                userPolicyCeiling = {
                    Status: 'Paused',
                    CoordinationMode: 'Observer',
                };
            } else {
                userPolicyCeiling = lookup.policy
                    ? {
                          Status: lookup.policy.Status,
                          CoordinationMode: lookup.policy.CoordinationMode,
                      }
                    : null;
            }
        }
        const resolvedPolicy = ResolveEffectiveProactiveDelegationPolicy(userPolicyCeiling, rawPolicy);
        // G3 hard-off default: until F14 closes, AutoWithinBounds is clamped to Off unless explicitly overridden.
        const policy: ProactiveDelegationPolicy =
            PROACTIVE_AUTO_MODE_GATED_OFF &&
            !proactiveOptions.AllowAutoDispatchOverride &&
            resolvedPolicy.mode === 'AutoWithinBounds'
                ? { ...resolvedPolicy, mode: 'Off' }
                : resolvedPolicy;
        const stateStore =
            proactiveOptions.StateStore ??
            new DefaultWorkActivityDelegationStore(provider, defaultWorkSurfaceTypeId);
        const delivery =
            proactiveOptions.HomeThreadDelivery ?? new DefaultProactiveHomeThreadDelivery(provider);

        if (policy.mode !== 'Off' && evaluatedActivities.length > 0) {
            const inputs: ProactiveOpportunityInput[] = [];
            const activityById = new Map<string, MJWorkActivityEntity>();
            for (const { activity, surfaceType } of evaluatedActivities) {
                const combinedText = [activity.SubjectOrTitle, activity.Summary]
                    .filter((part): part is string => Boolean(part && part.trim()))
                    .join('. ');
                if (!combinedText) {
                    continue;
                }
                activityById.set(activity.ID, activity);
                inputs.push({
                    sourceRecordId: activity.ID,
                    sourceEntityId: workActivityEntityId || null,
                    sourceKind: 'WorkActivity',
                    sourceTitle: `${surfaceType.Name}: ${activity.SubjectOrTitle || activity.ActivityKind}`,
                    text: combinedText,
                    occurredAt:
                        activity.OccurredAt instanceof Date
                            ? activity.OccurredAt
                            : new Date(String(activity.OccurredAt)),
                    deepLinkUrl: activity.DeepLinkURL,
                    activityKind: activity.ActivityKind,
                });
            }

            const opportunities = ExtractResearchOpportunities(inputs, {
                maxOpportunities: proactiveOptions.MaxOpportunitiesPerUser ?? 5,
            });
            for (const opportunity of opportunities) {
                const origin = activityById.get(opportunity.sourceRecordId);
                try {
                    const outcome = await ExecuteOrProposeDelegation({
                        ownerUser,
                        agentId: effectiveAgentId,
                        opportunity,
                        policy,
                        stateStore,
                        subAgentRunner: proactiveOptions.SubAgentRunner,
                        homeThreadDelivery: delivery,
                        provider,
                        now,
                        workSurfaceTypeId: origin?.WorkSurfaceTypeID ?? null,
                        activityKind: origin?.ActivityKind,
                    });
                    if (outcome.dispatched) {
                        result.ProactiveDelegationsDispatched++;
                    } else if (outcome.proposed) {
                        result.ProactiveDelegationsProposed++;
                    }
                    if (outcome.errorMessage) {
                        result.Failures.push(
                            SanitizeWorkSurfaceErrorMessage(`ProactiveDelegation: ${outcome.errorMessage}`)
                        );
                    }
                } catch (oppError) {
                    const oppMsg = SanitizeWorkSurfaceErrorMessage(
                        oppError instanceof Error ? oppError.message : String(oppError)
                    );
                    LogError(
                        `Proactive opportunity handling failed (${opportunity.sourceRecordId}): ${oppMsg}`
                    );
                    result.Failures.push(`ProactiveDelegation: ${oppMsg}`);
                }
            }
        }

        if (
            policy.mode !== 'Off' &&
            policy.strategicDivergenceEnabled &&
            proactiveOptions.StrategicDivergenceInputProvider
        ) {
            const divergenceInput = await proactiveOptions.StrategicDivergenceInputProvider(
                ownerUser,
                now
            );
            if (divergenceInput && divergenceInput.priorities.length > 0) {
                const report = AnalyzeStrategicDivergence({ ...divergenceInput, now });
                if (report.overallSeverity === 'Warning' || report.overallSeverity === 'High') {
                    await WithUserProactiveDelegationLock(ownerUser.ID, async () => {
                        const alertFingerprint = ComputeStrategicDivergenceFingerprint(report);
                        const dedupHours = policy.dedupWindowHours ?? DEFAULT_DEDUP_WINDOW_HOURS;
                        const usage = await stateStore.LoadUsageState(
                            ownerUser.ID,
                            now,
                            dedupHours,
                            ownerUser
                        );
                        if (!usage.seenFingerprints.has(alertFingerprint)) {
                            const alertMessage = FormatStrategicDivergenceMessage(report);
                            const postedId = await delivery.PostStrategicDivergenceAlert({
                                ownerUser,
                                agentId: effectiveAgentId,
                                report,
                                message: alertMessage,
                            });
                            if (postedId) {
                                const alertSurfaceId =
                                    evaluatedActivities[0]?.activity.WorkSurfaceTypeID ??
                                    defaultWorkSurfaceTypeId;
                                await stateStore.RecordDelegation({
                                    ownerUserId: ownerUser.ID,
                                    fingerprint: alertFingerprint,
                                    action: 'ProposeToUser',
                                    subAgentName: 'Strategic Divergence Monitor',
                                    sourceTitle: `Strategic Plan Divergence (${report.overallSeverity})`,
                                    sourceKind: 'WorkActivity',
                                    sourceRecordId: alertFingerprint,
                                    sourceEntityId: null,
                                    agentRunId: null,
                                    conversationDetailId: postedId,
                                    actualCostUSD: 0,
                                    occurredAt: now,
                                    workSurfaceTypeId: alertSurfaceId,
                                    activityKind: 'Space Update',
                                });
                                result.StrategicDivergenceAlertsPosted++;
                            }
                        }
                    });
                }
            }
        }
    } catch (error) {
        const msg = SanitizeWorkSurfaceErrorMessage(
            error instanceof Error ? error.message : String(error)
        );
        LogError(`Proactive delegation pass failed: ${msg}`);
        result.Failures.push(`ProactiveDelegation: ${msg}`);
    }
}
