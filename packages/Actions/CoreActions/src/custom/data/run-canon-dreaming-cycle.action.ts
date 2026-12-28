/**
 * @fileoverview CoreAction `Run Canon Dreaming Cycle` (Wave 6 / Slice 6.3 / Follow-up Slice 2).
 *
 * Exposes {@link CanonDreamingCycleService} as an MJ Action invoked on demand or by the legacy
 * disabled `'Canon Dreaming Cycle'` scheduled job (superseded by the unified active
 * `'Agent Learning: Canon Cycle Workflow'` scheduled job). Ships smart ON
 * (`canon.learning.dreamingEnabled = true`) with `$0` no-op guards when there is no new activity
 * or fewer than 2 distinct credentialed models, enforces caller create permission on
 * `MJ: AI Agent Learning Cycles` and `MJ: AI Agent Learning Cycle Proposals` before executing any
 * model calls, and runs managed prompts through `AIPromptRunner` with D33 proposer/falsifier
 * separation, cooperative `AbortSignal` cancellation, and cost-cap enforcement.
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    CanonDreamingCycleService,
    CanonGovernanceError,
    DreamingCycleExecutionError,
    EnsureProviderScopedAICatalog,
    GetProviderScopedAIEngine,
    type RunDreamingCycleResult,
} from '@memberjunction/ai-agents';
import { RegisterClass } from '@memberjunction/global';
import {
    CheckCrossUserScopeAuthorization,
    CheckLearningCycleAuthorization,
    LogAndSanitizeStepError,
    MapGovernanceErrorToWorkflowCode,
    ParseStrictOptionalNumber,
    ResolveTargetAgentId,
} from './canon-learning-auth.helpers';
import {
    GetGraphActionBoolean,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

export interface RunCanonDreamingCycleActionResult extends ActionResultSimple {
    DreamingResult?: RunDreamingCycleResult;
}

@RegisterClass(BaseAction, 'Run Canon Dreaming Cycle')
export class RunCanonDreamingCycleAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<RunCanonDreamingCycleActionResult> {
        try {
            const user = params.ContextUser;
            const provider = params.Provider ?? user?.OwningProvider;
            if (!user || !provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT',
                    Message: 'Run Canon Dreaming Cycle requires an authenticated ContextUser with an OwningProvider.',
                };
            }

            const dryRun = GetGraphActionBoolean(params, 'DryRun', false);
            const authDenial = CheckLearningCycleAuthorization(user, provider);
            if (authDenial) {
                return {
                    Success: false,
                    ResultCode: 'ACCESS_DENIED',
                    Message: authDenial,
                };
            }

            const scopedUserId = GetGraphActionString(params, 'UserID') ?? null;
            const requestForUserId = GetGraphActionString(params, 'RequestForUserID') ?? null;
            const userScopeDenial =
                CheckCrossUserScopeAuthorization(scopedUserId, 'UserID', user) ??
                CheckCrossUserScopeAuthorization(requestForUserId, 'RequestForUserID', user);
            if (userScopeDenial) {
                return {
                    Success: false,
                    ResultCode: 'ACCESS_DENIED',
                    Message: userScopeDenial,
                };
            }

            const agentIdOrName = GetGraphActionString(params, 'AgentID') ?? GetGraphActionString(params, 'AgentName');
            if (!agentIdOrName) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'AgentID (or AgentName) is required to run a Canon dreaming cycle.',
                };
            }

            const agentId = await ResolveTargetAgentId(agentIdOrName, user, provider, 'RunCanonDreamingCycleAction');
            if (!agentId) {
                return {
                    Success: false,
                    ResultCode: 'AGENT_NOT_FOUND',
                    Message: `AI Agent '${agentIdOrName}' was not found or is not accessible.`,
                };
            }

            const aiConfigName = GetGraphActionString(params, 'AIConfigurationName');
            let aiConfigId: string | null = null;
            if (aiConfigName) {
                await EnsureProviderScopedAICatalog(provider, user);
                const aiEngine = GetProviderScopedAIEngine(provider, user);
                const match = aiEngine.Configurations?.find(
                    (c) => (c.Name ?? '').trim().toLowerCase() === aiConfigName.toLowerCase(),
                );
                if (!match) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_CONFIGURATION',
                        Message: `AI Configuration '${aiConfigName}' was not found.`,
                    };
                }
                aiConfigId = match.ID;
            }

            if (params.AbortSignal?.aborted) {
                return {
                    Success: false,
                    ResultCode: 'CANCELLED',
                    Message: 'Run Canon Dreaming Cycle cancelled by AbortSignal.',
                };
            }

            const parsedMaxCost = ParseStrictOptionalNumber(params, 'MaxCostUSD', { Min: 0 });
            const parsedMinGateProb = ParseStrictOptionalNumber(params, 'MinGateProbability', { Min: 0, Max: 1 });
            const parsedMaxSamples = ParseStrictOptionalNumber(params, 'MaxSamples', { Min: 1, Integer: true });
            const parsedMaxSampleScanRows = ParseStrictOptionalNumber(params, 'MaxSampleScanRows', {
                Min: 1,
                Integer: true,
            });
            const numericError =
                (!parsedMaxCost.Valid && parsedMaxCost.ErrorMessage) ||
                (!parsedMinGateProb.Valid && parsedMinGateProb.ErrorMessage) ||
                (!parsedMaxSamples.Valid && parsedMaxSamples.ErrorMessage) ||
                (!parsedMaxSampleScanRows.Valid && parsedMaxSampleScanRows.ErrorMessage) ||
                null;
            if (numericError) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_CONFIGURATION',
                    Message: numericError,
                };
            }

            const service = new CanonDreamingCycleService();
            const result = await service.RunCycle(
                {
                    AgentID: agentId,
                    CompanyID: GetGraphActionString(params, 'CompanyID') ?? null,
                    UserID: scopedUserId,
                    MaxCostUSD: parsedMaxCost.Valid ? parsedMaxCost.Value : undefined,
                    MinGateProbability: parsedMinGateProb.Valid ? parsedMinGateProb.Value : undefined,
                    MaxSamples: parsedMaxSamples.Valid ? parsedMaxSamples.Value : undefined,
                    MaxSampleScanRows: parsedMaxSampleScanRows.Valid ? parsedMaxSampleScanRows.Value : undefined,
                    AIConfigurationID: aiConfigId,
                    ProposerModelID: GetGraphActionString(params, 'ProposerModelID') ?? null,
                    FalsifierModelID: GetGraphActionString(params, 'FalsifierModelID') ?? null,
                    RequestForUserID: requestForUserId,
                    DryRun: dryRun,
                    AbortSignal: params.AbortSignal,
                },
                user,
                provider,
            );

            // H8 / R2-M8 / Opus R4-M12: Serialize an allowlisted, privacy-safe summary into ResultJSON
            // (including ProposalID + Kept only — omitting candidate titles, critiques, and note excerpts)
            // while preserving the full RunDreamingCycleResult strictly in memory on the action result.
            const safeResultSummary = {
                Executed: result.Executed,
                SkippedCode: result.SkippedCode ?? null,
                SkippedReason: result.SkippedReason ?? null,
                LearningCycleID: result.LearningCycleID,
                SamplesProcessed: result.SamplesProcessed,
                ProposalsGenerated: result.ProposalsGenerated,
                ProposalsFilteredOut: result.ProposalsFilteredOut,
                TotalCostUSD: result.TotalCostUSD,
                MaxCostUSD: result.MaxCostUSD,
                StoppedAtCostCap: result.StoppedAtCostCap,
                StoppedForUnknownCost: result.StoppedForUnknownCost,
                SampleScanLimitHit: result.SampleScanLimitHit,
                MaxSampleScanRows: result.MaxSampleScanRows,
                CapsHit: result.CapsHit,
                PromptRunIDs: result.PromptRunIDs,
                PartialFailureCount: result.PartialFailureCount ?? 0,
                Outcomes: result.Outcomes.map((o) => ({
                    ProposalID: o.ProposalID,
                    Kept: o.Kept,
                })),
            };

            SetGraphActionOutput(params, 'Executed', result.Executed);
            SetGraphActionOutput(params, 'LearningCycleID', result.LearningCycleID ?? '');
            SetGraphActionOutput(params, 'SamplesProcessed', result.SamplesProcessed);
            SetGraphActionOutput(params, 'ProposalsGenerated', result.ProposalsGenerated);
            SetGraphActionOutput(params, 'ProposalsFilteredOut', result.ProposalsFilteredOut);
            SetGraphActionOutput(params, 'TotalCostUSD', result.TotalCostUSD);
            SetGraphActionOutput(params, 'StoppedAtCostCap', result.StoppedAtCostCap);
            SetGraphActionOutput(params, 'PromptRunIDsJSON', JSON.stringify(result.PromptRunIDs));
            SetGraphActionOutput(params, 'ResultJSON', JSON.stringify(safeResultSummary));

            // Astra R15-M17 / Opus R15-M10: Surface lease/storage infrastructure failures explicitly instead of SKIPPED!
            if (result.InfrastructureError || result.SkippedCode === 'INFRASTRUCTURE_ERROR') {
                return {
                    Success: false,
                    ResultCode: 'INFRASTRUCTURE_ERROR',
                    Message: result.SkippedReason ?? 'Canon dreaming cycle failed due to lease or storage infrastructure error.',
                    DreamingResult: result,
                };
            }

            if (!result.Executed) {
                const isDisabled =
                    result.SkippedCode === 'DISABLED' ||
                    (result.SkippedCode === undefined && (result.SkippedReason ?? '').includes('dreamingEnabled = false'));
                return {
                    Success: true,
                    ResultCode: isDisabled ? 'DISABLED' : 'SKIPPED',
                    Message:
                        result.SkippedReason ??
                        (isDisabled ? 'Canon dreaming cycle is disabled.' : 'Canon dreaming cycle skipped ($0 no-op).'),
                    DreamingResult: result,
                };
            }

            if (result.StoppedForUnknownCost) {
                return {
                    Success: false,
                    ResultCode: 'UNKNOWN_COST_STOP',
                    Message: `Dreaming cycle stopped fail-closed due to unknown model cost (A2). Processed ${result.SamplesProcessed} sample(s).`,
                    DreamingResult: result,
                };
            }

            // Opus MEDIUM-7: Surface isolated sample/candidate failures explicitly instead of reporting clean SUCCESS.
            if ((result.PartialFailureCount ?? 0) > 0) {
                return {
                    Success: false,
                    ResultCode: 'PARTIAL_FAILURE',
                    Message:
                        `Dreaming cycle completed with ${result.PartialFailureCount} partial error(s) for agent '${agentId}': ` +
                        `${result.SamplesProcessed} sample(s) processed, ${result.ProposalsGenerated} proposal(s) generated, ` +
                        `total cost $${result.TotalCostUSD.toFixed(6)}.`,
                    DreamingResult: result,
                };
            }

            return {
                Success: true,
                ResultCode: result.StoppedAtCostCap ? 'COST_CAP_REACHED' : 'SUCCESS',
                Message:
                    `Dreaming cycle completed for agent '${agentId}': ${result.SamplesProcessed} sample(s), ` +
                    `${result.ProposalsGenerated} proposal(s) generated, ${result.ProposalsFilteredOut} filtered, ` +
                    `total cost $${result.TotalCostUSD.toFixed(6)}` +
                    (result.CapsHit.length > 0 ? ` (caps hit: ${result.CapsHit.join(', ')}).` : '.'),
                DreamingResult: result,
            };
        } catch (err: unknown) {
            // Opus R4-L2: Report any spend accrued prior to error/cancellation via TotalCostUSD output.
            const accruedSpend =
                err instanceof DreamingCycleExecutionError
                    ? err.SpentCostUSD
                    : err instanceof CanonGovernanceError && typeof err.AccruedCostUSD === 'number'
                      ? err.AccruedCostUSD
                      : 0;
            if (accruedSpend > 0) {
                SetGraphActionOutput(params, 'TotalCostUSD', accruedSpend);
            }
            if (params.AbortSignal?.aborted) {
                return {
                    Success: false,
                    ResultCode: 'CANCELLED',
                    Message: 'Run Canon Dreaming Cycle cancelled by AbortSignal.',
                };
            }
            const sanitized = LogAndSanitizeStepError(
                err,
                'RunCanonDreamingCycleAction',
                'Run Canon Dreaming Cycle encountered an unexpected error',
            );
            return {
                Success: false,
                ResultCode: sanitized.GovernanceCode
                    ? MapGovernanceErrorToWorkflowCode(sanitized.GovernanceCode)
                    : 'ERROR',
                Message: sanitized.SafeMessage,
            };
        }
    }
}
