/**
 * @fileoverview CoreAction `Run Canon Dreaming Cycle` (Wave 6 / Slice 6.3 / Follow-up Slice 2).
 *
 * Exposes {@link CanonDreamingCycleService} as an MJ Action invoked on demand or by the disabled
 * `'Canon Dreaming Cycle'` scheduled job. Ships OFF (`canon.learning.dreamingEnabled = false`),
 * enforces caller create permission on `MJ: AI Agent Learning Cycles` and
 * `MJ: AI Agent Learning Cycle Proposals` before executing any model calls, and runs managed
 * prompts through `AIPromptRunner` with D33 proposer/falsifier separation and cost-cap enforcement.
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CanonDreamingCycleService,
    type RunDreamingCycleResult,
} from '@memberjunction/ai-agents';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { PROPOSAL_LEDGER_ENTITY, type MJAIAgentEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AI_AGENTS_ENTITY = 'MJ: AI Agents';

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
            const authDenial = checkLearningCycleAuthorization(user, provider);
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
                checkCrossUserScopeAuthorization(scopedUserId, 'UserID', user) ??
                checkCrossUserScopeAuthorization(requestForUserId, 'RequestForUserID', user);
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

            const agentId = await resolveTargetAgentId(agentIdOrName, user, provider);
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
                await AIEngine.Instance.Config(false, user, provider);
                const match = AIEngine.Instance.Configurations?.find(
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

            const maxCost = GetGraphActionNumber(params, 'MaxCostUSD', NaN);
            const minGateProb = GetGraphActionNumber(params, 'MinGateProbability', NaN);
            const maxSamples = GetGraphActionNumber(params, 'MaxSamples', NaN);
            const maxSampleScanRows = GetGraphActionNumber(params, 'MaxSampleScanRows', NaN);

            const service = new CanonDreamingCycleService();
            const result = await service.RunCycle(
                {
                    AgentID: agentId,
                    CompanyID: GetGraphActionString(params, 'CompanyID') ?? null,
                    UserID: scopedUserId,
                    MaxCostUSD: Number.isFinite(maxCost) ? maxCost : undefined,
                    MinGateProbability: Number.isFinite(minGateProb) ? minGateProb : undefined,
                    MaxSamples: Number.isFinite(maxSamples) ? maxSamples : undefined,
                    MaxSampleScanRows: Number.isFinite(maxSampleScanRows) ? maxSampleScanRows : undefined,
                    AIConfigurationID: aiConfigId,
                    ProposerModelID: GetGraphActionString(params, 'ProposerModelID') ?? null,
                    FalsifierModelID: GetGraphActionString(params, 'FalsifierModelID') ?? null,
                    RequestForUserID: requestForUserId,
                    DryRun: dryRun,
                },
                user,
                provider,
            );

            SetGraphActionOutput(params, 'Executed', result.Executed);
            SetGraphActionOutput(params, 'LearningCycleID', result.LearningCycleID ?? '');
            SetGraphActionOutput(params, 'SamplesProcessed', result.SamplesProcessed);
            SetGraphActionOutput(params, 'ProposalsGenerated', result.ProposalsGenerated);
            SetGraphActionOutput(params, 'ProposalsFilteredOut', result.ProposalsFilteredOut);
            SetGraphActionOutput(params, 'TotalCostUSD', result.TotalCostUSD);
            SetGraphActionOutput(params, 'StoppedAtCostCap', result.StoppedAtCostCap);
            SetGraphActionOutput(params, 'PromptRunIDsJSON', JSON.stringify(result.PromptRunIDs));
            SetGraphActionOutput(params, 'ResultJSON', JSON.stringify(result));

            if (!result.Executed) {
                return {
                    Success: true,
                    ResultCode: 'DISABLED',
                    Message: result.SkippedReason ?? 'Canon dreaming cycle is disabled.',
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
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonDreamingCycleAction failed: ${msg}`);
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: msg,
            };
        }
    }
}

function isOwnerOrSystemAdmin(user: UserInfo): boolean {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((r) => {
        const roleName = (r.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'system administrator';
    });
}

function checkCrossUserScopeAuthorization(
    targetUserId: string | null,
    fieldName: 'UserID' | 'RequestForUserID',
    user: UserInfo,
): string | null {
    const trimmed = targetUserId?.trim() ?? '';
    if (trimmed.length === 0) {
        return null;
    }
    if (!UUIDsEqual(trimmed, user.ID) && !isOwnerOrSystemAdmin(user)) {
        return `Caller '${user.Name || user.ID}' cannot specify cross-user ${fieldName} '${trimmed}' without Owner or Administrator privileges.`;
    }
    return null;
}

function checkLearningCycleAuthorization(
    user: UserInfo,
    provider: IMetadataProvider,
): string | null {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return null;
    }
    const cycleEntity = provider.EntityByName?.(LEARNING_CYCLES_ENTITY);
    const proposalEntity = provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY);
    if (!cycleEntity || !proposalEntity) {
        return `Required metadata for '${LEARNING_CYCLES_ENTITY}' or '${PROPOSAL_LEDGER_ENTITY}' is unavailable.`;
    }
    const cyclePerms = cycleEntity.GetUserPermisions(user);
    const proposalPerms = proposalEntity.GetUserPermisions(user);
    // Require Create permission even when DryRun=true because DryRun executes live managed LLM prompts
    // and samples agent runs/notes.
    if (!cyclePerms.CanCreate || !proposalPerms.CanCreate) {
        return `Caller '${user.Name || user.ID}' lacks Create permission on '${LEARNING_CYCLES_ENTITY}' or '${PROPOSAL_LEDGER_ENTITY}'.`;
    }
    return null;
}

async function resolveTargetAgentId(
    agentIdOrName: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const trimmed = agentIdOrName.trim();
    const rv = RunView.FromMetadataProvider(provider);
    const filter = IsValidUUID(trimmed)
        ? `[ID] = '${EscapeSQLString(trimmed)}'`
        : `[Name] = '${EscapeSQLString(trimmed)}'`;
    const res = await rv.RunView<Pick<MJAIAgentEntity, 'ID'>>(
        {
            EntityName: AI_AGENTS_ENTITY,
            Fields: ['ID'],
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!res.Success) {
        throw new Error(`RunCanonDreamingCycleAction: failed resolving agent '${trimmed}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    return res.Results?.[0]?.ID ?? null;
}
