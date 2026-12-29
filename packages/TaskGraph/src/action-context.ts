import { AsyncLocalStorage } from 'node:async_hooks';
import type { TaskSecurityEnvelope } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider } from '@memberjunction/core';
import type { TaskActionRunParams } from './types';

/** Server-provided provenance for the currently executing authorized task action. */
export interface TaskGraphActionContext {
    readonly TaskID: string;
    readonly ActionID: string;
    readonly UserID: string;
    readonly Provider: IMetadataProvider;
    readonly IsRunTainted: boolean;
    readonly RunScope?: TaskSecurityEnvelope['RunScope'];
    readonly Audience?: TaskSecurityEnvelope['Audience'];
}

const actionScope = new AsyncLocalStorage<{ Current?: TaskGraphActionContext }>();

/**
 * Undefined outside the authorized dispatch. Verify ActionID and UserID against the action being
 * run, since a direct nested action can run inside another action's async call chain.
 */
export function GetCurrentTaskGraphActionContext(): TaskGraphActionContext | undefined {
    const current = actionScope.getStore()?.Current;
    if (!current) return undefined;
    return Object.freeze({
        ...current, RunScope: structuredClone(current.RunScope), Audience: structuredClone(current.Audience),
    });
}

/** Dispatcher-internal. Only the read side is exported by the package. */
export function RunAuthorizedTaskAction<T>(params: TaskActionRunParams, run: () => Promise<T>): Promise<T> {
    const scope: { Current?: TaskGraphActionContext } = {
        Current: {
            TaskID: params.TaskID, ActionID: params.ActionID, UserID: params.ContextUser.ID, Provider: params.Provider,
            IsRunTainted: params.SecurityEnvelope?.IsRunTainted === true,
            RunScope: structuredClone(params.SecurityEnvelope?.RunScope),
            Audience: structuredClone(params.SecurityEnvelope?.Audience),
        },
    };
    return actionScope.run(scope, async () => {
        try {
            return await run();
        } finally {
            // Timers and detached work can outlive the action but must not inherit its authority.
            delete scope.Current;
        }
    });
}
