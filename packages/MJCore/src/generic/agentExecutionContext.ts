/**
 * @fileoverview Ambient execution context tracking the currently executing AI Agent.
 *
 * Browser-safe by design (zero `node:*` imports): defaults to a promise-aware synchronous
 * stack tracker (`SyncFallbackAgentExecutionContextTracker`). On Node.js servers,
 * `@memberjunction/generic-database-provider` installs `NodeAsyncAgentExecutionContextTracker`
 * backed by `node:async_hooks` `AsyncLocalStorage` at module load so concurrent agent runs
 * maintain strict async isolation with zero cross-talk.
 *
 * Consumed by server-side entity subclasses and `PreRunView`/`PostRunView` data hooks
 * (for example the Entity-Layer Agent Inbox Binding Guard) so every downstream `RunView`,
 * `RunViews`, `BaseEntity.Load`/`InnerLoad`, `Scoped Search`, `Get Record`, `Get Records`,
 * and custom action automatically sees the active `AgentID` without threading parameters.
 *
 * @module @memberjunction/core
 */

import { BaseSingleton } from '@memberjunction/global';
import type { UserInfo } from './securityInfo';

/**
 * Immutable snapshot describing the AI agent currently executing in the active async context.
 */
export interface AgentExecutionContextFrame {
    /** `MJ: AI Agents.ID` of the currently executing agent. */
    readonly AgentID: string;
    /** Optional human-readable agent name (e.g. `'Sage'`, `'Chief of Staff'`). */
    readonly AgentName?: string | null;
    /** Optional `MJ: AI Agent Runs.ID` associated with this execution. */
    readonly AgentRunID?: string | null;
    /** Optional acting human `UserInfo` on whose behalf the agent is executing. */
    readonly ContextUser?: UserInfo | null;
    /** Optional `MJ: AI Agents.ID` of the immediate parent agent when executing as a sub-agent. */
    readonly ParentAgentID?: string | null;
}

/**
 * Pluggable async-context tracker backing {@link AgentExecutionContext}.
 * Browser bundles use {@link SyncFallbackAgentExecutionContextTracker}; Node.js servers
 * install `NodeAsyncAgentExecutionContextTracker` (`AsyncLocalStorage`) at startup.
 */
export interface IAgentExecutionContextTracker {
    readonly IsAsyncSafe: boolean;
    Run<T>(frame: AgentExecutionContextFrame, fn: () => T): T;
    RunWithoutAgent<T>(fn: () => T): T;
    GetCurrent(): AgentExecutionContextFrame | null;
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
    return (
        value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as { then?: unknown }).then === 'function'
    );
}

/**
 * Browser-safe default stack tracker used when Node's `AsyncLocalStorage` tracker has not
 * been installed (e.g., browser runtimes or lightweight `@memberjunction/core` unit tests).
 */
export class SyncFallbackAgentExecutionContextTracker implements IAgentExecutionContextTracker {
    public readonly IsAsyncSafe = false;
    private readonly _stack: Array<AgentExecutionContextFrame | null> = [];

    public Run<T>(frame: AgentExecutionContextFrame, fn: () => T): T {
        return this.pushAndRun(frame, fn);
    }

    public RunWithoutAgent<T>(fn: () => T): T {
        return this.pushAndRun(null, fn);
    }

    public GetCurrent(): AgentExecutionContextFrame | null {
        if (this._stack.length === 0) {
            return null;
        }
        return this._stack[this._stack.length - 1] ?? null;
    }

    private pushAndRun<T>(entry: AgentExecutionContextFrame | null, fn: () => T): T {
        this._stack.push(entry);
        let asyncPending = false;
        const popEntry = (): void => {
            const idx = this._stack.lastIndexOf(entry);
            if (idx >= 0) {
                this._stack.splice(idx, 1);
            }
        };
        try {
            const result = fn();
            if (isPromiseLike(result)) {
                asyncPending = true;
                return result.then(
                    (resolved) => {
                        popEntry();
                        return resolved;
                    },
                    (err: unknown) => {
                        popEntry();
                        throw err;
                    },
                ) as T;
            }
            return result;
        } finally {
            if (!asyncPending) {
                popEntry();
            }
        }
    }
}

/**
 * Process-global coordinator for the ambient executing AI agent context.
 *
 * `BaseAgent.Execute()` (and sub-agent invocations) wrap execution in
 * `AgentExecutionContext.Instance.Run({ AgentID, AgentName, AgentRunID, ContextUser }, fn)`.
 * Sub-agent execution pushes its own `AgentID` (with `ParentAgentID` set automatically from
 * the enclosing frame) and restores the parent frame automatically on exit or throw.
 */
export class AgentExecutionContext extends BaseSingleton<AgentExecutionContext> {
    private _tracker: IAgentExecutionContextTracker = new SyncFallbackAgentExecutionContextTracker();

    protected constructor() {
        super();
    }

    public static get Instance(): AgentExecutionContext {
        return super.getInstance<AgentExecutionContext>();
    }

    /** Installs a concurrency-safe tracker (e.g., Node `AsyncLocalStorage`). */
    public SetTracker(tracker: IAgentExecutionContextTracker): void {
        this._tracker = tracker;
    }

    /** Returns the active tracker implementation. */
    public GetTracker(): IAgentExecutionContextTracker {
        return this._tracker;
    }

    /** True when an async-safe (`AsyncLocalStorage`) tracker is installed. */
    public get IsAsyncSafe(): boolean {
        return this._tracker.IsAsyncSafe;
    }

    /**
     * Runs `fn` with `frame` bound as the active ambient agent execution context.
     * Automatically populates `ParentAgentID` from the enclosing frame when omitted.
     */
    public Run<T>(frame: AgentExecutionContextFrame, fn: () => T): T {
        const trimmedAgentId = typeof frame?.AgentID === 'string' ? frame.AgentID.trim() : '';
        if (!trimmedAgentId) {
            throw new Error('AgentExecutionContext.Run requires a non-empty AgentID.');
        }
        const outer = this._tracker.GetCurrent();
        const normalized: AgentExecutionContextFrame = Object.freeze({
            AgentID: trimmedAgentId,
            AgentName: typeof frame.AgentName === 'string' && frame.AgentName.trim().length > 0
                ? frame.AgentName.trim()
                : null,
            AgentRunID: typeof frame.AgentRunID === 'string' && frame.AgentRunID.trim().length > 0
                ? frame.AgentRunID.trim()
                : null,
            ContextUser: frame.ContextUser ?? outer?.ContextUser ?? null,
            ParentAgentID: typeof frame.ParentAgentID === 'string' && frame.ParentAgentID.trim().length > 0
                ? frame.ParentAgentID.trim()
                : (outer?.AgentID ?? null),
        });
        return this._tracker.Run(normalized, fn);
    }

    /**
     * Runs `fn` with ambient agent context explicitly cleared (`null`), masking any enclosing
     * agent frame. Reserved strictly for internal guard metadata/binding resolution probes
     * that must avoid infinite recursion when evaluating access policies.
     */
    public RunWithoutAgent<T>(fn: () => T): T {
        return this._tracker.RunWithoutAgent(fn);
    }

    /** Returns the currently executing agent frame, or `null` outside agent execution. */
    public GetCurrent(): AgentExecutionContextFrame | null {
        return this._tracker.GetCurrent();
    }

    /** Convenience accessor for the active agent's `AgentID`, or `null` outside agent execution. */
    public get ActiveAgentID(): string | null {
        return this._tracker.GetCurrent()?.AgentID ?? null;
    }

    /** True when code is currently executing inside an active agent execution context. */
    public get IsInsideAgentExecution(): boolean {
        return this._tracker.GetCurrent() !== null;
    }
}
