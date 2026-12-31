import { ActionEngineServer } from '@memberjunction/actions';
import { ProjectActionParamValuesForUser, type ActionParam, type ActionResultSimple, type RunActionParams } from '@memberjunction/actions-base';

interface ChildConfiguration {
    ActionName: string;
    Params?: ActionParam[] | Record<string, ActionParam['Value']>;
}

/** Only child input values cross this boundary. Identity and execution constraints belong to the parent. */
export async function ChildActionRequest(
    parent: RunActionParams, child: ChildConfiguration, prepare: () => ChildConfiguration = () => child
): Promise<RunActionParams> {
    const engine = ActionEngineServer.Instance;
    const action = engine.Actions.find(candidate => candidate.Name.toLowerCase() === child.ActionName?.trim().toLowerCase());
    const { ContextUser, Provider, Audience, IsStructuralAudience, RunScope, AbortSignal } = parent;
    if (!action || !ContextUser?.ID || !Provider || AbortSignal?.aborted ||
        await engine.CheckRunAuthorization(action, { User: ContextUser, Provider })) {
        throw new Error('Action execution is not permitted.');
    }
    const values = prepare().Params ?? [];
    const Params: ActionParam[] = Array.isArray(values)
        ? values.map(({ Name, Value }) => ({ Name, Value, Type: 'Input' as const }))
        : Object.entries(values).map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const }));
    return { Action: action, ContextUser, Provider, Params, Filters: [], Audience, IsStructuralAudience, RunScope, AbortSignal };
}

/** Never embed the private RunParams, provider, caller or log entity in a workflow output. */
export async function RunChildAction(request: RunActionParams): Promise<ActionResultSimple> {
    const result = await ActionEngineServer.Instance.RunAction(request);
    const outputs = result.Params?.filter(p => p.Type === 'Output' || p.Type === 'Both');
    return {
        Success: result.Success,
        ResultCode: result.ResultCode ?? result.Result?.ResultCode ?? (result.Success ? 'SUCCESS' : 'FAILED'),
        Message: result.Message,
        PreDispatchAborted: result.PreDispatchAborted,
        Params: ProjectActionParamValuesForUser(outputs, request.ContextUser, request.Provider),
    };
}
