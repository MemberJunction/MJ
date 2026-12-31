import type { ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { UUIDSet } from '@memberjunction/global';

/**
 * Returns true when `actionID` was added to this live agent run via server-supplied
 * `ExecuteAgentParams.actionChanges` (`mode: 'add'`) and not subsequently removed.
 */
export function IsRuntimeAddedAction(params: ExecuteAgentParams, actionID: string): boolean {
    const changes = params.actionChanges;
    if (!changes?.length || !actionID) {
        return false;
    }
    const agentID = params.agent?.ID;
    const isRootAgent = !params.parentRun;
    let added = false;
    for (const change of changes) {
        const applies =
            change.scope === 'global' ||
            (change.scope === 'root' && isRootAgent) ||
            (change.scope === 'all-subagents' && !isRootAgent) ||
            (change.scope === 'specific' && !!agentID && new UUIDSet(change.agentIds ?? []).Has(agentID));
        if (!applies) {
            continue;
        }
        if (new UUIDSet(change.actionIds ?? []).Has(actionID)) {
            added = change.mode === 'add';
        }
    }
    return added;
}
