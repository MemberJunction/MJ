import { AsyncLocalStorage } from 'node:async_hooks';
import { ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { ActionRunRefusal, RunActionParams } from '@memberjunction/actions-base';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';

export interface ActionExecutionPrincipal {
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
}

export interface ActionAuthorizationRequest {
    readonly ActionID: string;
    readonly Principal: ActionExecutionPrincipal;
    /** A binding to verify against the live agent execution, never a grant. */
    readonly AgentID?: string;
    /** Server-only flag: true when this action was added at runtime via server-supplied `ExecuteAgentParams.actionChanges` (`mode: 'add'`). */
    readonly RuntimeAdded?: boolean;
}

export interface ActionExecutionPolicy {
    Check(request: ActionAuthorizationRequest): Promise<ActionRunRefusal | null>;
}

export interface ActionExecutionContext {
    readonly Principal: ActionExecutionPrincipal;
    Authorize(actionID: string): Promise<ActionRunRefusal | null>;
}

interface DispatchScope {
    Principal?: ActionExecutionPrincipal;
    readonly UserID: string;
    readonly Action?: Pick<MJActionEntity, 'ID' | 'ParentID'>;
}

// Only the server entity dispatcher can mark a verified automatic invocation.
// Object identity makes this single-use and keeps it off serialized action inputs.
export const LifecycleDispatches = new WeakSet<RunActionParams>();

// Only server code invoking a fixed inner helper action inside an already-authorized outer action
// can mark a dispatch here. Object identity makes this single-use and non-serializable.
export const TrustedNestedDispatches = new WeakSet<RunActionParams>();

const current = new AsyncLocalStorage<DispatchScope>();

// Ensure background scheduler ticks and task-graph passes entering RunAsServerWork always
// detach from any closed outer action DispatchScope.
try {
    ServerOperationScopeManager.Instance?.RegisterServerWorkWrapper?.(<T>(fn: () => T): T => current.exit(fn));
} catch {
    // Partial unit-test mocks of @memberjunction/core may omit ServerOperationScopeManager.
}

/** @internal Server dispatchers only. The next action must authorize its own principal. */
export function RunAsActionRoot<T>(fn: () => Promise<T>): Promise<T> {
    return current.exit(fn);
}

export function SameActionProvider(left: IMetadataProvider, right: IMetadataProvider): boolean {
    if (left === right) return true;
    const connection = left.InstanceConnectionString?.trim();
    return !!connection && connection === right.InstanceConnectionString?.trim();
}

export function RefuseAction(actionID: string): ActionRunRefusal {
    return { ActionID: actionID, Reason: 'Action execution is not permitted.' };
}

/** Every dispatch, including a nested dispatch, owns its own pending checks. */
export async function WithActionExecution<T>(
    principal: ActionExecutionPrincipal, policy: ActionExecutionPolicy,
    run: (context: ActionExecutionContext) => Promise<T>, agentID?: string, signal?: AbortSignal,
    action?: Pick<MJActionEntity, 'ID' | 'ParentID'>, runtimeAdded?: boolean
): Promise<T> {
    const parent = current.getStore();
    const userID = principal.User?.ID;
    const pending = new UUIDMap<Promise<ActionRunRefusal | null>>();
    const scope: DispatchScope = { Principal: principal, UserID: userID, Action: action };
    const context: ActionExecutionContext = {
        Principal: principal,
        async Authorize(actionID) {
            if (signal?.aborted || !scope.Principal || !userID?.trim() || !actionID?.trim() || !principal.Provider || principal.User.IsActive === false ||
                (parent && (!parent.Principal || !UUIDsEqual(parent.UserID, userID) || !SameActionProvider(parent.Principal.Provider, principal.Provider)))) {
                return RefuseAction(actionID);
            }
            const existing = pending.Get(actionID);
            if (existing) return existing;
            const check = Promise.resolve().then(() => policy.Check({ ActionID: actionID, Principal: principal, AgentID: agentID, RuntimeAdded: runtimeAdded }))
                .then(result => scope.Principal && UUIDsEqual(userID, principal.User.ID) && result === null ? null : RefuseAction(actionID))
                .catch(() => RefuseAction(actionID));
            let cancel: () => void;
            const decision = signal ? Promise.race([check, new Promise<ActionRunRefusal>(resolve => {
                cancel = () => resolve(RefuseAction(actionID));
                signal.addEventListener('abort', cancel, { once: true });
            })]) : check;
            pending.Set(actionID, decision);
            try {
                return await decision;
            } finally {
                if (cancel) signal.removeEventListener('abort', cancel);
                pending.Delete(actionID);
            }
        },
    };
    try {
        return await current.run(scope, () => run(context));
    } finally {
        // Detached continuations retain the async store. Drop the authority and provider references.
        delete scope.Principal;
        pending.Clear();
    }
}

export function CurrentActionPrincipal(): ActionExecutionPrincipal | undefined {
    return current.getStore()?.Principal;
}

export function CurrentActionEntity(): Pick<MJActionEntity, 'ID' | 'ParentID'> | undefined {
    const store = current.getStore();
    return store?.Principal ? store.Action : undefined;
}

const activeExecutingAgent = new AsyncLocalStorage<string>();

/** Binds the currently executing agent ID for this async execution chain so host action policies can verify agent-delegated dispatches. */
export function WithExecutingAgent<T>(agentID: string, fn: () => Promise<T>): Promise<T> {
    return activeExecutingAgent.run(agentID, fn);
}

/** Returns the live executing agent ID for the current async execution chain, if any. */
export function GetActiveExecutingAgentID(): string | undefined {
    return activeExecutingAgent.getStore();
}
