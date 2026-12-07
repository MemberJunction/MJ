import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { IMetadataProvider, LogError, Metadata, RunView } from '@memberjunction/core';
import {
    MJAIAgentRhythmTemplateEntity,
    MJUserRoutineEntity,
    MJUserRoutineEntity_IRoutineWakeConfiguration,
} from '@memberjunction/core-entities';
import {
    CheckActivePolicyForAgentAndUser,
    LookupActiveRhythmTemplateForWorkstream,
    ResolveAgentConfigurationIDInput,
    ResolveRoutineSeededAgentConfigurationID,
} from '@memberjunction/ai-agents';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    DoesAgentMatchNameOrPrototype,
    GetSafeActiveExecutingAgentID,
    ResolveAllowedApprovalAgentIds,
    VerifyActiveRhythmTemplate,
    VerifyApprovedAgentRequest,
} from './chief-of-staff-approval-helper';

/**
 * Action that allows an autonomous agent (such as the Chief of Staff agent) to self-schedule
 * or update its next wake row in `MJ: User Routines` (`RoutineType = 'AgentWake'`).
 *
 * Security invariants:
 * - Always runs under `params.ContextUser` and scopes `UserRoutine.UserID = params.ContextUser.ID`.
 * - Verify the user has `CanUserRunAgent` permission for the target agent before scheduling.
 * - Upserts by `(UserID, TargetID, WorkstreamKey)` so each workstream maintains a single clean
 *   `AgentWake` routine row rather than accumulating orphaned rows.
 */
@RegisterClass(BaseAction, 'Schedule Next Agent Wake')
export class ScheduleNextAgentWakeAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Schedule Next Agent Wake requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            const agentResolution = await this.resolveTargetAgent(params);
            if ('errorResult' in agentResolution) {
                return agentResolution.errorResult;
            }
            const { agentId, agentName } = agentResolution;

            const workstreamKey = (this.getStringParam(params, 'WorkstreamKey') ?? 'default').trim() || 'default';
            const cronExpression = this.getStringParam(params, 'CronExpression');
            const scheduleMode = this.resolveScheduleMode(this.getStringParam(params, 'ScheduleMode'), cronExpression);
            const status = this.resolveRoutineStatus(this.getStringParam(params, 'Status'));
            const timezone = this.getStringParam(params, 'Timezone') ?? 'UTC';
            const wakeReason = this.getStringParam(params, 'WakeReason') ?? `Scheduled wake for ${ workstreamKey }`;
            const initialMessage =
                this.getStringParam(params, 'InitialMessage') ??
                `[AgentWake:${ workstreamKey }] Resume workstream "${ workstreamKey }": ${ wakeReason }`;
            const conversationId = this.getStringParam(params, 'ConversationID');

            const nextRunAt = this.resolveNextRunAt(params, scheduleMode, cronExpression);
            if (scheduleMode === 'OneShot' && !nextRunAt && status === 'Active') {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: 'OneShot AgentWake routines require either WakeAtISO or WakeInMinutes.',
                    Params: params.Params,
                };
            }
            if (scheduleMode === 'Recurring' && (!cronExpression || cronExpression.trim().length === 0)) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: 'Recurring AgentWake routines require a valid CronExpression.',
                    Params: params.Params,
                };
            }

            const md: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const policyEval = await CheckActivePolicyForAgentAndUser(
                agentId,
                contextUser.ID,
                contextUser,
                { provider: md, preferCache: true }
            );
            if (!policyEval.Allowed) {
                return {
                    Success: false,
                    ResultCode: 'POLICY_DENIED',
                    Message: policyEval.Reason,
                    Params: params.Params,
                };
            }

            const fallbackWakeConfig =
                this.parseObjectParam<Record<string, unknown>>(params, 'WakeConfigurationJSON') ?? null;
            const resumeState =
                this.parseObjectParam<Record<string, unknown>>(params, 'ResumeState') ??
                (fallbackWakeConfig && typeof fallbackWakeConfig['resumeState'] === 'object' && fallbackWakeConfig['resumeState'] !== null
                    ? (fallbackWakeConfig['resumeState'] as Record<string, unknown>)
                    : {});
            const rawWatchedEntities =
                this.parseObjectParam<Array<Record<string, unknown>>>(params, 'WatchedEntities') ??
                (fallbackWakeConfig && Array.isArray(fallbackWakeConfig['watchedEntities'])
                    ? (fallbackWakeConfig['watchedEntities'] as Array<Record<string, unknown>>)
                    : null);
            const rawWakeGate =
                this.parseObjectParam<Record<string, unknown>>(params, 'WakeGate') ??
                (fallbackWakeConfig && typeof fallbackWakeConfig['wakeGate'] === 'object' && fallbackWakeConfig['wakeGate'] !== null
                    ? (fallbackWakeConfig['wakeGate'] as Record<string, unknown>)
                    : null);

            const watchedEntities = rawWatchedEntities ? this.normalizeWatchedEntities(rawWatchedEntities) : null;
            const wakeGate = rawWakeGate ? this.normalizeWakeGate(rawWakeGate) : null;

            const wakeConfig: MJUserRoutineEntity_IRoutineWakeConfiguration = {
                workstreamKey,
                wakeReason,
                resumeState,
                ...(watchedEntities ? { watchedEntities } : {}),
                ...(wakeGate ? { wakeGate } : {}),
            };

            const rhythmTemplateId = this.getStringParam(params, 'RhythmTemplateID');
            let verifiedTemplate: MJAIAgentRhythmTemplateEntity | null = null;
            if (rhythmTemplateId) {
                verifiedTemplate = await VerifyActiveRhythmTemplate(
                    rhythmTemplateId,
                    agentId,
                    contextUser,
                    md
                );
                if (!verifiedTemplate) {
                    return {
                        Success: false,
                        ResultCode: 'VALIDATION_ERROR',
                        Message: `RhythmTemplateID "${rhythmTemplateId}" does not match an Active MJ: AI Agent Rhythm Templates row for agent "${agentName}".`,
                        Params: params.Params,
                    };
                }
                resumeState['rhythmTemplateID'] = verifiedTemplate.ID;
            }

            const hasExplicitConfigParam = params.Params.some(
                (p) => p.Name.trim().toLowerCase() === 'agentconfigurationid'
            );
            const rawAgentConfigID = hasExplicitConfigParam
                ? (this.getStringParam(params, 'AgentConfigurationID') ?? null)
                : undefined;
            const rawModelTier = this.getStringParam(params, 'ModelTier');
            const configResolution = await ResolveAgentConfigurationIDInput({
                agentConfigurationID: rawAgentConfigID,
                modelTier: rawModelTier,
                contextUser,
                metadataProvider: md,
            });
            if (configResolution.ErrorMessage) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: configResolution.ErrorMessage,
                    Params: params.Params,
                };
            }

            const existingRoutine = await this.findExistingWakeRoutine(
                contextUser.ID,
                agentId,
                workstreamKey,
                params
            );

            // Code-enforced recurring routine gate: during an agent run, the agent may NOT
            // unilaterally create a brand-new Recurring routine without a server-verified
            // Approved `MJ: AI Agent Requests` record (`ConfirmedApprovalRequestID`).
            // Self-attested `ConfirmedByUser = true` and unverified `RhythmTemplateID` strings
            // are NEVER accepted as proof of user confirmation inside agent context.
            // Direct human/UI calls (outside agent context) and updating existing routines or
            // creating OneShot/Adaptive wakes remain allowed.
            const callingAgentId =
                (params.Context as { AgentID?: string } | undefined)?.AgentID?.trim() ||
                GetSafeActiveExecutingAgentID();
            const confirmedApprovalRequestId = this.getStringParam(params, 'ConfirmedApprovalRequestID');
            if (scheduleMode === 'Recurring' && !existingRoutine && callingAgentId) {
                const allowedAgentIds = ResolveAllowedApprovalAgentIds(agentId, callingAgentId);
                const approved = confirmedApprovalRequestId
                    ? await VerifyApprovedAgentRequest(
                          confirmedApprovalRequestId,
                          contextUser.ID,
                          allowedAgentIds,
                          contextUser,
                          md
                      )
                    : false;
                if (!approved) {
                    return {
                        Success: false,
                        ResultCode: 'APPROVAL_REQUIRED',
                        Message:
                            'Agents cannot create new Recurring routines without a server-verified approved MJ: AI Agent Requests record (ConfirmedApprovalRequestID). Offer the rhythm or cadence to the user and re-invoke with ConfirmedApprovalRequestID after approval.',
                        Params: params.Params,
                    };
                }
            }

            const entityMd = params.Provider ?? new Metadata();
            const routine =
                existingRoutine ??
                (await entityMd.GetEntityObject<MJUserRoutineEntity>('MJ: User Routines', contextUser));

            const effectiveCronExpression = this.resolveEffectiveCronExpression(
                params,
                scheduleMode,
                cronExpression
            );

            routine.UserID = contextUser.ID;
            routine.Name = `${ agentName } — Wake (${ workstreamKey })`;
            routine.Description = wakeReason;
            routine.Status = status;
            routine.RoutineType = 'AgentWake';
            routine.ScheduleMode = scheduleMode;
            routine.TargetType = 'Agent';
            routine.TargetID = agentId;
            routine.Timezone = timezone;
            routine.CronExpression = effectiveCronExpression;
            routine.InitialMessage = initialMessage;
            routine.StartingPayload = JSON.stringify({
                workstreamKey,
                wakeReason,
                resumeState,
            });
            routine.WakeConfigurationObject = wakeConfig;
            if (!existingRoutine) {
                let templateDefaultConfigID = verifiedTemplate?.DefaultAgentConfigurationID ?? null;
                if (!templateDefaultConfigID && !configResolution.Provided && workstreamKey !== 'default') {
                    const matchedTemplate = await LookupActiveRhythmTemplateForWorkstream({
                        agentID: agentId,
                        workstreamKey,
                        contextUser,
                        metadataProvider: md,
                    });
                    templateDefaultConfigID = matchedTemplate?.DefaultAgentConfigurationID ?? null;
                }
                routine.AgentConfigurationID = await ResolveRoutineSeededAgentConfigurationID({
                    explicitAgentConfigurationID: configResolution.Provided
                        ? configResolution.ConfigurationID
                        : undefined,
                    templateDefaultAgentConfigurationID: templateDefaultConfigID,
                    workstreamKey,
                    contextUser,
                    metadataProvider: md,
                });
            } else if (configResolution.Provided) {
                routine.AgentConfigurationID = configResolution.ConfigurationID;
            }
            if (nextRunAt) {
                routine.NextRunAt = nextRunAt;
            }
            if (conversationId) {
                routine.ConversationID = conversationId;
            }
            // When ConversationID is omitted, routine.ConversationID stays null so
            // UserRoutineDispatcherDriver.EnsureRoutineConversation dynamically resolves the
            // effective agent instance's current home conversation at dispatch time (redirecting
            // automatically if the user changes their home conversation before the wake fires).

            const saved = await routine.Save();
            if (!saved) {
                const errMsg = routine.LatestResult?.CompleteMessage ?? 'Unknown error saving MJ: User Routines row';
                return {
                    Success: false,
                    ResultCode: 'SAVE_FAILED',
                    Message: `Failed to save AgentWake routine: ${ errMsg }`,
                    Params: params.Params,
                };
            }

            this.setOutputParam(params, 'RoutineID', routine.ID);
            this.setOutputParam(params, 'NextRunAt', routine.NextRunAt ? routine.NextRunAt.toISOString() : null);
            this.setOutputParam(params, 'ScheduledWakeTime', routine.NextRunAt ? routine.NextRunAt.toISOString() : null);
            this.setOutputParam(params, 'ScheduleMode', routine.ScheduleMode);
            this.setOutputParam(params, 'WorkstreamKey', workstreamKey);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Scheduled ${ routine.ScheduleMode } AgentWake routine "${ routine.Name }" (ID: ${ routine.ID })${
                    routine.NextRunAt ? ` for ${ routine.NextRunAt.toISOString() }` : ''
                }.`,
                Params: params.Params,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`ScheduleNextAgentWakeAction error: ${ message }`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error scheduling agent wake: ${ message }`,
                Params: params.Params,
            };
        }
    }

    private async resolveTargetAgent(
        params: RunActionParams
    ): Promise<{ agentId: string; agentName: string } | { errorResult: ActionResultSimple }> {
        await AIEngine.Instance.Config(false, params.ContextUser);
        const rawId = this.getStringParam(params, 'AgentID');
        const rawName = this.getStringParam(params, 'AgentName');
        const contextAgentId =
            (params.Context as { AgentID?: string } | undefined)?.AgentID?.trim() ||
            GetSafeActiveExecutingAgentID();
        const allAgents = AIEngine.Instance.Agents;
        const byId = rawId ? allAgents.find((a) => UUIDsEqual(a.ID, rawId)) : undefined;

        let agent: (typeof allAgents)[number] | undefined;
        let requestedLabel: string;

        if (byId) {
            requestedLabel = rawId!;
            agent = byId;
        } else if (
            contextAgentId &&
            (!rawName || DoesAgentMatchNameOrPrototype(contextAgentId, rawName, allAgents))
        ) {
            requestedLabel = rawName ?? contextAgentId;
            agent = allAgents.find((a) => UUIDsEqual(a.ID, contextAgentId));
        } else if (rawName) {
            requestedLabel = rawName;
            agent =
                (typeof AIEngine.Instance.ResolveAgentForUser === 'function'
                    ? AIEngine.Instance.ResolveAgentForUser(rawName, params.ContextUser)
                    : undefined) ??
                allAgents.find((a) => a.Name.trim().toLowerCase() === rawName.trim().toLowerCase());
        } else {
            const defaultCos = !contextAgentId
                ? (typeof AIEngine.Instance.ResolveAgentForUser === 'function'
                      ? AIEngine.Instance.ResolveAgentForUser('Chief of Staff', params.ContextUser)
                      : undefined) ??
                  allAgents.find((a) => a.Name.trim().toLowerCase() === 'chief of staff')
                : undefined;
            agent = defaultCos;
            requestedLabel = rawId ?? contextAgentId ?? 'Chief of Staff';
        }

        if (!agent) {
            return {
                errorResult: {
                    Success: false,
                    ResultCode: 'AGENT_NOT_FOUND',
                    Message: `Target agent ${ requestedLabel } not found.`,
                    Params: params.Params,
                },
            };
        }

        if (!AIEngine.Instance.CanUserRunAgent(agent.ID, params.ContextUser)) {
            return {
                errorResult: {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `User ${ params.ContextUser.Email || params.ContextUser.ID } does not have permission to run agent "${ agent.Name }".`,
                    Params: params.Params,
                },
            };
        }

        return { agentId: agent.ID, agentName: agent.Name };
    }

    /**
     * Normalizes watched-entity rules so legacy prompt field names (`filter`, `trackChangesOnly`)
     * map cleanly onto `RoutineWatchedEntityRule` (`extraFilter`, `includeRecordChanges`).
     */
    private normalizeWatchedEntities(
        rawRules: Array<Record<string, unknown>>
    ): NonNullable<MJUserRoutineEntity_IRoutineWakeConfiguration['watchedEntities']> {
        return rawRules
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map((item) => {
                const clone: Record<string, unknown> = { ...item };
                const existingExtraFilter = typeof clone['extraFilter'] === 'string' ? clone['extraFilter'].trim() : '';
                const legacyFilter = typeof clone['filter'] === 'string' ? clone['filter'].trim() : '';
                if (!existingExtraFilter && legacyFilter) {
                    clone['extraFilter'] = legacyFilter;
                }
                delete clone['filter'];

                if (clone['includeRecordChanges'] === undefined && typeof clone['trackChangesOnly'] === 'boolean') {
                    clone['includeRecordChanges'] = clone['trackChangesOnly'];
                }
                delete clone['trackChangesOnly'];

                return clone as unknown as NonNullable<MJUserRoutineEntity_IRoutineWakeConfiguration['watchedEntities']>[number];
            });
    }

    /**
     * Normalizes wake-gate settings so legacy prompt field names (`TotalChangedRecords` in
     * `tier1Expression` and `tier2DecisionQuestion`) map onto `WakeGateEvaluator`'s canonical shape.
     */
    private normalizeWakeGate(
        rawGate: Record<string, unknown>
    ): NonNullable<MJUserRoutineEntity_IRoutineWakeConfiguration['wakeGate']> {
        const clone: Record<string, unknown> = { ...rawGate };
        if (typeof clone['tier1Expression'] === 'string') {
            clone['tier1Expression'] = clone['tier1Expression'].replace(/\bTotalChangedRecords\b/g, 'totalChangedCount');
        }
        const legacyQuestion =
            typeof clone['tier2DecisionQuestion'] === 'string' ? clone['tier2DecisionQuestion'].trim() : '';
        if (legacyQuestion && (clone['tier2Decision'] === undefined || clone['tier2Decision'] === null)) {
            clone['tier2Decision'] = { question: legacyQuestion };
        }
        delete clone['tier2DecisionQuestion'];
        return clone as unknown as NonNullable<MJUserRoutineEntity_IRoutineWakeConfiguration['wakeGate']>;
    }

    private async findExistingWakeRoutine(
        userId: string,
        agentId: string,
        workstreamKey: string,
        params: RunActionParams
    ): Promise<MJUserRoutineEntity | null> {
        const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
        const safeUser = EscapeSQLString(userId);
        const safeAgent = EscapeSQLString(agentId);
        const res = await rv.RunView<MJUserRoutineEntity>(
            {
                EntityName: 'MJ: User Routines',
                ExtraFilter: `UserID='${ safeUser }' AND RoutineType='AgentWake' AND TargetType='Agent' AND TargetID='${ safeAgent }'`,
                ResultType: 'entity_object',
            },
            params.ContextUser
        );
        if (!res.Success || !res.Results?.length) {
            return null;
        }
        for (const candidate of res.Results) {
            const cfg =
                candidate.WakeConfigurationObject ??
                (candidate.WakeConfiguration
                    ? SafeJSONParse<MJUserRoutineEntity_IRoutineWakeConfiguration>(candidate.WakeConfiguration)
                    : null);
            if ((cfg?.workstreamKey ?? 'default').toLowerCase() === workstreamKey.toLowerCase()) {
                return candidate;
            }
        }
        return null;
    }

    private resolveScheduleMode(
        raw: string | null,
        cronExpression: string | null
    ): MJUserRoutineEntity['ScheduleMode'] {
        const normalized = raw?.trim().toLowerCase();
        if (normalized === 'oneshot' || normalized === 'one-shot') {
            return 'OneShot';
        }
        if (normalized === 'recurring' || normalized === 'scheduled' || normalized === 'cron') {
            return 'Recurring';
        }
        if (normalized === 'adaptive') {
            return 'Adaptive';
        }
        if (cronExpression && cronExpression.trim().length > 0) {
            return 'Recurring';
        }
        return 'Adaptive';
    }

    private resolveRoutineStatus(raw: string | null): MJUserRoutineEntity['Status'] {
        if (raw === 'Active' || raw === 'Paused' || raw === 'Disabled') {
            return raw;
        }
        return 'Active';
    }

    /**
     * Ensures `Adaptive` routines always carry a non-null `CronExpression` so the periodic
     * adaptive check-in loop has a valid cadence AND satisfies `CK_UserRoutine_CronOrOneShot`
     * (`[ScheduleMode] = 'OneShot' OR [CronExpression] IS NOT NULL`).
     */
    private resolveEffectiveCronExpression(
        params: RunActionParams,
        scheduleMode: MJUserRoutineEntity['ScheduleMode'],
        cronExpression: string | null
    ): string | null {
        if (cronExpression && cronExpression.trim().length > 0) {
            return cronExpression.trim();
        }
        if (scheduleMode !== 'Adaptive') {
            return null;
        }
        const wakeInMinutes =
            this.getNumericParam(params, 'WakeInMinutes') ?? this.getNumericParam(params, 'DelayMinutes');
        if (wakeInMinutes != null && wakeInMinutes >= 1 && wakeInMinutes <= 59) {
            return `*/${ Math.max(1, Math.round(wakeInMinutes)) } * * * *`;
        }
        if (wakeInMinutes != null && wakeInMinutes >= 60 && wakeInMinutes < 1440) {
            const hours = Math.min(23, Math.max(1, Math.round(wakeInMinutes / 60)));
            return hours === 1 ? '0 * * * *' : `0 */${ hours } * * *`;
        }
        return '0 * * * *';
    }

    private resolveNextRunAt(
        params: RunActionParams,
        scheduleMode: MJUserRoutineEntity['ScheduleMode'],
        cronExpression: string | null
    ): Date | null {
        // NextWakeAt and DelayMinutes are the names the action's metadata declares; WakeAtISO and
        // WakeInMinutes are the names the Chief of Staff prompt uses. Both pairs are accepted.
        const wakeAtISO = this.getStringParam(params, 'WakeAtISO') ?? this.getStringParam(params, 'NextWakeAt');
        if (wakeAtISO) {
            const parsed = new Date(wakeAtISO);
            if (!Number.isNaN(parsed.getTime())) {
                return parsed;
            }
        }
        const wakeInMinutes = this.getNumericParam(params, 'WakeInMinutes') ?? this.getNumericParam(params, 'DelayMinutes');
        if (wakeInMinutes != null && wakeInMinutes > 0) {
            return new Date(Date.now() + Math.round(wakeInMinutes * 60_000));
        }
        if (scheduleMode === 'Adaptive' && (!cronExpression || cronExpression.trim().length === 0)) {
            // Default adaptive check-in interval: 60 minutes if neither WakeAtISO, WakeInMinutes, nor CronExpression was supplied
            return new Date(Date.now() + 60 * 60_000);
        }
        return null;
    }

    private getParamValue(params: RunActionParams, name: string): unknown {
        const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
        return found?.Value;
    }

    private getStringParam(params: RunActionParams, name: string): string | null {
        const val = this.getParamValue(params, name);
        if (val == null) return null;
        const str = String(val).trim();
        return str.length > 0 ? str : null;
    }

    private getBooleanParam(params: RunActionParams, name: string): boolean {
        const val = this.getParamValue(params, name);
        if (val == null) return false;
        if (typeof val === 'boolean') return val;
        const normalized = String(val).trim().toLowerCase();
        return normalized === 'true' || normalized === '1' || normalized === 'yes';
    }

    private getNumericParam(params: RunActionParams, name: string): number | null {
        const val = this.getParamValue(params, name);
        if (val == null || val === '') return null;
        const num = typeof val === 'number' ? val : Number(val);
        return Number.isFinite(num) ? num : null;
    }

    private parseObjectParam<T>(params: RunActionParams, name: string): T | null {
        const val = this.getParamValue(params, name);
        if (val == null) return null;
        if (typeof val === 'object') return val as T;
        if (typeof val === 'string') {
            return SafeJSONParse<T>(val) ?? null;
        }
        return null;
    }

    private setOutputParam(params: RunActionParams, name: string, value: unknown): void {
        const existing = params.Params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
        if (existing) {
            existing.Value = value;
        } else {
            const outParam: ActionParam = {
                Name: name,
                Value: value,
                Type: 'Output',
            };
            params.Params.push(outParam);
        }
    }
}
