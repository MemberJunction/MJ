/**
 * @fileoverview Server-side {@link IAIExperimentInterceptor} implementation for live production
 * AI canary experiments (Contract B Slice B/S-2).
 *
 * Security & correctness invariants:
 * - Authoritative `BypassCache: true` kill-switch/status checks on `MJ: Split Tests` before
 *   serving challenger overrides AND before confirming exposure.
 * - ALL `MJ: Split Test Run Observations` writes run strictly inside
 *   `ServerOperationScopeManager.Instance.RunWithAuthority(...)` using the exact B/S-1
 *   operation keys registered in `metadata/entities/.split-test-ai-evaluation-entities.json`.
 * - 100% model-agnostic (zero hardcoded model names or vendor IDs).
 * - Telemetry failures are logged and swallowed so production AI execution is never blocked.
 * - All UUID comparisons use `@memberjunction/global` helpers; dynamic SQL values use
 *   `EscapeSQLString`.
 *
 * @module @memberjunction/server
 */

import { createHash } from 'node:crypto';
import {
    AI_EXPERIMENT_COMPLETE_OBSERVATION_OP,
    AI_EXPERIMENT_CONFIRM_EXPOSURE_OP,
    AI_EXPERIMENT_RECORD_OBSERVATION_OP,
    AIExperimentInterceptorRegistry,
    type AIExperimentCompletionEvent,
    type AIExperimentExposureEvent,
    type AIExperimentExposureResult,
    type AIExperimentRoutingDecision,
    type AIExperimentRoutingRequest,
    type AIExperimentVariantOverride,
    type IAIExperimentInterceptor,
} from '@memberjunction/ai-core-plus';
import {
    LogError,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJSplitTestAssignmentEntity,
    MJSplitTestEntity,
    MJSplitTestEntity_ISplitTestConfiguration,
    MJSplitTestRunObservationEntity,
    MJSplitTestVariantEntity,
    MJSplitTestVariantEntity_ISplitTestVariantConfiguration,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    SafeJSONParse,
    UUIDsEqual,
} from '@memberjunction/global';
import { InstallNodeAsyncAIExperimentContextTracker } from './NodeAsyncAIExperimentContextTracker.js';
import { AIExperimentScoringService } from '../services/AIExperimentScoringService.js';

/** Hash bucket modulus providing 0.01% routing resolution (basis points 0..9999). */
const HASH_BUCKET_MODULUS = 10_000;
/** Percentage scale converting 0..100 sampleRatePct into basis points 0..10000. */
const SAMPLE_PCT_TO_BASIS_POINTS = 100;
/** Default schema version emitted on structured JSON Configuration objects. */
const CONFIGURATION_SCHEMA_VERSION = 1;
/** Error code recorded on observations suppressed by the authoritative kill-switch. */
export const KILL_SWITCH_ERROR_CODE = 'KILL_SWITCH' as const;

interface CanarySplitTestRow {
    ID: string;
    Slug: string;
    Status: MJSplitTestEntity['Status'];
    TargetKind: MJSplitTestEntity['TargetKind'];
    Configuration: string | null;
}

interface CanaryVariantRow {
    ID: string;
    SplitTestID: string;
    VariantKey: string;
    IsControl: boolean;
    IsHoldout: boolean;
    TrafficWeight: number;
    Configuration: string | null;
}

interface CanaryAssignmentRow {
    ID: string;
    SplitTestID: string;
    SplitTestVariantID: string;
    SubjectKey: string;
    AssignmentSource: MJSplitTestAssignmentEntity['AssignmentSource'];
}

/** Deterministic SHA-256 hash bucket in `[0, HASH_BUCKET_MODULUS)`. */
export function ComputeExperimentHashBucket(salt: string, key: string): number {
    const digest = createHash('sha256').update(`${salt}\0${key}`, 'utf8').digest();
    return digest.readUInt32BE(0) % HASH_BUCKET_MODULUS;
}

/** Deterministic SHA-256 hex digest of an experiment routing configuration snapshot. */
export function ComputeExperimentConfigHash(
    splitTestId: string,
    variantId: string,
    rawConfig: string | null,
    variantConfig: string | null,
): string {
    return createHash('sha256')
        .update(`${splitTestId}\0${variantId}\0${rawConfig ?? ''}\0${variantConfig ?? ''}`, 'utf8')
        .digest('hex');
}

function parseSplitTestConfig(raw: string | null): MJSplitTestEntity_ISplitTestConfiguration | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<MJSplitTestEntity_ISplitTestConfiguration>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    return parsed;
}

function parseVariantConfig(raw: string | null): MJSplitTestVariantEntity_ISplitTestVariantConfiguration | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<MJSplitTestVariantEntity_ISplitTestVariantConfiguration>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    return parsed;
}

function extractVariantOverride(
    variantConfig: MJSplitTestVariantEntity_ISplitTestVariantConfiguration | null,
): AIExperimentVariantOverride | undefined {
    const ai = variantConfig?.aiOverride;
    if (!ai) {
        return undefined;
    }
    return {
        ModelId: ai.modelId,
        VendorId: ai.vendorId,
        ConfigurationId: ai.configurationId,
        PromptVersionHash: ai.promptVersionHash,
        EffortLevel: ai.effortLevel,
        MaxTokens: ai.maxTokens,
        PolicyOverrides: ai.policyOverrides,
    };
}

function buildStickinessKey(
    scope: NonNullable<MJSplitTestEntity_ISplitTestConfiguration['aiExperiment']>['stickinessScope'],
    request: AIExperimentRoutingRequest,
): string {
    if (scope === 'Conversation' && request.ConversationId) {
        return `c:${request.ConversationId.toLowerCase()}`;
    }
    if (scope === 'User' && request.ContextUser?.ID) {
        return `u:${request.ContextUser.ID.toLowerCase()}`;
    }
    return `r:${request.InvocationId.toLowerCase()}`;
}

function selectVariantByBucket(
    variants: readonly CanaryVariantRow[],
    bucket: number,
): CanaryVariantRow | null {
    const eligible = variants.filter((v) => !v.IsHoldout);
    if (eligible.length === 0) {
        return null;
    }
    const totalWeight = eligible.reduce((sum, v) => sum + Math.max(0, Number(v.TrafficWeight) || 0), 0);
    if (totalWeight <= 0) {
        return eligible.find((v) => v.IsControl) ?? eligible[0];
    }
    const scaledTarget = (bucket / HASH_BUCKET_MODULUS) * totalWeight;
    let cursor = 0;
    for (const variant of eligible) {
        cursor += Math.max(0, Number(variant.TrafficWeight) || 0);
        if (scaledTarget < cursor) {
            return variant;
        }
    }
    return eligible[eligible.length - 1];
}

function asRunViewProvider(provider: IMetadataProvider): IRunViewProvider | null {
    if ('RunView' in provider && typeof (provider as { RunView?: () => void }).RunView === 'function') {
        return provider as IMetadataProvider & IRunViewProvider;
    }
    return null;
}

function createRunView(provider: IMetadataProvider): RunView | null {
    const rvProvider = asRunViewProvider(provider);
    if (rvProvider) {
        return new RunView(rvProvider);
    }
    try {
        return RunView.FromMetadataProvider(provider);
    } catch {
        return null;
    }
}

function resolveUsersEntityId(provider: IMetadataProvider): string | null {
    if (typeof provider.EntityByName !== 'function') {
        return null;
    }
    return provider.EntityByName('MJ: Users')?.ID ?? provider.EntityByName('Users')?.ID ?? null;
}

function notMatchedDecision(
    reason: NonNullable<AIExperimentRoutingDecision['OriginExcludedReason']>,
): AIExperimentRoutingDecision {
    return { Matched: false, Enrolled: false, OriginExcludedReason: reason };
}

function isPrimarySubjectUniqueConflict(message: string, hasRunLink: boolean): boolean {
    const lower = message.toLowerCase();
    if (lower.includes('ux_splittestrunobservation_primarysubject')) {
        return true;
    }
    if (lower.includes('agentrun') || lower.includes('promptrun') || lower.includes('invocation')) {
        return false;
    }
    return !hasRunLink && /unique|duplicate|2601|2627|23505/.test(lower);
}

/**
 * Authoritative live AI canary interceptor backed by MemberJunction entities.
 */
export class ServerAIExperimentInterceptor implements IAIExperimentInterceptor {
    public async ResolveAndReserve(request: AIExperimentRoutingRequest): Promise<AIExperimentRoutingDecision> {
        const provider = request.Provider;
        const user = request.ContextUser;
        if (!provider || !user || !IsValidUUID(request.TargetId)) {
            return notMatchedDecision('InterceptorUnavailable');
        }

        try {
            const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
            const candidate = await this.findCandidateTest(provider, writeUser, request);
            if (!candidate) {
                return notMatchedDecision('NoActiveExperiment');
            }

            const { test, config } = candidate;
            const aiExp = config.aiExperiment;
            if (!aiExp) {
                return notMatchedDecision('NoActiveExperiment');
            }

            // Shared conversations are excluded when requested by the experiment policy.
            if (aiExp.excludeSharedConversations) {
                const isShared =
                    request.IsSharedConversation === true ||
                    (request.ConversationId && IsValidUUID(request.ConversationId)
                        ? await this.isConversationSharedInDatabase(provider, writeUser, request.ConversationId, user.ID)
                        : false);
                if (isShared) {
                    return notMatchedDecision('SharedConversationExcluded');
                }
            }

            const variants = await this.loadVariants(provider, writeUser, test.ID);
            const controlVariant = variants.find((v) => v.IsControl) ?? null;
            if (variants.length === 0) {
                return notMatchedDecision('NoActiveExperiment');
            }

            // Authoritative kill-switch check: only 'Running' serves challenger traffic.
            if (test.Status !== 'Running') {
                return this.buildKillSwitchFallbackDecision(test, controlVariant, config);
            }

            const stickinessKey = buildStickinessKey(aiExp.stickinessScope, request);
            const salt = config.HashSalt ?? test.Slug;
            const samplingBucket = ComputeExperimentHashBucket(`${salt}:sample`, request.InvocationId);
            const sampleThreshold = Math.max(0, Math.min(HASH_BUCKET_MODULUS, Math.round(aiExp.sampleRatePct * SAMPLE_PCT_TO_BASIS_POINTS)));
            const isSampled = samplingBucket < sampleThreshold;
            const samplingDisposition: MJSplitTestRunObservationEntity['SamplingDisposition'] =
                aiExp.sampleRatePct >= 100
                    ? 'Full Cohort'
                    : isSampled
                      ? 'Sampled'
                      : 'Not Sampled';

            const assignment = await this.resolveOrCreateAssignment(
                provider,
                user,
                writeUser,
                test,
                variants,
                stickinessKey,
                salt,
                request,
                aiExp.stickinessScope,
            );
            if (!assignment) {
                return {
                    Matched: true,
                    Enrolled: false,
                    SplitTestId: test.ID,
                    SplitTestStatus: test.Status,
                    FallbackApplied: true,
                    FallbackReason: 'AuthoritativeFallbackBaseline',
                };
            }

            const chosenVariant = variants.find((v) => UUIDsEqual(v.ID, assignment.SplitTestVariantID)) ?? controlVariant;
            if (!chosenVariant) {
                return notMatchedDecision('NoActiveExperiment');
            }

            const variantConfig = parseVariantConfig(chosenVariant.Configuration);
            const configHash = ComputeExperimentConfigHash(
                test.ID,
                chosenVariant.ID,
                test.Configuration,
                chosenVariant.Configuration,
            );
            const observationId = await this.recordObservationWithAuthority({
                provider,
                callerUser: user,
                writeUser,
                request,
                splitTestId: test.ID,
                assignmentId: assignment.ID,
                variantId: chosenVariant.ID,
                configHash,
                samplingDisposition,
                bucketValue: samplingBucket,
                effectiveConfig: chosenVariant.IsControl ? null : chosenVariant.Configuration,
            });
            if (!observationId) {
                return {
                    Matched: true,
                    Enrolled: false,
                    SplitTestId: test.ID,
                    SplitTestStatus: test.Status,
                    FallbackApplied: true,
                    FallbackReason: 'AuthoritativeFallbackBaseline',
                };
            }

            const override = chosenVariant.IsControl ? undefined : extractVariantOverride(variantConfig);
            return {
                Matched: true,
                Enrolled: true,
                SplitTestId: test.ID,
                SplitTestStatus: test.Status,
                SplitTestAssignmentId: assignment.ID,
                SplitTestVariantId: chosenVariant.ID,
                VariantKey: chosenVariant.VariantKey,
                IsControl: chosenVariant.IsControl,
                ObservationId: observationId,
                InvocationId: request.InvocationId,
                AssignmentSource: assignment.AssignmentSource,
                SamplingDisposition: samplingDisposition,
                Override: override,
                ConfigurationHash: configHash,
            };
        } catch (err) {
            LogError(`ServerAIExperimentInterceptor.ResolveAndReserve failed: ${err instanceof Error ? err.message : String(err)}`, undefined, err);
            return notMatchedDecision('InterceptorUnavailable');
        }
    }

    public async ConfirmExposure(event: AIExperimentExposureEvent): Promise<AIExperimentExposureResult> {
        const provider = event.Provider;
        const user = event.ContextUser;
        if (!provider || !user || !IsValidUUID(event.SplitTestId) || !IsValidUUID(event.ObservationId)) {
            return { Confirmed: false };
        }
        try {
            const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
            // Re-check kill-switch authoritatively before marking any challenger observation Exposed.
            const liveStatus = await this.checkAuthoritativeTestStatus(provider, writeUser, event.SplitTestId);
            if (!event.IsControl && liveStatus !== 'Running') {
                await this.cancelObservationOnKillSwitch(provider, writeUser, event.ObservationId);
                return { Confirmed: false, KillSwitchTriggered: true };
            }
            if (liveStatus === null) {
                return { Confirmed: false };
            }

            const hasPrimary = await this.hasExistingPrimaryObservation(
                provider,
                writeUser,
                event.SplitTestId,
                event.SplitTestAssignmentId,
            );
            return await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_CONFIRM_EXPOSURE_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Observations'],
                    userId: writeUser.ID,
                    targetRecordId: event.ObservationId,
                },
                async () => {
                    const obs = await provider.GetEntityObject<MJSplitTestRunObservationEntity>(
                        'MJ: Split Test Run Observations',
                        writeUser,
                    );
                    if (!(await obs.Load(event.ObservationId))) {
                        return { Confirmed: false };
                    }
                    obs.Status = 'Exposed';
                    obs.ExposedAt = event.ExposedAt ?? new Date();
                    if (!hasPrimary) {
                        obs.IsPrimarySubjectObservation = true;
                    }
                    if (event.AgentRunId && IsValidUUID(event.AgentRunId)) {
                        obs.AgentRunID = event.AgentRunId;
                    }
                    if (event.PromptRunId && IsValidUUID(event.PromptRunId)) {
                        obs.PromptRunID = event.PromptRunId;
                    }
                    const saved = await obs.Save();
                    if (!saved) {
                        const errMsg = obs.LatestResult?.CompleteMessage ?? 'unknown error';
                        const hasRunLink = Boolean(event.AgentRunId || event.PromptRunId);
                        if (obs.IsPrimarySubjectObservation && isPrimarySubjectUniqueConflict(errMsg, hasRunLink)) {
                            obs.IsPrimarySubjectObservation = false;
                            if (await obs.Save()) {
                                return { Confirmed: true };
                            }
                            LogError(`ServerAIExperimentInterceptor.ConfirmExposure retry save failed: ${obs.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                            return { Confirmed: false };
                        }
                        LogError(`ServerAIExperimentInterceptor.ConfirmExposure save failed: ${errMsg}`);
                        return { Confirmed: false };
                    }
                    return { Confirmed: true };
                },
            );
        } catch (err) {
            LogError(`ServerAIExperimentInterceptor.ConfirmExposure failed: ${err instanceof Error ? err.message : String(err)}`, undefined, err);
            return { Confirmed: false };
        }
    }

    public async CompleteObservation(event: AIExperimentCompletionEvent): Promise<void> {
        const provider = event.Provider;
        const user = event.ContextUser;
        if (!provider || !user || !IsValidUUID(event.ObservationId)) {
            return;
        }
        try {
            const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
            let completedSplitTestId: string | null = null;
            let shouldPublishScores = false;
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_EXPERIMENT_COMPLETE_OBSERVATION_OP,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: Split Test Run Observations'],
                    userId: writeUser.ID,
                    targetRecordId: event.ObservationId,
                },
                async () => {
                    const obs = await provider.GetEntityObject<MJSplitTestRunObservationEntity>(
                        'MJ: Split Test Run Observations',
                        writeUser,
                    );
                    if (!(await obs.Load(event.ObservationId))) {
                        return;
                    }
                    // Never overwrite a kill-switch cancellation with a subsequent completion status.
                    if (obs.Status === 'Cancelled' && obs.ErrorCode === KILL_SWITCH_ERROR_CODE) {
                        return;
                    }
                    obs.Status = event.Outcome;
                    obs.CompletedAt = event.CompletedAt ?? new Date();
                    if (event.DurationMS !== undefined && Number.isFinite(event.DurationMS)) {
                        obs.DurationMS = Math.max(0, Math.round(event.DurationMS));
                    }
                    if (event.CostUSD !== undefined && Number.isFinite(event.CostUSD)) {
                        obs.CostUSD = Math.max(0, event.CostUSD);
                    }
                    if (event.AgentRunId && IsValidUUID(event.AgentRunId)) {
                        obs.AgentRunID = event.AgentRunId;
                    }
                    if (event.PromptRunId && IsValidUUID(event.PromptRunId)) {
                        obs.PromptRunID = event.PromptRunId;
                    }
                    if (event.ErrorCode) {
                        obs.ErrorCode = event.ErrorCode.slice(0, 100);
                    }
                    const existingCfg = obs.ConfigurationObject;
                    if (existingCfg) {
                        existingCfg.execution = {
                            ...(existingCfg.execution ?? {}),
                            resolvedModelId: event.ResolvedModelId ?? existingCfg.execution?.resolvedModelId,
                            resolvedVendorId: event.ResolvedVendorId ?? existingCfg.execution?.resolvedVendorId,
                            costUSD: obs.CostUSD ?? undefined,
                            durationMS: obs.DurationMS ?? undefined,
                            outcome: event.Outcome,
                        };
                    }
                    const saved = await obs.Save();
                    if (!saved) {
                        LogError(`ServerAIExperimentInterceptor.CompleteObservation save failed: ${obs.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        return;
                    }
                    if (
                        (obs.Status === 'Completed' || obs.Status === 'Failed') &&
                        obs.SamplingDisposition !== 'Excluded' &&
                        obs.SamplingDisposition !== 'Not Sampled' &&
                        IsValidUUID(obs.SplitTestID)
                    ) {
                        completedSplitTestId = obs.SplitTestID;
                        shouldPublishScores = true;
                    }
                },
            );
            if (shouldPublishScores && completedSplitTestId) {
                try {
                    // Keep only the durable Pending-row insert on the user-facing request path;
                    // publish asynchronously so WorkQueue latency never blocks completion.
                    const enqueued = await AIExperimentScoringService.Instance.EnqueueObservationScores(
                        provider,
                        writeUser,
                        event.ObservationId,
                        completedSplitTestId,
                        { RefreshSnapshots: true },
                    );
                    if (enqueued.FailedCount > 0) {
                        LogError(
                            `ServerAIExperimentInterceptor.CompleteObservation: ${enqueued.FailedCount} score row(s) failed to enqueue for observation '${event.ObservationId}'.`,
                        );
                    }
                    if (enqueued.PendingMessages.length > 0) {
                        void AIExperimentScoringService.Instance.DispatchScoreMessages(
                            provider,
                            writeUser,
                            enqueued.PendingMessages,
                            completedSplitTestId,
                        )
                            .then((dispatchResult) => {
                                if (dispatchResult.FailedCount > 0) {
                                    LogError(
                                        `ServerAIExperimentInterceptor.CompleteObservation: ${dispatchResult.FailedCount} scoring message(s) failed to publish for observation '${event.ObservationId}' (Pending score rows retained for reconciler sweep).`,
                                    );
                                }
                            })
                            .catch((pubErr: unknown) => {
                                LogError(
                                    `ServerAIExperimentInterceptor.CompleteObservation scoring publish failed: ${pubErr instanceof Error ? pubErr.message : String(pubErr)}`,
                                    undefined,
                                    pubErr,
                                );
                            });
                    }
                } catch (enqErr) {
                    LogError(
                        `ServerAIExperimentInterceptor.CompleteObservation scoring enqueue failed: ${enqErr instanceof Error ? enqErr.message : String(enqErr)}`,
                        undefined,
                        enqErr,
                    );
                }
            }
        } catch (err) {
            LogError(`ServerAIExperimentInterceptor.CompleteObservation failed: ${err instanceof Error ? err.message : String(err)}`, undefined, err);
        }
    }

    /**
     * Discovers candidate canary tests using the cached read so root AI calls with no active
     * canary avoid an uncached DB query. Once a candidate matches, verifies its live status with
     * `BypassCache: true` so kill-switch transitions (`Running` -> `Killed`/`Paused`) take effect
     * immediately on the very next call.
     */
    private async findCandidateTest(
        provider: IMetadataProvider,
        user: UserInfo,
        request: AIExperimentRoutingRequest,
    ): Promise<{ test: CanarySplitTestRow; config: MJSplitTestEntity_ISplitTestConfiguration } | null> {
        const rv = createRunView(provider);
        if (!rv) {
            return null;
        }
        const result = await rv.RunView<CanarySplitTestRow>(
            {
                EntityName: 'MJ: Split Tests',
                ExtraFilter: `TargetKind='${EscapeSQLString(request.TargetType)}' AND Status IN ('Running', 'Killed', 'Paused')`,
                Fields: ['ID', 'Slug', 'Status', 'TargetKind', 'Configuration'],
                OrderBy: '__mj_UpdatedAt DESC',
                ResultType: 'simple',
            },
            user,
        );
        if (!result.Success || !result.Results) {
            return null;
        }
        let matched: { test: CanarySplitTestRow; config: MJSplitTestEntity_ISplitTestConfiguration } | null = null;
        for (const row of result.Results) {
            const config = parseSplitTestConfig(row.Configuration);
            const aiExp = config?.aiExperiment;
            if (!config || !aiExp) {
                continue;
            }
            if (aiExp.targetType !== request.TargetType || !UUIDsEqual(aiExp.targetId, request.TargetId)) {
                continue;
            }
            if (row.Status === 'Running') {
                matched = { test: row, config };
                break;
            }
            if (!matched && (row.Status === 'Killed' || row.Status === 'Paused')) {
                matched = { test: row, config };
            }
        }
        if (!matched) {
            return null;
        }
        const liveStatus = await this.checkAuthoritativeTestStatus(provider, user, matched.test.ID);
        if (liveStatus === null) {
            return null;
        }
        return { test: { ...matched.test, Status: liveStatus }, config: matched.config };
    }

    private async isConversationSharedInDatabase(
        provider: IMetadataProvider,
        writeUser: UserInfo,
        conversationId: string,
        callerUserId: string,
    ): Promise<boolean> {
        const rv = createRunView(provider);
        if (!rv) {
            return true;
        }
        const escapedId = EscapeSQLString(conversationId);
        const convRes = await rv.RunView<{ ID: string; UserID: string | null }>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID='${escapedId}'`,
                Fields: ['ID', 'UserID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            writeUser,
        );
        if (!convRes.Success) {
            return true;
        }
        const conv = convRes.Results?.[0];
        if (conv?.UserID && !UUIDsEqual(conv.UserID, callerUserId)) {
            return true;
        }

        const channelRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Agent Channels',
                ExtraFilter: `ID='${escapedId}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            writeUser,
        );
        if (!channelRes.Success) {
            return true;
        }
        if ((channelRes.Results?.length ?? 0) > 0) {
            return true;
        }

        const rtRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Resource Types',
                ExtraFilter: `Name IN ('Conversations', 'Conversation')`,
                Fields: ['ID'],
                MaxRows: 5,
                ResultType: 'simple',
            },
            writeUser,
        );
        if (!rtRes.Success) {
            return true;
        }
        const rtIds = (rtRes.Results ?? []).map((r) => r.ID).filter((id) => IsValidUUID(id));
        if (rtIds.length === 0) {
            return false;
        }
        const rtFilter = rtIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const permRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Resource Permissions',
                ExtraFilter: `ResourceTypeID IN (${rtFilter}) AND ResourceRecordID='${escapedId}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            writeUser,
        );
        if (!permRes.Success) {
            return true;
        }
        return (permRes.Results?.length ?? 0) > 0;
    }

    private async checkAuthoritativeTestStatus(
        provider: IMetadataProvider,
        user: UserInfo,
        splitTestId: string,
    ): Promise<MJSplitTestEntity['Status'] | null> {
        const rv = createRunView(provider);
        if (!rv) {
            return null;
        }
        const res = await rv.RunView<{ ID: string; Status: MJSplitTestEntity['Status'] }>(
            {
                EntityName: 'MJ: Split Tests',
                ExtraFilter: `ID='${EscapeSQLString(splitTestId)}'`,
                Fields: ['ID', 'Status'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return null;
        }
        return res.Results[0].Status;
    }

    private async loadVariants(
        provider: IMetadataProvider,
        user: UserInfo,
        splitTestId: string,
    ): Promise<CanaryVariantRow[]> {
        const rv = createRunView(provider);
        if (!rv) {
            return [];
        }
        const res = await rv.RunView<CanaryVariantRow>(
            {
                EntityName: 'MJ: Split Test Variants',
                ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestId)}'`,
                Fields: ['ID', 'SplitTestID', 'VariantKey', 'IsControl', 'IsHoldout', 'TrafficWeight', 'Configuration'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        return res.Success && res.Results ? res.Results : [];
    }

    private async resolveOrCreateAssignment(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        writeUser: UserInfo,
        test: CanarySplitTestRow,
        variants: readonly CanaryVariantRow[],
        stickinessKey: string,
        salt: string,
        request: AIExperimentRoutingRequest,
        stickinessScope: NonNullable<MJSplitTestEntity_ISplitTestConfiguration['aiExperiment']>['stickinessScope'],
    ): Promise<CanaryAssignmentRow | null> {
        const rv = createRunView(provider);
        if (rv) {
            const existing = await rv.RunView<CanaryAssignmentRow>(
                {
                    EntityName: 'MJ: Split Test Assignments',
                    ExtraFilter: `SplitTestID='${EscapeSQLString(test.ID)}' AND SubjectKey='${EscapeSQLString(stickinessKey)}'`,
                    Fields: ['ID', 'SplitTestID', 'SplitTestVariantID', 'SubjectKey', 'AssignmentSource'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                writeUser,
            );
            if (existing.Success && existing.Results && existing.Results.length > 0) {
                return existing.Results[0];
            }
        }

        const usersEntityId = resolveUsersEntityId(provider);
        if (!usersEntityId) {
            LogError('ServerAIExperimentInterceptor: unable to resolve MJ: Users entity ID; skipping assignment creation to satisfy SplitTestAssignment CHECK constraints.');
            return null;
        }

        const bucket = ComputeExperimentHashBucket(salt, stickinessKey);
        const selected = selectVariantByBucket(variants, bucket);
        if (!selected) {
            return null;
        }

        const assignment = await provider.GetEntityObject<MJSplitTestAssignmentEntity>(
            'MJ: Split Test Assignments',
            writeUser,
        );
        assignment.SplitTestID = test.ID;
        assignment.SplitTestVariantID = selected.ID;
        assignment.SubjectKind = 'User';
        assignment.EntityID = usersEntityId;
        assignment.RecordID = callerUser.ID;
        assignment.SubjectKey = stickinessKey;
        assignment.AssignmentSource = 'Hash';
        assignment.AssignedAt = new Date();
        assignment.ConfigurationObject = {
            schemaVersion: CONFIGURATION_SCHEMA_VERSION,
            stickiness: {
                scope: stickinessScope,
                conversationId: request.ConversationId,
                sharedConversationExcluded: false,
            },
            assignmentReason: 'HashBucket',
            eligibilityCheck: {
                passed: true,
                checkedAt: new Date().toISOString(),
                lifecycleState: test.Status,
            },
        };
        const saved = await assignment.Save();
        if (!saved) {
            LogError(`ServerAIExperimentInterceptor: failed to save assignment: ${assignment.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return null;
        }
        return {
            ID: assignment.ID,
            SplitTestID: assignment.SplitTestID,
            SplitTestVariantID: assignment.SplitTestVariantID,
            SubjectKey: assignment.SubjectKey,
            AssignmentSource: assignment.AssignmentSource,
        };
    }

    private async recordObservationWithAuthority(args: {
        provider: IMetadataProvider;
        callerUser: UserInfo;
        writeUser: UserInfo;
        request: AIExperimentRoutingRequest;
        splitTestId: string;
        assignmentId: string;
        variantId: string;
        configHash: string;
        samplingDisposition: MJSplitTestRunObservationEntity['SamplingDisposition'];
        bucketValue: number;
        effectiveConfig: string | null;
    }): Promise<string | null> {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_EXPERIMENT_RECORD_OBSERVATION_OP,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Split Test Run Observations'],
                userId: args.writeUser.ID,
            },
            async () => {
                const obs = await args.provider.GetEntityObject<MJSplitTestRunObservationEntity>(
                    'MJ: Split Test Run Observations',
                    args.writeUser,
                );
                obs.SplitTestID = args.splitTestId;
                obs.SplitTestAssignmentID = args.assignmentId;
                obs.SplitTestVariantID = args.variantId;
                obs.InvocationID = args.request.InvocationId;
                obs.UserID = args.callerUser.ID;
                obs.CompanyID = args.request.CompanyId ?? null;
                obs.ConversationID = args.request.ConversationId && IsValidUUID(args.request.ConversationId)
                    ? args.request.ConversationId
                    : null;
                obs.ConfigurationHash = args.configHash;
                obs.EffectiveConfiguration = args.effectiveConfig;
                obs.SamplingDisposition = args.samplingDisposition;
                obs.IsPrimarySubjectObservation = false;
                obs.Status = 'Reserved';
                obs.AssignedAt = new Date();
                obs.ConfigurationObject = {
                    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
                    routing: {
                        entryPoint: args.request.EntryPoint,
                        rootRunId: args.request.RootRunId,
                        parentRunId: args.request.ParentRunId,
                    },
                    sampling: {
                        bucketValue: args.bucketValue,
                    },
                };
                const saved = await obs.Save();
                if (!saved) {
                    LogError(`ServerAIExperimentInterceptor: failed to save observation: ${obs.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    return null;
                }
                return obs.ID;
            },
        );
    }

    private async cancelObservationOnKillSwitch(
        provider: IMetadataProvider,
        user: UserInfo,
        observationId: string,
    ): Promise<void> {
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_EXPERIMENT_CONFIRM_EXPOSURE_OP,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Split Test Run Observations'],
                userId: user.ID,
                targetRecordId: observationId,
            },
            async () => {
                const obs = await provider.GetEntityObject<MJSplitTestRunObservationEntity>(
                    'MJ: Split Test Run Observations',
                    user,
                );
                if (!(await obs.Load(observationId))) {
                    return;
                }
                obs.Status = 'Cancelled';
                obs.CompletedAt = new Date();
                obs.ErrorCode = KILL_SWITCH_ERROR_CODE;
                const saved = await obs.Save();
                if (!saved) {
                    LogError(`ServerAIExperimentInterceptor: kill-switch cancellation failed: ${obs.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            },
        );
    }

    private async hasExistingPrimaryObservation(
        provider: IMetadataProvider,
        user: UserInfo,
        splitTestId: string,
        assignmentId: string,
    ): Promise<boolean> {
        const rv = createRunView(provider);
        if (!rv) {
            return false;
        }
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Split Test Run Observations',
                ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestId)}' AND SplitTestAssignmentID='${EscapeSQLString(assignmentId)}' AND IsPrimarySubjectObservation=1`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        return Boolean(res.Success && res.Results && res.Results.length > 0);
    }

    private buildKillSwitchFallbackDecision(
        test: CanarySplitTestRow,
        controlVariant: CanaryVariantRow | null,
        _config: MJSplitTestEntity_ISplitTestConfiguration,
    ): AIExperimentRoutingDecision {
        return {
            Matched: true,
            Enrolled: false,
            SplitTestId: test.ID,
            SplitTestStatus: test.Status,
            SplitTestVariantId: controlVariant?.ID,
            VariantKey: controlVariant?.VariantKey,
            IsControl: true,
            FallbackApplied: true,
            FallbackReason: 'KillSwitchFallback',
            OriginExcludedReason: 'KillSwitchActive',
        };
    }
}

/**
 * Installs the `AsyncLocalStorage` experiment context tracker and registers
 * {@link ServerAIExperimentInterceptor} on {@link AIExperimentInterceptorRegistry.Instance}.
 */
export function InstallAIExperimentRuntime(): ServerAIExperimentInterceptor {
    InstallNodeAsyncAIExperimentContextTracker();
    const existing = AIExperimentInterceptorRegistry.Instance.Interceptor;
    if (existing instanceof ServerAIExperimentInterceptor) {
        return existing;
    }
    const instance = new ServerAIExperimentInterceptor();
    AIExperimentInterceptorRegistry.Instance.SetInterceptor(instance);
    return instance;
}
