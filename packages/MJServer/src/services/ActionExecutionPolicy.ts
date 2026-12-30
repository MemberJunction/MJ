import type { ActionAuthorizationRequest, ActionExecutionPolicy } from '@memberjunction/actions';
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { GetActiveExecutingAgentID } from '@memberjunction/ai-agents';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { RunView, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

async function matchesAgent(request: ActionAuthorizationRequest, reader: UserInfo): Promise<boolean> {
    const { AgentID, ActionID, Principal } = request;
    if (!AgentID || !IsValidUUID(AgentID) || !IsValidUUID(ActionID) ||
        !UUIDsEqual(GetActiveExecutingAgentID(), AgentID) ||
        !await AIAgentPermissionHelper.HasPermission(AgentID, Principal.User, 'run')) {
        return false;
    }

    const rv = RunView.FromMetadataProvider(Principal.Provider);
    const agents = await rv.RunView<{ ID: string; Status: string }>({
        EntityName: 'MJ: AI Agents',
        ExtraFilter: `ID='${AgentID}'`,
        Fields: ['ID', 'Status'],
        MaxRows: 1,
        ResultType: 'simple',
        BypassCache: true,
    }, reader);
    if (!agents.Success || agents.Results.length === 0) return false;
    const agent = agents.Results[0];
    if (!UUIDsEqual(agent.ID, AgentID) || agent.Status !== 'Active') return false;

    const agentFilter = `AgentID='${AgentID}'`;
    const bindingFilter = `${agentFilter} AND ActionID='${ActionID}'`;
    const [actions, steps, skills, links] = await rv.RunViews<{
        AgentID: string; Status: string; SkillID: string;
    }>([
        { EntityName: 'MJ: AI Agent Actions', ExtraFilter: bindingFilter, Fields: ['AgentID', 'Status'] },
        { EntityName: 'MJ: AI Agent Steps', ExtraFilter: bindingFilter + " AND Status='Active' AND StepType='Action'", Fields: ['AgentID'] },
        { EntityName: 'MJ: AI Agent Skills', ExtraFilter: agentFilter, Fields: ['AgentID', 'SkillID', 'Status'] },
        { EntityName: 'MJ: AI Skill Actions', ExtraFilter: `ActionID='${ActionID}'`, Fields: ['SkillID'] },
    ].map(view => ({ ...view, ResultType: 'simple' as const, BypassCache: true })), reader);
    if (!actions?.Success || !steps?.Success || !skills?.Success || !links?.Success) return false;

    if (actions.Results.length > 0) {
        const hasRevoked = actions.Results.some(row => row.Status !== 'Active');
        if (!hasRevoked) return true;
        return false;
    }
    if (steps.Results.length > 0) return true;

    const activeSkillIDs = new Set<string>();
    const inactiveSkillIDs = new Set<string>();
    for (const row of skills.Results) {
        const key = NormalizeUUID(row.SkillID);
        if (row.Status === 'Active') activeSkillIDs.add(key);
        else inactiveSkillIDs.add(key);
    }
    const candidateSkillIDs = links.Results
        .map(row => NormalizeUUID(row.SkillID))
        .filter(id => activeSkillIDs.has(id) && !inactiveSkillIDs.has(id));
    if (candidateSkillIDs.length === 0) return false;

    const activeSkills = await rv.RunView<{ ID: string }>({
        EntityName: 'MJ: AI Skills',
        ExtraFilter: `ID IN ('${candidateSkillIDs.join("','")}') AND Status='Active'`,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
    }, reader);
    return activeSkills.Success && activeSkills.Results.length > 0;
}

export function CreateServerActionExecutionPolicy(): ActionExecutionPolicy {
    return {
        async Check(request: ActionAuthorizationRequest) {
            const reader = UserCache.Instance.GetSystemUser();
            if (!reader) return { ActionID: request.ActionID, Reason: 'System authorization context unavailable.' };
            if (request.AgentID && await matchesAgent(request, reader)) return null;
            return CheckActionRunAuthorization([request.ActionID], request.Principal.User, request.Principal.Provider, reader);
        },
    };
}
