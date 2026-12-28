import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import { WORKFLOW_TRIGGER_INVOCATION_TYPES } from '@memberjunction/ai-core-plus';

/** A record change can start a workflow only when all three rows point to the same binding. */
export function BoundWorkflowAgents(
    actions: { ID: string }[], invocations: { EntityActionID: string }[],
    parameters: { EntityActionID: string; Value: string | null }[],
): UUIDSet {
    const active = new UUIDSet(actions.map(action => action.ID));
    const invoked = new UUIDSet(invocations.map(invocation => invocation.EntityActionID));
    const agents = new UUIDSet();
    for (const param of parameters) {
        if (param.Value && active.Has(param.EntityActionID) && invoked.Has(param.EntityActionID)) agents.Add(param.Value);
    }
    return agents;
}

/** Query only the caller-visible keys needed for the catalog, independently of the workflow count. */
export async function LoadWorkflowEventAgents(provider: IMetadataProvider): Promise<UUIDSet | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const [actions, invocations, parameters] = await Promise.all([
        rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Entity Actions', ExtraFilter: "Status='Active' AND Action='Execute Agent'",
            Fields: ['ID'], ResultType: 'simple',
        }, provider.CurrentUser),
        rv.RunView<{ EntityActionID: string }>({
            EntityName: 'MJ: Entity Action Invocations',
            ExtraFilter: `Status='Active' AND InvocationType IN ('${WORKFLOW_TRIGGER_INVOCATION_TYPES.join("','")}')`,
            Fields: ['EntityActionID'], ResultType: 'simple',
        }, provider.CurrentUser),
        rv.RunView<{ EntityActionID: string; Value: string | null }>({
            EntityName: 'MJ: Entity Action Params', ExtraFilter: "ActionParam='AgentID' AND ValueType='Static'",
            Fields: ['EntityActionID', 'Value'], ResultType: 'simple',
        }, provider.CurrentUser),
    ]);
    if (!actions.Success || !invocations.Success || !parameters.Success) return null;
    return BoundWorkflowAgents(actions.Results, invocations.Results, parameters.Results);
}
