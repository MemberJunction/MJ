/**
 * @fileoverview Hard fail-closed `ToolPolicy: 'read-only'` execution guard for agent actions.
 *
 * Extracted from {@link AgentActionExecutionHelper} to keep action execution modules concise
 * and below the 1,000-line file-size standard.
 */

import {
    IsReadOnlyAction,
    ResolveActionSideEffectLevel,
    type ActionParam,
    type ActionResult,
    type MJActionEntityExtended,
} from '@memberjunction/actions-base';
import type { RealtimeToolPolicy } from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import { POLICY_DENIED_RESULT_CODE } from '../base-agent-types';

/**
 * Evaluates whether an action invocation must be refused under the active {@link RealtimeToolPolicy}.
 * Returns a structured `POLICY_DENIED` {@link ActionResult} when blocked, or `null` when allowed.
 */
export function EvaluateReadOnlyActionToolPolicy(
    effectiveToolPolicy: RealtimeToolPolicy,
    actionEntity: MJActionEntityExtended,
    fallbackActionName: string,
    actionParams: ActionParam[],
    contextUser: UserInfo | undefined
): ActionResult | null {
    if (effectiveToolPolicy !== 'read-only' || IsReadOnlyAction(actionEntity)) {
        return null;
    }
    const sideEffect = ResolveActionSideEffectLevel(actionEntity);
    return {
        Success: false,
        ResultCode: POLICY_DENIED_RESULT_CODE,
        Message: `Action '${actionEntity.Name || fallbackActionName}' blocked (sideEffectLevel='${sideEffect}'): this run is restricted to ToolPolicy 'read-only'.`,
        Params: [],
        RunParams: {
            Action: actionEntity,
            Params: actionParams,
            ContextUser: contextUser,
            Filters: [],
        },
    };
}
