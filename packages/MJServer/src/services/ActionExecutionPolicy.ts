import { AsyncLocalStorage } from 'node:async_hooks';
import { GetActiveExecutingAgentID, type ActionAuthorizationRequest, type ActionExecutionPolicy } from '@memberjunction/actions';
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsValidUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

interface TaskActionDispatchBinding {
    TaskID?: string;
    readonly ActionID: string;
    readonly UserID: string;
    readonly Provider: IMetadataProvider;
}

const taskDispatch = new AsyncLocalStorage<TaskActionDispatchBinding>();

/** Consume the runner's task identity once, so nested calls cannot reuse the outer delegation. */
export async function WithTaskActionDispatch<T>(
    binding: { TaskID: string; ActionID: string; UserID: string; Provider: IMetadataProvider },
    run: () => Promise<T>
): Promise<T> {
    const scope: TaskActionDispatchBinding = {
        TaskID: binding.TaskID,
        ActionID: binding.ActionID,
        UserID: binding.UserID,
        Provider: binding.Provider,
    };
    try {
        return await taskDispatch.run(scope, run);
    } finally {
        scope.TaskID = '';
    }
}

function matchesTask({ ActionID, Principal }: ActionAuthorizationRequest): boolean {
    const dispatch = taskDispatch.getStore();
    if (!dispatch?.TaskID) return false;
    const { ActionID: boundActionID, UserID, Provider } = dispatch;
    delete dispatch.TaskID;
    return UUIDsEqual(boundActionID, ActionID) &&
        UUIDsEqual(UserID, Principal.User.ID) &&
        Provider === Principal.Provider;
}

async function matchesAgent(request: ActionAuthorizationRequest, reader: UserInfo): Promise<boolean> {
    const { AgentID, ActionID, Principal } = request;
    if (!AgentID || !IsValidUUID(AgentID) || !IsValidUUID(ActionID) ||
        !UUIDsEqual(GetActiveExecutingAgentID(), AgentID) ||
        !await AIAgentPermissionHelper.HasPermission(AgentID, Principal.User, 'run')) return false;

    const rv = RunView.FromMetadataProvider(Principal.Provider);
    const agents = await rv.RunView<{ ID: string; BaseAgentID: string | null; Status: string }>({
        EntityName: 'MJ: AI Agents', Fields: ['ID', 'BaseAgentID', 'Status'], ResultType: 'simple', BypassCache: true,
    }, reader);
    if (!agents.Success) return false;
    const byID = new UUIDMap<typeof agents.Results[number]>();
    for (const agent of agents.Results) byID.Set(agent.ID, agent);
    const chain = new UUIDSet();
    let cursor: string | null = AgentID;
    while (cursor) {
        if (!IsValidUUID(cursor) || chain.Has(cursor)) return false;
        const agent = byID.Get(cursor);
        if (!agent || agent.Status !== 'Active') return false;
        chain.Add(cursor);
        cursor = agent.BaseAgentID;
    }

    const agentFilter = `AgentID IN ('${[...chain].join("','")}')`;
    const bindingFilter = `${agentFilter} AND ActionID='${ActionID}'`;
    const [actions, steps, skills, links] = await rv.RunViews<{
        AgentID: string; Status: string; SkillID: string;
    }>([
        { EntityName: 'MJ: AI Agent Actions', ExtraFilter: bindingFilter, Fields: ['AgentID', 'Status'] },
        { EntityName: 'MJ: AI Agent Steps', ExtraFilter: bindingFilter + " AND Status='Active' AND StepType='Action'", Fields: ['AgentID'] },
        { EntityName: 'MJ: AI Agent Skills', ExtraFilter: agentFilter, Fields: ['AgentID', 'SkillID', 'Status'] },
        { EntityName: 'MJ: AI Skill Actions', ExtraFilter: `ActionID='${ActionID}' AND ExposeToModel = 1`, Fields: ['SkillID'] },
    ].map(view => ({ ...view, ResultType: 'simple' as const, BypassCache: true })), reader);
    if (!actions?.Success || !steps?.Success || !skills?.Success || !links?.Success) return false;

    // The nearest explicit binding wins, including a revocation of an inherited grant.
    const grants = new UUIDMap<boolean>();
    for (const row of actions.Results) grants.Set(row.AgentID, row.Status === 'Active' && grants.Get(row.AgentID) !== false);
    for (const id of chain) {
        if (grants.Has(id)) return grants.Get(id) === true;
    }
    if (steps.Results.some(row => chain.Has(row.AgentID))) return true;

    const byAgent = new UUIDMap<typeof skills.Results>();
    for (const skill of skills.Results) {
        const rows = byAgent.Get(skill.AgentID) ?? [];
        rows.push(skill);
        byAgent.Set(skill.AgentID, rows);
    }
    const effectiveSkills = new UUIDMap<boolean>();
    for (const id of chain) {
        for (const skill of byAgent.Get(id) ?? []) {
            if (!effectiveSkills.Has(skill.SkillID)) effectiveSkills.Set(skill.SkillID, skill.Status === 'Active');
        }
    }
    const ids = links.Results.map(row => row.SkillID).filter(id => IsValidUUID(id) && effectiveSkills.Get(id));
    if (!ids.length) return false;
    const active = await rv.RunView<{ ID: string }>({
        EntityName: 'MJ: AI Skills', Fields: ['ID'], ResultType: 'simple', BypassCache: true,
        ExtraFilter: `ID IN ('${ids.join("','")}') AND Status='Active'`,
    }, reader);
    return active.Success && active.Results.length > 0;
}

export function CreateServerActionExecutionPolicy(): ActionExecutionPolicy {
    return {
        async Check(request) {
            const { ActionID, Principal } = request;
            if (matchesTask(request)) return null;
            const reader = UserCache.Instance.GetSystemUser();
            if (!reader) return { ActionID, Reason: 'Action execution is not permitted.' };
            const refusal = await CheckActionRunAuthorization([ActionID], Principal.User, Principal.Provider, reader);
            return refusal && await matchesAgent(request, reader) ? null : refusal;
        },
    };
}
