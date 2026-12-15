/**
 * @fileoverview Policy-gated proactive owner SMS escalation dispatcher, Home Thread brief mirror,
 * and attention-pass runner for Chief of Staff compound unread-signal escalations.
 *
 * Re-exports the companion policy (`./compound-signal-policy`) and evaluator
 * (`./compound-signal-evaluator`) modules so consumers importing from
 * `./compound-signal-escalation` or `@memberjunction/ai-agents` retain a single entry point.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    MJConversationDetailEntityExtended,
    type MJWorkActivityEntity,
    type MJWorkSurfaceTypeEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { ResolveOrCreateHomeConversation } from '../HomeConversationService';
import type { UserPolicyCeilingSnapshot } from './proactive-delegation-policy';
import { WithUserProactiveDelegationLock } from './proactive-delegation-service';
import {
    DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY,
    IsWithinQuietHours,
    MAX_PROACTIVE_SMS_BODY_LENGTH,
    NormalizeProactiveSmsEscalationPolicy,
    ResolveEffectiveProactiveSmsEscalationPolicy,
    type CompoundEscalationAssessment,
    type CompoundSignalItem,
    type CompoundSignalLlmSynthesizer,
    type ProactiveSmsEscalationPolicy,
} from './compound-signal-policy';
import {
    EvaluateCompoundUnreadSignals,
    SanitizeCompoundSignalText,
    TruncateCompoundText,
} from './compound-signal-evaluator';
import { FormatUtcDateKey } from './work-surface-types';

export * from './compound-signal-policy';
export * from './compound-signal-evaluator';

// =============================================================================
// Proactive SMS Delivery & Policy-Gated Dispatcher
// =============================================================================

/** Outcome returned by {@link IProactiveSmsEscalationDelivery.SendOwnerSmsAlert}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveSmsAlertSendResult {
    sent: boolean;
    externalMessageId?: string | null;
    errorMessage?: string;
}

/** Injectable delivery adapter for sending proactive owner SMS alerts and mirroring briefs to the Home Thread. */
export interface IProactiveSmsEscalationDelivery {
    SendOwnerSmsAlert(params: {
        ownerUser: UserInfo;
        agentId: string;
        assessment: CompoundEscalationAssessment;
        smsBody: string;
        now: Date;
    }): Promise<ProactiveSmsAlertSendResult>;
    PostHomeThreadCompoundBrief(params: {
        ownerUser: UserInfo;
        agentId: string;
        assessment: CompoundEscalationAssessment;
        markdownBrief: string;
        sourceTypeId: string;
        smsSourceTypeId: string;
        smsDispatched: boolean;
        now: Date;
    }): Promise<string | null>;
}

/** Rolling per-user daily SMS count and recent deduplication fingerprint snapshot. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveSmsEscalationUsageState {
    /** UTC calendar date key (`YYYY-MM-DD`) corresponding to `smsSentToday`. */
    dateKey: string;
    /** Number of proactive compound SMS alerts already sent on `dateKey`. */
    smsSentToday: number;
    /**
     * Fingerprints already dispatched within `dedupWindowHours`:
     * - `ReadonlySet<string>`: treats any contained fingerprint as active within the dedup window.
     * - `ReadonlyMap<string, Date>`: checks whether `now - dispatchedAt < dedupWindowHours`.
     */
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>;
}

/** Machine-readable dispatch status returned by {@link DispatchProactiveSmsEscalation}. */
export type CompoundSmsDispatchStatus =
    | 'Sent'
    | 'SkippedPolicyDisabled'
    | 'SkippedPolicyCeiling'
    | 'SkippedNotEscalatable'
    | 'DeferredQuietHours'
    | 'SkippedDailyCap'
    | 'SkippedDuplicate'
    | 'DeliveryFailed';

/** Options accepted by {@link DispatchProactiveSmsEscalation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface DispatchProactiveSmsEscalationOptions {
    ownerUser: UserInfo;
    agentId: string;
    assessment: CompoundEscalationAssessment;
    policy: Partial<ProactiveSmsEscalationPolicy> | ProactiveSmsEscalationPolicy;
    /** Optional user-policy ceiling snapshot; when supplied, intersected fail-closed (`Status === 'Active'` and `smsChannelEnabled === true`). */
    userPolicyCeiling?: UserPolicyCeilingSnapshot | null;
    usageState: ProactiveSmsEscalationUsageState;
    delivery: IProactiveSmsEscalationDelivery;
    now?: Date;
    /** Optional callback invoked after successful dispatch so callers can persist fingerprint & SMS count. */
    onRecordDispatch?: (record: {
        fingerprint: string;
        smsSent: boolean;
        homeThreadDetailId: string | null;
        dispatchedAt: Date;
    }) => Promise<void> | void;
}

/** Result returned by {@link DispatchProactiveSmsEscalation}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface DispatchProactiveSmsEscalationResult {
    status: CompoundSmsDispatchStatus;
    smsSent: boolean;
    homeThreadPosted: boolean;
    homeThreadDetailId: string | null;
    externalSmsId: string | null;
    reason: string;
    fingerprint: string;
    provenance: {
        homeThreadSourceTypeId: string;
        smsSourceTypeId: string;
    };
}

function isFingerprintDateMap(
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>
): seenFingerprints is ReadonlyMap<string, Date> {
    return typeof (seenFingerprints as ReadonlyMap<string, Date>).get === 'function';
}

function isFingerprintInDedupWindow(
    seenFingerprints: ReadonlySet<string> | ReadonlyMap<string, Date>,
    fingerprint: string,
    now: Date,
    dedupWindowHours: number
): boolean {
    if (isFingerprintDateMap(seenFingerprints)) {
        const seenAt = seenFingerprints.get(fingerprint);
        if (!seenAt || !(seenAt instanceof Date) || !Number.isFinite(seenAt.getTime())) {
            return false;
        }
        const elapsedMs = now.getTime() - seenAt.getTime();
        return elapsedMs >= 0 && elapsedMs < dedupWindowHours * 60 * 60 * 1000;
    }
    return seenFingerprints.has(fingerprint);
}

/**
 * Policy-gated dispatcher for a {@link CompoundEscalationAssessment}.
 *
 * Fail-closed gate sequence:
 * 1. Policy & `UserPolicyCeilingSnapshot` check (`enabled`, `Status === 'Active'`, `smsChannelEnabled === true`).
 * 2. Assessment `shouldEscalate === true` check.
 * 3. SHA-256 fingerprint deduplication within `dedupWindowHours`.
 * 4. Rolling UTC-day SMS cap (`maxSmsPerDay`).
 * 5. Timezone-aware quiet-hours deferral (`quietHoursStart` → `quietHoursEnd`) unless
 *    `overrideQuietHoursForCritical === true` and `severity === 'Critical'`.
 * 6. Outbound SMS dispatch (`SendOwnerSmsAlert`, strictly <= 300 chars) + Home Thread brief mirror
 *    (`PostHomeThreadCompoundBrief`) stamped with `OBSERVED_WORK_ACTIVITY` / `SMS` provenance.
 */
export async function DispatchProactiveSmsEscalation(
    options: DispatchProactiveSmsEscalationOptions
): Promise<DispatchProactiveSmsEscalationResult> {
    const now = options.now ?? new Date();
    const provenance = {
        homeThreadSourceTypeId: OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
        smsSourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
    };

    const normalizedRaw = NormalizeProactiveSmsEscalationPolicy(options.policy);
    const hasCeilingArg = options.userPolicyCeiling !== undefined;
    const effectivePolicy = hasCeilingArg
        ? ResolveEffectiveProactiveSmsEscalationPolicy(options.userPolicyCeiling, normalizedRaw)
        : normalizedRaw;

    if (!normalizedRaw.enabled) {
        return {
            status: 'SkippedPolicyDisabled',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: 'Proactive SMS escalation is disabled in policy (opt-in required).',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (!effectivePolicy.enabled) {
        return {
            status: 'SkippedPolicyCeiling',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: 'User policy ceiling blocked proactive SMS escalation (policy inactive or verified SMS channel disabled).',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (!options.assessment.shouldEscalate) {
        return {
            status: 'SkippedNotEscalatable',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: options.assessment.reason || 'Assessment did not meet compound escalation threshold.',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    if (
        isFingerprintInDedupWindow(
            options.usageState.seenFingerprints,
            options.assessment.fingerprint,
            now,
            effectivePolicy.dedupWindowHours
        )
    ) {
        return {
            status: 'SkippedDuplicate',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Cluster fingerprint already escalated within the ${effectivePolicy.dedupWindowHours}h deduplication window.`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const todayKey = FormatUtcDateKey(now);
    const sentToday =
        options.usageState.dateKey === todayKey && Number.isFinite(options.usageState.smsSentToday)
            ? Math.max(0, Math.floor(options.usageState.smsSentToday))
            : 0;
    if (sentToday >= effectivePolicy.maxSmsPerDay) {
        return {
            status: 'SkippedDailyCap',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Daily proactive SMS cap (${effectivePolicy.maxSmsPerDay}) reached for ${todayKey}.`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const inQuietHours = IsWithinQuietHours(
        now,
        effectivePolicy.quietHoursStart,
        effectivePolicy.quietHoursEnd,
        effectivePolicy.timezone
    );
    const canBypassQuietHours =
        effectivePolicy.overrideQuietHoursForCritical && options.assessment.severity === 'Critical';
    if (inQuietHours && !canBypassQuietHours) {
        return {
            status: 'DeferredQuietHours',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: null,
            reason: `Deferred during quiet hours (${effectivePolicy.quietHoursStart}–${effectivePolicy.quietHoursEnd} ${effectivePolicy.timezone}).`,
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const safeSmsBody = TruncateCompoundText(
        SanitizeCompoundSignalText(options.assessment.smsBody),
        MAX_PROACTIVE_SMS_BODY_LENGTH
    );

    const smsResult = await options.delivery.SendOwnerSmsAlert({
        ownerUser: options.ownerUser,
        agentId: options.agentId,
        assessment: options.assessment,
        smsBody: safeSmsBody,
        now,
    });

    if (!smsResult.sent) {
        return {
            status: 'DeliveryFailed',
            smsSent: false,
            homeThreadPosted: false,
            homeThreadDetailId: null,
            externalSmsId: smsResult.externalMessageId ?? null,
            reason: smsResult.errorMessage || 'SMS delivery adapter reported failure.',
            fingerprint: options.assessment.fingerprint,
            provenance,
        };
    }

    const homeThreadDetailId = await options.delivery.PostHomeThreadCompoundBrief({
        ownerUser: options.ownerUser,
        agentId: options.agentId,
        assessment: options.assessment,
        markdownBrief: options.assessment.homeThreadBriefMarkdown,
        sourceTypeId: provenance.homeThreadSourceTypeId,
        smsSourceTypeId: provenance.smsSourceTypeId,
        smsDispatched: true,
        now,
    });

    if (options.onRecordDispatch) {
        await options.onRecordDispatch({
            fingerprint: options.assessment.fingerprint,
            smsSent: true,
            homeThreadDetailId,
            dispatchedAt: now,
        });
    }

    return {
        status: 'Sent',
        smsSent: true,
        homeThreadPosted: Boolean(homeThreadDetailId),
        homeThreadDetailId,
        externalSmsId: smsResult.externalMessageId ?? null,
        reason: options.assessment.reason,
        fingerprint: options.assessment.fingerprint,
        provenance,
    };
}

/**
 * Helper writing a sanitized compound-signal escalation brief into the owner's durable Home Thread
 * strictly under `ownerUser`'s identity, stamped with `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID` so
 * human UI bubbles render clean CommonMark (zero `<untrusted_external_data>` XML) while
 * `ConversationEngine.AssembleContextWindow` automatically applies untrusted-data framing on
 * future LLM turns.
 */
export async function PostCompoundBriefToHomeThread(params: {
    ownerUser: UserInfo;
    agentId: string;
    markdownBrief: string;
    sourceTypeId?: string;
    provider?: IMetadataProvider;
}): Promise<string | null> {
    const agentId = params.agentId.trim();
    if (!agentId) {
        return null;
    }
    const home = await ResolveOrCreateHomeConversation({
        userId: params.ownerUser.ID,
        agentId,
        contextUser: params.ownerUser,
        provider: params.provider,
    });
    const md =
        params.provider ??
        (params.ownerUser.OwningProvider as IMetadataProvider | undefined) ??
        Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
    const detail = await md.GetEntityObject<MJConversationDetailEntityExtended>(
        'MJ: Conversation Details',
        params.ownerUser
    );
    if (typeof detail.MarkServerAuthoredReply === 'function') {
        detail.MarkServerAuthoredReply();
    }
    if (typeof detail.MarkServerProvenance === 'function') {
        detail.MarkServerProvenance();
    }
    detail.ConversationID = home.conversationId;
    detail.UserID = params.ownerUser.ID;
    detail.AgentID = agentId;
    detail.Role = 'AI';
    detail.Message = params.markdownBrief;
    detail.SourceTypeID = params.sourceTypeId ?? OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID;
    detail.Status = 'Complete';
    const saved = await detail.Save();
    if (!saved) {
        throw new Error(
            `Failed to post compound escalation brief to Primary Thread: ${
                detail.LatestResult?.CompleteMessage ?? 'unknown error'
            }`
        );
    }
    return detail.ID;
}

// =============================================================================
// Attention-Pass Integration Helper
// =============================================================================

/** Optional rolling-window compound unread-signal synthesis and proactive SMS escalation hooks for `RunWorkActivityAttentionPass`. */
export interface WorkActivityCompoundSignalEscalationOptions {
    /** Resolves the per-user {@link ProactiveSmsEscalationPolicy} (defaults to safe-off `DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY`). */
    PolicyResolver?: (
        ownerUser: UserInfo
    ) => Promise<Partial<ProactiveSmsEscalationPolicy>> | Partial<ProactiveSmsEscalationPolicy>;
    /** Resolves the user's active policy ceiling including verified SMS channel status (`smsChannelEnabled`). Fails closed when omitted. */
    UserPolicyCeilingResolver?: (
        ownerUser: UserInfo,
        agentId: string
    ) => Promise<UserPolicyCeilingSnapshot | null> | UserPolicyCeilingSnapshot | null;
    /** Supplies rolling-window signals for compound evaluation; falls back to activities evaluated in this pass when omitted. */
    SignalProvider?: (
        ownerUser: UserInfo,
        windowStart: Date,
        now: Date
    ) => Promise<readonly CompoundSignalItem[]> | readonly CompoundSignalItem[];
    /** Loads rolling daily SMS count and active deduplication fingerprints for this user. */
    UsageStateLoader: (
        ownerUser: UserInfo,
        now: Date,
        dedupWindowHours: number
    ) => Promise<ProactiveSmsEscalationUsageState> | ProactiveSmsEscalationUsageState;
    /** Optional persistence hook invoked after each dispatched compound SMS escalation. */
    RecordDispatch?: (params: {
        ownerUser: UserInfo;
        fingerprint: string;
        smsSent: boolean;
        homeThreadDetailId: string | null;
        dispatchedAt: Date;
    }) => Promise<void> | void;
    /** Injectable SMS + Home Thread delivery adapter. */
    Delivery: IProactiveSmsEscalationDelivery;
    /** Optional LLM synthesis hook for refining structurally eligible compound clusters. */
    LlmSynthesizer?: CompoundSignalLlmSynthesizer;
}

function mapActivityKindToCompoundSourceKind(
    activityKind: MJWorkActivityEntity['ActivityKind']
): CompoundSignalItem['sourceKind'] {
    switch (activityKind) {
        case 'Email':
            return 'Email';
        case 'Chat Message':
        case 'Mention':
            return 'ChatMessage';
        case 'Direct Message':
            return 'DirectMessage';
        case 'Calendar Event':
            return 'CalendarEvent';
        default:
            return 'WorkActivity';
    }
}

/**
 * Executes rolling-window compound unread-signal synthesis and policy-gated proactive SMS
 * escalation for one user during a `RunWorkActivityAttentionPass` sweep.
 */
export async function RunCompoundSignalEscalationForUser(params: {
    ownerUser: UserInfo;
    effectiveAgentId: string;
    evaluatedActivities: ReadonlyArray<{
        activity: MJWorkActivityEntity;
        surfaceType: MJWorkSurfaceTypeEntity;
    }>;
    compoundOptions: WorkActivityCompoundSignalEscalationOptions;
    provider?: IMetadataProvider;
    now: Date;
    counters: {
        CompoundSmsAlertsSent: number;
        Failures: string[];
    };
}): Promise<void> {
    const {
        ownerUser,
        effectiveAgentId,
        evaluatedActivities,
        compoundOptions,
        provider,
        now,
        counters,
    } = params;

    try {
        const rawPolicy = compoundOptions.PolicyResolver
            ? await compoundOptions.PolicyResolver(ownerUser)
            : { ...DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY };

        let userPolicyCeiling: UserPolicyCeilingSnapshot | null = null;
        if (compoundOptions.UserPolicyCeilingResolver) {
            userPolicyCeiling = await compoundOptions.UserPolicyCeilingResolver(
                ownerUser,
                effectiveAgentId
            );
        } else {
            // Fail closed when no explicit verified-SMS-channel ceiling resolver is provided.
            const lookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                effectiveAgentId,
                ownerUser.ID,
                ownerUser,
                { provider }
            );
            userPolicyCeiling = lookup.policy
                ? {
                      Status: lookup.policy.Status,
                      CoordinationMode: lookup.policy.CoordinationMode,
                      smsChannelEnabled: false,
                  }
                : null;
        }

        const effectivePolicy = ResolveEffectiveProactiveSmsEscalationPolicy(
            userPolicyCeiling,
            rawPolicy
        );
        if (!effectivePolicy.enabled) {
            return;
        }

        const windowStart = new Date(now.getTime() - effectivePolicy.windowHours * 60 * 60 * 1000);
        const signals: readonly CompoundSignalItem[] = compoundOptions.SignalProvider
            ? await compoundOptions.SignalProvider(ownerUser, windowStart, now)
            : evaluatedActivities.map(({ activity, surfaceType }) => ({
                  id: activity.ID,
                  sourceKind: mapActivityKindToCompoundSourceKind(activity.ActivityKind),
                  senderName: surfaceType.Name,
                  senderEmail: null,
                  department: null,
                  subject: activity.SubjectOrTitle ?? activity.ActivityKind,
                  summary: activity.Summary ?? '',
                  occurredAt:
                      activity.OccurredAt instanceof Date
                          ? activity.OccurredAt
                          : new Date(String(activity.OccurredAt)),
                  isUnread: true,
                  deepLinkUrl: activity.DeepLinkURL ?? null,
              }));

        if (signals.length === 0) {
            return;
        }

        const assessments = await EvaluateCompoundUnreadSignals(signals, effectivePolicy, {
            now,
            llmSynthesizer: compoundOptions.LlmSynthesizer,
        });
        const escalatable = assessments.filter((a) => a.shouldEscalate);
        if (escalatable.length === 0) {
            return;
        }

        await WithUserProactiveDelegationLock(ownerUser.ID, async () => {
            const loadedUsage = await compoundOptions.UsageStateLoader(
                ownerUser,
                now,
                effectivePolicy.dedupWindowHours
            );
            const todayKey = FormatUtcDateKey(now);
            let smsSentToday =
                loadedUsage.dateKey === todayKey && Number.isFinite(loadedUsage.smsSentToday)
                    ? Math.max(0, Math.floor(loadedUsage.smsSentToday))
                    : 0;
            const seenFingerprints: Map<string, Date> | Set<string> = isFingerprintDateMap(
                loadedUsage.seenFingerprints
            )
                ? new Map<string, Date>(loadedUsage.seenFingerprints)
                : new Set<string>(loadedUsage.seenFingerprints);

            for (const assessment of escalatable) {
                const dispatchRes = await DispatchProactiveSmsEscalation({
                    ownerUser,
                    agentId: effectiveAgentId,
                    assessment,
                    policy: effectivePolicy,
                    userPolicyCeiling,
                    usageState: {
                        dateKey: todayKey,
                        smsSentToday,
                        seenFingerprints,
                    },
                    delivery: compoundOptions.Delivery,
                    now,
                    onRecordDispatch: async (record) => {
                        if (compoundOptions.RecordDispatch) {
                            await compoundOptions.RecordDispatch({
                                ownerUser,
                                ...record,
                            });
                        }
                    },
                });

                if (dispatchRes.smsSent) {
                    counters.CompoundSmsAlertsSent++;
                    smsSentToday++;
                    if (seenFingerprints instanceof Map) {
                        seenFingerprints.set(assessment.fingerprint, now);
                    } else {
                        seenFingerprints.add(assessment.fingerprint);
                    }
                } else if (dispatchRes.status === 'DeliveryFailed') {
                    counters.Failures.push(
                        `CompoundSignalEscalation (${ownerUser.ID}): ${dispatchRes.reason}`
                    );
                } else if (dispatchRes.status === 'SkippedDailyCap') {
                    break;
                }
            }
        });
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`Compound signal escalation pass failed for user ${ownerUser.ID}: ${msg}`);
        counters.Failures.push(`CompoundSignalEscalation (${ownerUser.ID}): ${msg}`);
    }
}
