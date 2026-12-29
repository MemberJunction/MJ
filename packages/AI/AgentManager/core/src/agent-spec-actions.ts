import type { AgentActionSpec, AgentSpec, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { LogError, RunView } from '@memberjunction/core';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';

/** Include action-backed loop bodies and child agents, never expand related agents. */
export function CollectAgentActionRefs(spec: AgentSpec): AgentActionSpec[] {
    const refs = [...(spec.Actions ?? [])];
    for (const step of spec.Steps ?? []) {
        if (step.ActionID || step.StepType === 'Action' || step.LoopBodyType === 'Action') {
            refs.push({ ActionID: step.ActionID ?? '', AgentActionID: '', Status: 'Active' });
        }
    }
    for (const child of spec.SubAgents ?? []) {
        if (child.Type === 'child' && child.SubAgent) refs.push(...CollectAgentActionRefs(child.SubAgent));
    }
    return refs;
}

/** Resolve IDs once under the caller's field and row permissions for grounding and diagnostics. */
export async function ValidateAgentActions(refs: AgentActionSpec[], params: Pick<ExecuteAgentParams, 'provider' | 'contextUser'>) {
    const errors: string[] = [];
    const ids = new UUIDSet();
    for (const ref of refs) {
        if (!ref.ActionID) errors.push('Action is missing ActionID field');
        else if (!IsValidUUID(ref.ActionID)) errors.push(`Action ID "${ref.ActionID}" is not a valid UUID.`);
        else ids.Add(ref.ActionID);
    }
    let actions: MJActionEntity[] = [];
    if (!ids.Size) return { Actions: actions, Errors: errors };
    if (!params.contextUser) return { Actions: actions, Errors: ['Action validation requires a context user.'] };
    try {
        const result = await RunView.FromMetadataProvider(params.provider).RunView<MJActionEntity>({
            EntityName: 'MJ: Actions',
            ExtraFilter: [...ids].map(id => `ID='${id}'`).join(' OR '),
            ResultType: 'entity_object',
        }, params.contextUser);
        if (!result.Success) throw new Error(result.ErrorMessage);
        actions = result.Results;
        const found = new UUIDSet(actions.map(action => action.ID));
        for (const ref of refs) {
            if (ids.Has(ref.ActionID) && !found.Has(ref.ActionID)) {
                errors.push(`Action with ID "${ref.ActionID}" not found in database. Use Find Candidate Actions.`);
            }
        }
    } catch (error) {
        LogError(`Agent Manager action validation failed: ${error instanceof Error ? error.message : String(error)}`);
        errors.push('Failed to validate actions. Please try again.');
    }
    return { Actions: actions, Errors: errors };
}
