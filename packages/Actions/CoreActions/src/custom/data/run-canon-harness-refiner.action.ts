/**
 * @fileoverview CoreAction `Run Canon Harness Refiner` (Wave 6 / Slice 6.3 / Follow-up Slice 2).
 *
 * Exposes {@link CanonHarnessRefinerService} as an MJ Action invoked on demand or by the disabled
 * `'Canon Harness Refiner'` scheduled job. Ships OFF (`canon.learning.harnessRefinerEnabled = false`),
 * enforces caller create permission on `MJ: AI Agent Learning Cycles` and
 * `MJ: AI Agent Learning Cycle Proposals` before making any model calls, enforces
 * `canon.learning.maxHarnessRefinerCostUSD` and D33 proposer/judge separation, and persists real
 * `MJ: AI Prompt Runs` IDs on the proposal ledger.
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RunWithPromptUsage } from './run-canon-dreaming-cycle.action';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CanonHarnessRefinerService,
    type RunHarnessRefinerResult,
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
const DEFAULT_PROBLEM_KEY = 'general-harness-refinement';
const DEFAULT_MODEL_FINGERPRINT = 'default';

export interface RunCanonHarnessRefinerActionResult extends ActionResultSimple {
    RefinerResult?: RunHarnessRefinerResult;
}

@RegisterClass(BaseAction, 'Run Canon Harness Refiner')
export class RunCanonHarnessRefinerAction extends BaseAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<RunCanonHarnessRefinerActionResult> {
        try {
            const user = params.ContextUser;
            const provider = params.Provider ?? user?.OwningProvider;
            if (!user || !provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT',
                    Message: 'Run Canon Harness Refiner requires an authenticated ContextUser with an OwningProvider.',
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

            const requestForUserId = GetGraphActionString(params, 'RequestForUserID') ?? null;
            if (
                requestForUserId &&
                !UUIDsEqual(requestForUserId, user.ID) &&
                !isOwnerOrSystemAdmin(user)
            ) {
                return {
                    Success: false,
                    ResultCode: 'ACCESS_DENIED',
                    Message: `Caller '${user.Name || user.ID}' cannot specify cross-user RequestForUserID '${requestForUserId}' without Owner or Administrator privileges.`,
                };
            }

            const targetAgent =
                GetGraphActionString(params, 'TargetAgentID') ??
                GetGraphActionString(params, 'TargetAgentName') ??
                GetGraphActionString(params, 'AgentID');
            if (!targetAgent) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'TargetAgentID (or TargetAgentName) is required to run Canon Harness Refiner.',
                };
            }

            const targetAgentId = await resolveTargetAgentId(targetAgent, user, provider);
            if (!targetAgentId) {
                return {
                    Success: false,
                    ResultCode: 'AGENT_NOT_FOUND',
                    Message: `AI Agent '${targetAgent}' was not found or is not accessible.`,
                };
            }

            const allowOverrides = isOwnerOrSystemAdmin(user);
            const aiConfigName = allowOverrides ? GetGraphActionString(params, 'AIConfigurationName') : undefined;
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

            const problemKey = GetGraphActionString(params, 'ProblemKey') ?? DEFAULT_PROBLEM_KEY;
            const problemSummary = GetGraphActionString(params, 'ProblemSummary');
            const modelFingerprint =
                GetGraphActionString(params, 'CurrentModelFingerprint') ?? DEFAULT_MODEL_FINGERPRINT;
            const minObservedEffect = GetGraphActionNumber(params, 'MinObservedEffect', NaN);
            const maxCost = allowOverrides ? GetGraphActionNumber(params, 'MaxCostUSD', NaN) : NaN;

            const service = new CanonHarnessRefinerService();
            const result = await RunWithPromptUsage(user, provider, () => service.RunRefinement(
                {
                    TargetAgentID: targetAgentId,
                    ProblemKey: problemKey,
                    ProblemSummary: problemSummary,
                    CurrentModelFingerprint: modelFingerprint,
                    CompanyID: GetGraphActionString(params, 'CompanyID') ?? null,
                    MinObservedEffect: Number.isFinite(minObservedEffect) ? minObservedEffect : undefined,
                    MaxCostUSD: Number.isFinite(maxCost) ? maxCost : undefined,
                    AIConfigurationID: aiConfigId,
                    ProposerModelID: allowOverrides ? GetGraphActionString(params, 'ProposerModelID') ?? null : null,
                    JudgeModelID: allowOverrides ? GetGraphActionString(params, 'JudgeModelID') ?? null : null,
                    RequestForUserID: requestForUserId,
                    DryRun: dryRun,
                },
                user,
                provider,
            ));

            SetGraphActionOutput(params, 'Executed', result.Executed);
            SetGraphActionOutput(params, 'LearningCycleID', result.LearningCycleID ?? '');
            SetGraphActionOutput(params, 'PriorMemoryCount', result.PriorMemoryCount);
            SetGraphActionOutput(params, 'ProposalsRecorded', result.ProposalsRecorded);
            SetGraphActionOutput(params, 'TotalCostUSD', result.TotalCostUSD);
            SetGraphActionOutput(params, 'StoppedAtCostCap', result.StoppedAtCostCap);
            SetGraphActionOutput(params, 'PromptRunIDsJSON', JSON.stringify(result.PromptRunIDs));
            SetGraphActionOutput(params, 'ResultJSON', JSON.stringify(result));

            if (!result.Executed) {
                return {
                    Success: true,
                    ResultCode: 'DISABLED',
                    Message: result.SkippedReason ?? 'Canon harness refiner is disabled.',
                    RefinerResult: result,
                };
            }

            if (result.StoppedForUnknownCost) {
                return {
                    Success: false,
                    ResultCode: 'UNKNOWN_COST_STOP',
                    Message: 'Harness refiner stopped fail-closed due to unknown model cost (A2).',
                    RefinerResult: result,
                };
            }

            return {
                Success: true,
                ResultCode: result.StoppedAtCostCap ? 'COST_CAP_REACHED' : 'SUCCESS',
                Message:
                    `Harness refiner completed for agent '${targetAgentId}' (problemKey='${problemKey}'): ` +
                    `${result.Outcomes.length} candidate(s) evaluated, ${result.ProposalsRecorded} recorded, ` +
                    `total cost $${result.TotalCostUSD.toFixed(6)}` +
                    (result.CapsHit.length > 0 ? ` (caps hit: ${result.CapsHit.join(', ')}).` : '.'),
                RefinerResult: result,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonHarnessRefinerAction failed: ${msg}`);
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
    // and samples agent runs/memory.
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
        throw new Error(`RunCanonHarnessRefinerAction: failed resolving agent '${trimmed}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    return res.Results?.[0]?.ID ?? null;
}
