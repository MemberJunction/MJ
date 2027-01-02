import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    IsOwnerOrSystemUser,
    LogError,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
} from '@memberjunction/core';
import { MJAIAgentRequestEntity, MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { INTER_AGENT_REQUEST_CREATE_OPERATION, RunWithInterAgentRequestScope } from '@memberjunction/ai-agents';
import { AIEngine } from '@memberjunction/aiengine';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    GetSafeActiveExecutingAgentID,
    ResolveAllowedApprovalAgentIds,
    ResolveCallerAnchoredTargetAgent,
    ResolveUserInfoForTemplateRouting,
    VerifyApprovedAgentRequest,
} from './chief-of-staff-approval-helper';


/**
 * Structured payload stored inside `MJAIAgentRequestEntity.Comments` (and reflected in `Request`)
 * for Chief-of-Staff-to-Chief-of-Staff or Chief-of-Staff-to-User follow-ups across workstreams.
 */
export interface InterAgentCoordinationEnvelope {
    protocolVersion: '1.0';
    interAgentCoordination: true;
    senderUserID: string;
    senderUserName: string;
    senderAgentID: string;
    senderAgentName?: string;
    targetUserID: string;
    targetAgentID?: string;
    targetAgentName?: string;
    deliveryMode?: 'InterAgent' | 'DirectUserRequest';
    workstreamKey?: string;
    taskID?: string;
    issueID?: string;
    subject: string;
    message: string;
    requestedFields?: string[];
    dueByISO?: string;
}

/**
 * Action that sends a structured inter-agent coordination request from the calling agent (defaulting
 * to the executing agent in `params.Context`, or Chief of Staff outside an agent run) to another user
 * or a specific target agent for that user via `MJ: AI Agent Requests`.
 *
 * Security & Policy Guardrails:
 * 1. Verifies the sender's `MJ: AI Agent User Policies` allows active follow-ups (`CoordinationMode`
 *    must not be `'Observer'`, and `AllowInterAgentCoordination` must not be `false`).
 * 2. Resolves the recipient's target agent (`TargetAgentID` / `TargetAgentName`, defaulting to
 *    Chief of Staff) and checks the recipient's policy for that agent: if active with
 *    `AllowInterAgentCoordination !== false`, marks `DeliveryMode = 'InterAgent'` so the recipient's
 *    target agent wakes on arrival; otherwise delivers as `'DirectUserRequest'`.
 */
@RegisterClass(BaseAction, 'Send Inter-Agent Request')
export class SendInterAgentRequestAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Send Inter-Agent Request requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            const rawTargetUserId = this.getStringParam(params, 'TargetUserID');
            const explicitTargetAgentRef = Boolean(
                this.getStringParam(params, 'TargetAgentID') || this.getStringParam(params, 'TargetAgentName')
            );
            const explicitRequestForUserId = this.getStringParam(params, 'RequestForUserID');
            const subject = this.getStringParam(params, 'Subject');
            const message =
                this.getStringParam(params, 'Message') ?? this.getStringParam(params, 'RequestBody');
            if ((!rawTargetUserId && !explicitTargetAgentRef) || !subject || !message) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: 'TargetUserID (or TargetAgentID/TargetAgentName), Subject, and Message (or RequestBody) are required parameters.',
                    Params: params.Params,
                };
            }

            await AIEngine.Instance.Config(false, contextUser);
            const senderResolution = this.resolveSenderAgent(params);
            if ('errorResult' in senderResolution) {
                return senderResolution.errorResult;
            }
            const senderAgent = senderResolution.agent;

            if (!(await AIEngine.Instance.CanUserRunAgent(senderAgent.ID, contextUser))) {
                return {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `User "${contextUser.Name || contextUser.ID}" does not have permission to run sender agent "${senderAgent.Name}".`,
                    Params: params.Params,
                };
            }

            // F-23: Verify caller has Create permission on MJ: AI Agent Requests (entity RBAC + read-only session gate)
            // before inspecting target policies or saving cross-user requests.
            const createAccessError = this.verifyCallerCanCreateAgentRequest(contextUser, params);
            if (createAccessError) {
                return createAccessError;
            }

            // When TargetUserID is omitted, infer from the target agent's OwnerUserID (or contextUser for same-user sibling agents)
            let targetUserId = rawTargetUserId;
            if (!targetUserId) {
                const prelimTarget = this.resolveRecipientAgent(params, senderAgent, '', contextUser);
                if ('errorResult' in prelimTarget) {
                    return prelimTarget.errorResult;
                }
                targetUserId = prelimTarget.agent.OwnerUserID ?? contextUser.ID;
            }

            const isSystemOrOwner = this.isSystemOrOwnerUser(contextUser);
            const effectiveRequestForUserId = explicitRequestForUserId
                ? isSystemOrOwner
                    ? explicitRequestForUserId
                    : contextUser.ID
                : targetUserId;

            const targetUserActive = await this.verifyActiveTargetUser(targetUserId, contextUser, params);
            if (!targetUserActive) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `TargetUserID "${targetUserId}" does not match an active MJ user.`,
                    Params: params.Params,
                };
            }

            const targetUserInfo = await ResolveUserInfoForTemplateRouting(
                targetUserId,
                contextUser,
                params.Provider ?? Metadata.Provider
            );
            const targetResolution = this.resolveRecipientAgent(params, senderAgent, targetUserId, contextUser, targetUserInfo);
            if ('errorResult' in targetResolution) {
                return targetResolution.errorResult;
            }
            const targetAgent = targetResolution.agent;

            const isCrossUserRequest = !UUIDsEqual(targetUserId, contextUser.ID);
            if (!isCrossUserRequest && UUIDsEqual(targetAgent.ID, senderAgent.ID)) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Agent "${senderAgent.Name}" cannot send an inter-agent request to itself.`,
                    Params: params.Params,
                };
            }

            const senderPolicyLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                senderAgent.ID,
                contextUser.ID,
                contextUser,
                { provider: params.Provider }
            );
            if (senderPolicyLookup.status === 'error') {
                return {
                    Success: false,
                    ResultCode: 'POLICY_LOOKUP_FAILED',
                    Message: `Failed to verify sender agent policy: ${senderPolicyLookup.errorMessage}`,
                    Params: params.Params,
                };
            }
            const senderPolicy = senderPolicyLookup.policy;
            // F-23: Fail closed when sender has no policy row — never skip sender guardrails.
            if (!senderPolicy) {
                return {
                    Success: false,
                    ResultCode: 'POLICY_DENIED',
                    Message: `No active "${ senderAgent.Name }" policy found for your account; configure an active policy with inter-agent coordination enabled before sending requests.`,
                    Params: params.Params,
                };
            }
            if (senderPolicy.Status === 'Disabled' || senderPolicy.Status === 'Paused') {
                return {
                    Success: false,
                    ResultCode: 'POLICY_DENIED',
                    Message: `Your "${ senderAgent.Name }" policy status is "${ senderPolicy.Status }".`,
                    Params: params.Params,
                };
            }
            if (senderPolicy.AllowInterAgentCoordination !== true) {
                return {
                    Success: false,
                    ResultCode: 'POLICY_DENIED',
                    Message: `Your "${ senderAgent.Name }" policy does not have AllowInterAgentCoordination enabled.`,
                    Params: params.Params,
                };
            }
            // Enforce sender agent's entity policy rules on MJ: AI Agent Requests Create without a redundant lookup.
            if (typeof AgentUserPolicyEngine.Instance.EvaluateEntityAccess === 'function') {
                const entityEval = AgentUserPolicyEngine.Instance.EvaluateEntityAccess({
                    entityName: 'MJ: AI Agent Requests',
                    operation: 'Create',
                    contextUser,
                    policy: senderPolicy,
                    provider: params.Provider,
                });
                if (entityEval.verdict === 'Deny') {
                    return {
                        Success: false,
                        ResultCode: 'POLICY_DENIED',
                        Message: entityEval.reason || 'Policy denies creating MJ: AI Agent Requests.',
                        Params: params.Params,
                    };
                }
            }
            if (isCrossUserRequest && senderPolicy.CoordinationMode === 'Observer') {
                return {
                    Success: false,
                    ResultCode: 'POLICY_APPROVAL_REQUIRED',
                    Message: `Your "${ senderAgent.Name }" CoordinationMode is "Observer" (tracks and reports only). Outbound follow-ups to other users require upgrading CoordinationMode to Coordinator/Autonomous or explicit approval.`,
                    Params: params.Params,
                };
            }
            const callingAgentId =
                (params.Context as { AgentID?: string } | undefined)?.AgentID?.trim() ||
                GetSafeActiveExecutingAgentID();
            const confirmedApprovalRequestId = this.getStringParam(params, 'ConfirmedApprovalRequestID');
            if (isCrossUserRequest && senderPolicy.CoordinationMode === 'Coordinator' && callingAgentId) {
                const approvalMd = params.Provider ?? Metadata.Provider;
                const allowedAgentIds = ResolveAllowedApprovalAgentIds(senderAgent.ID, callingAgentId);
                const approved = confirmedApprovalRequestId
                    ? await VerifyApprovedAgentRequest(
                          confirmedApprovalRequestId,
                          contextUser.ID,
                          allowedAgentIds,
                          contextUser,
                          approvalMd
                      )
                    : false;
                if (!approved) {
                    return {
                        Success: false,
                        ResultCode: 'APPROVAL_REQUIRED',
                        Message: `Your "${ senderAgent.Name }" CoordinationMode is "Coordinator". Present this outreach to ${contextUser.Name || 'the user'} for approval and re-invoke with a server-verified ConfirmedApprovalRequestID once approved.`,
                        Params: params.Params,
                    };
                }
            }

            const targetPolicyReadUser = this.resolveRequestSaveUser(contextUser, targetUserId);
            const targetPolicyLookup = await AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(
                targetAgent.ID,
                targetUserId,
                targetPolicyReadUser,
                { provider: params.Provider }
            );
            if (targetPolicyLookup.status === 'error') {
                return {
                    Success: false,
                    ResultCode: 'POLICY_LOOKUP_FAILED',
                    Message: `Failed to verify recipient agent policy: ${targetPolicyLookup.errorMessage}`,
                    Params: params.Params,
                };
            }
            const targetPolicy = targetPolicyLookup.policy;
            // F-23: Require explicit recipient opt-in (AllowInterAgentCoordination === true) and
            // sender allowlist compliance (when configured) before triggering an autonomous wake,
            // and never wake when RequestForUserID was pinned away from targetUserId.
            const requestTargetMatchesEnvelopeTarget = UUIDsEqual(effectiveRequestForUserId, targetUserId);
            const deliveryMode: 'InterAgent' | 'DirectUserRequest' =
                requestTargetMatchesEnvelopeTarget &&
                this.recipientPolicyAllowsInterAgentWake(targetPolicy, contextUser.ID, isCrossUserRequest)
                    ? 'InterAgent'
                    : 'DirectUserRequest';

            const priority = this.clampPriority(this.getNumericParam(params, 'Priority') ?? 50);
            const dueByISO = this.getStringParam(params, 'DueByISO');
            const workstreamKey = this.getStringParam(params, 'WorkstreamKey');
            const taskId = this.getStringParam(params, 'TaskID');
            const issueId = this.getStringParam(params, 'IssueID');
            const requestedFields = this.parseObjectParam<string[]>(params, 'RequestedFields');

            const envelope: InterAgentCoordinationEnvelope = {
                protocolVersion: '1.0',
                interAgentCoordination: true,
                senderUserID: contextUser.ID,
                senderUserName: contextUser.Name || contextUser.Email || contextUser.ID,
                senderAgentID: senderAgent.ID,
                senderAgentName: senderAgent.Name,
                targetUserID: effectiveRequestForUserId,
                targetAgentID: targetAgent.ID,
                targetAgentName: targetAgent.Name,
                deliveryMode,
                ...(workstreamKey ? { workstreamKey } : {}),
                ...(taskId ? { taskID: taskId } : {}),
                ...(issueId ? { issueID: issueId } : {}),
                subject,
                message,
                ...(requestedFields ? { requestedFields } : {}),
                ...(dueByISO ? { dueByISO } : {}),
            };

            const approvalTypeId = await AIEngine.Instance.ResolveAgentRequestTypeID('Approval', contextUser);
            if (!approvalTypeId) {
                return {
                    Success: false,
                    ResultCode: 'REQUEST_TYPE_NOT_FOUND',
                    Message: 'Agent request type "Approval" is not in metadata; cannot create the coordination request.',
                    Params: params.Params,
                };
            }

            const md = params.Provider ?? new Metadata();
            const requestSaveUser = this.resolveRequestSaveUser(contextUser, effectiveRequestForUserId);
            const requestEntity = await md.GetEntityObject<MJAIAgentRequestEntity>(
                'MJ: AI Agent Requests',
                requestSaveUser
            );
            requestEntity.AgentID = targetAgent.ID;
            requestEntity.RequestTypeID = approvalTypeId;
            requestEntity.RequestedAt = new Date();
            requestEntity.RequestForUserID = effectiveRequestForUserId;
            requestEntity.Status = 'Requested';
            requestEntity.Priority = priority;
            requestEntity.Request = `[${ senderAgent.Name } Follow-Up from ${ envelope.senderUserName }] ${ subject }\n\n${ message }`;
            requestEntity.Comments = JSON.stringify(envelope);
            if (dueByISO) {
                const parsedDue = new Date(dueByISO);
                if (!Number.isNaN(parsedDue.getTime())) {
                    requestEntity.ExpiresAt = parsedDue;
                }
            }

            // F-23 / H3: Save inside the verified server-only inter-agent scope so
            // MJAIAgentRequestEntityServer and AgentWakeTriggerService accept only action-originated requests.
            const saved = await this.runInVerifiedInterAgentScope(
                contextUser.ID,
                effectiveRequestForUserId,
                () => requestEntity.Save()
            );
            if (!saved) {
                const errMsg =
                    requestEntity.LatestResult?.CompleteMessage ?? 'Unknown error saving MJ: AI Agent Requests';
                return {
                    Success: false,
                    ResultCode: 'SAVE_FAILED',
                    Message: `Failed to create inter-agent coordination request: ${ errMsg }`,
                    Params: params.Params,
                };
            }

            // F-23: Return an opaque receipt without disclosing recipient DeliveryMode or
            // private derived TargetAgentID / TargetAgentName.
            this.setOutputParam(params, 'AgentRequestID', requestEntity.ID);
            this.setOutputParam(params, 'TargetUserID', targetUserId);
            this.setOutputParam(params, 'ReceiptStatus', 'Queued');

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Queued inter-agent coordination request (${ requestEntity.ID }) for user ${ targetUserId }.`,
                Params: params.Params,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`SendInterAgentRequestAction error: ${ message }`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Error sending inter-agent request: ${ message }`,
                Params: params.Params,
            };
        }
    }

    private async verifyActiveTargetUser(
        targetUserId: string,
        contextUser: UserInfo,
        params: RunActionParams
    ): Promise<boolean> {
        if (UUIDsEqual(contextUser.ID, targetUserId)) {
            return contextUser.IsActive !== false;
        }
        try {
            const cached = await UserCache.Instance.FindUser({ ID: targetUserId });
            if (cached) {
                return cached.IsActive !== false;
            }
        } catch (err) {
            LogError(
                `SendInterAgentRequestAction.verifyActiveTargetUser UserCache lookup failed for "${targetUserId}": ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
        const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
        const res = await rv.RunView<{ ID: string; IsActive?: boolean }>(
            {
                EntityName: 'MJ: Users',
                ExtraFilter: `ID='${EscapeSQLString(targetUserId)}' AND IsActive=1`,
                Fields: ['ID', 'IsActive'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser
        );
        return Boolean(
            res.Success &&
                Array.isArray(res.Results) &&
                res.Results.length > 0 &&
                res.Results[0].IsActive !== false
        );
    }

    private isSystemOrOwnerUser(user: UserInfo): boolean {
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return true;
        }
        const roles = user.UserRoles ?? [];
        return roles.some((r) => {
            const roleName = r.Role?.trim().toLowerCase();
            return roleName === 'system' || roleName === 'owner' || roleName === 'administrator';
        });
    }

    private resolveRequestSaveUser(contextUser: UserInfo, requestForUserId: string): UserInfo {
        if (UUIDsEqual(contextUser.ID, requestForUserId)) {
            return contextUser;
        }
        try {
            const systemUser = UserCache.Instance.GetSystemUser();
            if (systemUser) {
                return systemUser;
            }
        } catch (err) {
            LogError(
                `SendInterAgentRequestAction.resolveRequestSaveUser failed to read UserCache system user: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
        return contextUser;
    }

    private resolveSenderAgent(
        params: RunActionParams
    ): { agent: (typeof AIEngine.Instance.Agents)[number] } | { errorResult: ActionResultSimple } {
        const contextAgentId =
            (params.Context as { AgentID?: string } | undefined)?.AgentID?.trim() ||
            GetSafeActiveExecutingAgentID();
        const resolution = ResolveCallerAnchoredTargetAgent({
            Agents: AIEngine.Instance.Agents,
            CallingAgentId: contextAgentId,
            ExplicitAgentId: this.getStringParam(params, 'AgentID'),
            ExplicitAgentName: this.getStringParam(params, 'AgentName'),
            DefaultAgentName: 'Chief of Staff',
        });
        if (resolution.Status === 'resolved') {
            return { agent: resolution.Agent };
        }
        if (resolution.Status === 'denied') {
            return {
                errorResult: {
                    Success: false,
                    ResultCode: resolution.ResultCode,
                    Message: resolution.Message,
                    Params: params.Params,
                },
            };
        }
        return {
            errorResult: {
                Success: false,
                ResultCode: 'AGENT_NOT_FOUND',
                Message: `Agent "${resolution.RequestedLabel}" not found.`,
                Params: params.Params,
            },
        };
    }

    private verifyCallerCanCreateAgentRequest(
        contextUser: UserInfo,
        params: RunActionParams
    ): ActionResultSimple | null {
        if (
            typeof AgentUserPolicyEngine.Instance.IsActiveExecutingAgentReadOnly === 'function' &&
            AgentUserPolicyEngine.Instance.IsActiveExecutingAgentReadOnly()
        ) {
            return {
                Success: false,
                ResultCode: 'POLICY_DENIED',
                Message: "Active session ToolPolicy is 'read-only'; creating MJ: AI Agent Requests is denied.",
                Params: params.Params,
            };
        }
        const md = params.Provider ?? Metadata.Provider;
        const reqEntityInfo =
            md && typeof md.EntityByName === 'function' ? md.EntityByName('MJ: AI Agent Requests') : undefined;
        if (reqEntityInfo && typeof reqEntityInfo.GetUserPermisions === 'function') {
            const perms = reqEntityInfo.GetUserPermisions(contextUser);
            if (!perms?.CanCreate) {
                return {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: 'You do not have Create permission on MJ: AI Agent Requests.',
                    Params: params.Params,
                };
            }
        }
        return null;
    }

    private recipientPolicyAllowsInterAgentWake(
        targetPolicy: MJAIAgentUserPolicyEntity | null | undefined,
        senderUserId: string,
        isCrossUserRequest: boolean
    ): boolean {
        if (!targetPolicy || targetPolicy.Status !== 'Active' || targetPolicy.AllowInterAgentCoordination !== true) {
            return false;
        }
        if (!isCrossUserRequest) {
            return true;
        }
        const settingsObj: object | null =
            targetPolicy.SettingsObject && typeof targetPolicy.SettingsObject === 'object'
                ? targetPolicy.SettingsObject
                : typeof targetPolicy.Settings === 'string'
                  ? SafeJSONParse<Record<string, unknown>>(targetPolicy.Settings)
                  : targetPolicy.Settings && typeof targetPolicy.Settings === 'object'
                    ? targetPolicy.Settings
                    : null;
        const allowlist = settingsObj
            ? (Reflect.get(settingsObj, 'allowedInterAgentSenderUserIDs') ??
               Reflect.get(settingsObj, 'AllowedInterAgentSenderUserIDs'))
            : undefined;
        if (Array.isArray(allowlist) && allowlist.length > 0) {
            return allowlist.some((id) => typeof id === 'string' && UUIDsEqual(id, senderUserId));
        }
        return true;
    }

    private runInVerifiedInterAgentScope<T>(senderUserId: string, targetUserId: string, fn: () => T): T {
        if (typeof RunWithInterAgentRequestScope === 'function') {
            return RunWithInterAgentRequestScope(senderUserId, targetUserId, fn);
        }
        return ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: INTER_AGENT_REQUEST_CREATE_OPERATION ?? 'AI.SendInterAgentRequest.Create',
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: senderUserId,
                targetRecordId: targetUserId,
            },
            fn
        );
    }

    private isPrivateDerivedAgentOfAnotherUser(
        agent: (typeof AIEngine.Instance.Agents)[number],
        contextUser: UserInfo
    ): boolean {
        const isPersonalDerived = Boolean((agent.BaseAgentID || agent.ParentID) && agent.OwnerUserID);
        return isPersonalDerived && !UUIDsEqual(agent.OwnerUserID, contextUser.ID) && !IsOwnerOrSystemUser(contextUser);
    }

    private resolveRecipientAgent(
        params: RunActionParams,
        senderAgent: (typeof AIEngine.Instance.Agents)[number],
        targetUserId: string,
        contextUser: UserInfo,
        targetUserInfo?: UserInfo
    ): { agent: (typeof AIEngine.Instance.Agents)[number] } | { errorResult: ActionResultSimple } {
        const targetAgentId = this.getStringParam(params, 'TargetAgentID');
        const targetAgentName = this.getStringParam(params, 'TargetAgentName');
        const resolveForUser = (
            candidate: (typeof AIEngine.Instance.Agents)[number]
        ): (typeof AIEngine.Instance.Agents)[number] => {
            const isRootOrTemplate = !candidate.BaseAgentID || (candidate.InstantiationMode ?? 'None') !== 'None';
            if (isRootOrTemplate && targetUserId) {
                if (typeof AIEngine.Instance.ResolvePrimaryUserAgentInstance === 'function') {
                    const primary = AIEngine.Instance.ResolvePrimaryUserAgentInstance(candidate.ID, targetUserId);
                    if (primary) {
                        return primary;
                    }
                }
                if (targetUserInfo && typeof AIEngine.Instance.ResolveNearestTemplateFallback === 'function') {
                    const nearestTemplate = AIEngine.Instance.ResolveNearestTemplateFallback(candidate.ID, targetUserInfo);
                    if (nearestTemplate) {
                        return nearestTemplate;
                    }
                }
            }
            return candidate;
        };
        if (targetAgentName) {
            const preferredOwnerId = targetUserId || params.ContextUser?.ID || '';
            // Never let a caller discover or directly target another user's private derived agent by name.
            const matches = AIEngine.Instance.Agents.filter(
                (a) =>
                    a.Name.trim().toLowerCase() === targetAgentName.trim().toLowerCase() &&
                    !this.isPrivateDerivedAgentOfAnotherUser(a, contextUser)
            );
            const found =
                (preferredOwnerId
                    ? matches.find(
                          (a) =>
                              a.OwnerUserID &&
                              UUIDsEqual(a.OwnerUserID, preferredOwnerId) &&
                              (a.InstantiationMode ?? 'None') === 'None'
                      )
                    : undefined) ??
                (preferredOwnerId
                    ? matches.find((a) => a.OwnerUserID && UUIDsEqual(a.OwnerUserID, preferredOwnerId))
                    : undefined) ??
                matches[0];
            if (!found) {
                return {
                    errorResult: {
                        Success: false,
                        ResultCode: 'AGENT_NOT_FOUND',
                        Message: `Target agent "${ targetAgentName }" not found.`,
                        Params: params.Params,
                    },
                };
            }
            return { agent: resolveForUser(found) };
        }
        if (targetAgentId) {
            const found = AIEngine.Instance.Agents.find(
                (a) => UUIDsEqual(a.ID, targetAgentId) && !this.isPrivateDerivedAgentOfAnotherUser(a, contextUser)
            );
            if (!found) {
                return {
                    errorResult: {
                        Success: false,
                        ResultCode: 'AGENT_NOT_FOUND',
                        Message: `Target agent "${ targetAgentId }" not found.`,
                        Params: params.Params,
                    },
                };
            }
            return { agent: resolveForUser(found) };
        }
        const defaultCos = AIEngine.Instance.Agents.find(
            (a) => !a.BaseAgentID && a.Name.trim().toLowerCase() === 'chief of staff'
        );
        const fallback = defaultCos ?? (senderAgent.BaseAgentID
            ? AIEngine.Instance.GetRootAgent?.(senderAgent.ID) ?? senderAgent
            : senderAgent);
        return { agent: resolveForUser(fallback) };
    }

    private clampPriority(raw: number): number {
        return Math.max(1, Math.min(100, Math.round(raw)));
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
