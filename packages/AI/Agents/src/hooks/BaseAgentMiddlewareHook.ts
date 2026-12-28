/**
 * @fileoverview Agent Middleware Hook contract and singleton registry (Wave 6 / Slice 6.3, MJ 6213).
 *
 * Provides composable lifecycle hooks around agent action execution, turn completion, and run
 * finalization (`BeforeAction`, `AfterAction`, `AfterTurn`, `BeforeFinish`), backed by
 * {@link BaseSingleton} so registrations survive bundler code-splitting.
 *
 * @module @memberjunction/ai-agents
 */

import { RunActionParams, type ActionResult, type MJActionEntityExtended } from '@memberjunction/actions-base';
import type { AIPromptParams, AgentAction, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BaseSingleton, NormalizeUUID } from '@memberjunction/global';

/** Lifecycle phases supported by {@link BaseAgentMiddlewareHook}. */
export type AgentMiddlewareHookPhase = 'BeforeAction' | 'AfterAction' | 'AfterTurn' | 'BeforeFinish';

/** Context passed to {@link BaseAgentMiddlewareHook.BeforeAction}. */
export interface AgentBeforeActionHookContext {
    readonly Action: AgentAction;
    readonly ActionEntity: MJActionEntityExtended;
    readonly Params: ExecuteAgentParams;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    /** Effective shared-room audience readers when executing in a multi-user room. */
    readonly AudienceReaders?: readonly UserInfo[];
    /** Accumulated context snippets injected by earlier hooks in this `BeforeAction` pass. */
    readonly InjectedContexts: string[];
    /** Shared key/value metadata bag passed down to the action execution context. */
    readonly Metadata: Record<string, unknown>;
}

/** Result returned by {@link BaseAgentMiddlewareHook.BeforeAction}. */
export interface AgentBeforeActionHookResult {
    /** Optional contextual text injected into the agent/action context before the action runs. */
    readonly InjectedContext?: string;
    /** Optional metadata merged into the action context bag. */
    readonly Metadata?: Record<string, unknown>;
    /** Optional block signal (note: D46 governing policy hooks NEVER block execution). */
    readonly Blocked?: boolean;
    readonly BlockReason?: string;
}

/** Context passed to {@link BaseAgentMiddlewareHook.AfterAction}. */
export interface AgentAfterActionHookContext {
    readonly Action: AgentAction;
    readonly ActionEntity: MJActionEntityExtended;
    readonly Result: ActionResult;
    readonly Params: ExecuteAgentParams;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AudienceReaders?: readonly UserInfo[];
    readonly Metadata: AgentBeforeActionHookContext['Metadata'] & { piiPolicy?: AIPromptParams['piiPolicy'] };
}

/** Context passed to {@link BaseAgentMiddlewareHook.AfterTurn}. */
export interface AgentAfterTurnHookContext {
    readonly TurnNumber: number;
    readonly Params: ExecuteAgentParams;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly Summary?: string;
}

/** Context passed to {@link BaseAgentMiddlewareHook.BeforeFinish}. */
export interface AgentBeforeFinishHookContext {
    readonly Params: ExecuteAgentParams;
    readonly Success: boolean;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly FinalMessage?: string;
}

/** Aggregate result returned by {@link AgentMiddlewareHookRegistry.RunBeforeAction}. */
export interface BeforeActionHookRunSummary {
    readonly InjectedContexts: readonly string[];
    readonly Metadata: Record<string, unknown>;
    readonly Blocked: boolean;
    readonly BlockReason?: string;
    readonly ExecutedHookNames: readonly string[];
}

/**
 * Base class for agent middleware hooks. Subclasses implement any subset of the lifecycle methods
 * and register themselves with {@link AgentMiddlewareHookRegistry.Instance}.
 */
export abstract class BaseAgentMiddlewareHook {
    /** Stable unique name identifying this hook in registries and diagnostics. */
    public abstract readonly Name: string;

    /** Lower priority numbers execute first (default 100). */
    public readonly Priority: number = 100;

    public BeforeAction?(
        context: AgentBeforeActionHookContext,
    ): Promise<AgentBeforeActionHookResult | void> | AgentBeforeActionHookResult | void;

    public AfterAction?(context: AgentAfterActionHookContext): Promise<void> | void;

    public AfterTurn?(context: AgentAfterTurnHookContext): Promise<void> | void;

    public BeforeFinish?(context: AgentBeforeFinishHookContext): Promise<void> | void;
}

/**
 * Process-wide singleton registry for {@link BaseAgentMiddlewareHook} instances.
 * Extends {@link BaseSingleton} so a single registry is shared across module boundaries.
 */
export class AgentMiddlewareHookRegistry extends BaseSingleton<AgentMiddlewareHookRegistry> {
    private readonly _hooks = new Map<string, BaseAgentMiddlewareHook>();

    public constructor() {
        super();
    }

    public static get Instance(): AgentMiddlewareHookRegistry {
        return AgentMiddlewareHookRegistry.getInstance<AgentMiddlewareHookRegistry>();
    }

    /** Registers (or replaces by `hook.Name`) a middleware hook. */
    public RegisterHook(hook: BaseAgentMiddlewareHook): void {
        this._hooks.set(hook.Name, hook);
    }

    /** Unregisters a middleware hook by name. Returns true if it was present. */
    public UnregisterHook(name: string): boolean {
        return this._hooks.delete(name);
    }

    /** Returns all registered hooks sorted deterministically by `(Priority ASC, Name ASC)`. */
    public GetHooks(extraHooks?: readonly BaseAgentMiddlewareHook[]): BaseAgentMiddlewareHook[] {
        const merged = new Map<string, BaseAgentMiddlewareHook>(this._hooks);
        for (const extra of extraHooks ?? []) {
            merged.set(extra.Name, extra);
        }
        return Array.from(merged.values()).sort((a, b) => {
            if (a.Priority !== b.Priority) return a.Priority - b.Priority;
            return a.Name.localeCompare(b.Name);
        });
    }

    /** Runs every hook implementing `BeforeAction` in priority order. */
    public async RunBeforeAction(
        context: Omit<AgentBeforeActionHookContext, 'InjectedContexts' | 'Metadata'> & {
            readonly InitialMetadata?: Record<string, unknown>;
        },
        extraHooks?: readonly BaseAgentMiddlewareHook[],
    ): Promise<BeforeActionHookRunSummary> {
        const hooks = this.GetHooks(extraHooks);
        const injectedContexts: string[] = [];
        const metadata: Record<string, unknown> = { ...(context.InitialMetadata ?? {}) };
        const executedHookNames: string[] = [];

        const liveContext: AgentBeforeActionHookContext = {
            Action: context.Action,
            ActionEntity: context.ActionEntity,
            Params: context.Params,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            AudienceReaders: context.AudienceReaders,
            InjectedContexts: injectedContexts,
            Metadata: metadata,
        };

        for (const hook of hooks) {
            if (typeof hook.BeforeAction !== 'function') {
                continue;
            }
            try {
                const res = await hook.BeforeAction(liveContext);
                executedHookNames.push(hook.Name);
                if (!res) continue;
                if (typeof res.InjectedContext === 'string' && res.InjectedContext.trim().length > 0) {
                    injectedContexts.push(res.InjectedContext.trim());
                }
                if (res.Metadata && typeof res.Metadata === 'object') {
                    Object.assign(metadata, res.Metadata);
                }
                if (res.Blocked) {
                    return {
                        InjectedContexts: injectedContexts,
                        Metadata: metadata,
                        Blocked: true,
                        BlockReason: res.BlockReason ?? `Blocked by middleware hook '${hook.Name}'.`,
                        ExecutedHookNames: executedHookNames,
                    };
                }
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`AgentMiddlewareHookRegistry.RunBeforeAction: hook '${hook.Name}' failed: ${msg}`);
            }
        }

        return {
            InjectedContexts: injectedContexts,
            Metadata: metadata,
            Blocked: false,
            ExecutedHookNames: executedHookNames,
        };
    }

    /** Runs every hook implementing `AfterAction` in priority order (never throws). */
    public async RunAfterAction(
        context: AgentAfterActionHookContext,
        extraHooks?: readonly BaseAgentMiddlewareHook[],
    ): Promise<void> {
        for (const hook of this.GetHooks(extraHooks)) {
            if (typeof hook.AfterAction !== 'function') continue;
            try {
                await hook.AfterAction(context);
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`AgentMiddlewareHookRegistry.RunAfterAction: hook '${hook.Name}' failed: ${msg}`);
            }
        }
    }

    /** Runs every hook implementing `AfterTurn` in priority order (never throws). */
    public async RunAfterTurn(
        context: AgentAfterTurnHookContext,
        extraHooks?: readonly BaseAgentMiddlewareHook[],
    ): Promise<void> {
        for (const hook of this.GetHooks(extraHooks)) {
            if (typeof hook.AfterTurn !== 'function') continue;
            try {
                await hook.AfterTurn(context);
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`AgentMiddlewareHookRegistry.RunAfterTurn: hook '${hook.Name}' failed: ${msg}`);
            }
        }
    }

    /** Runs every hook implementing `BeforeFinish` in priority order (never throws). */
    public async RunBeforeFinish(
        context: AgentBeforeFinishHookContext,
        extraHooks?: readonly BaseAgentMiddlewareHook[],
    ): Promise<void> {
        for (const hook of this.GetHooks(extraHooks)) {
            if (typeof hook.BeforeFinish !== 'function') continue;
            try {
                await hook.BeforeFinish(context);
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`AgentMiddlewareHookRegistry.RunBeforeFinish: hook '${hook.Name}' failed: ${msg}`);
            }
        }
    }
}

/**
 * Tracks pre-action injected system messages per `(Params, ActionID)` for the lifetime of an agent
 * run (`WeakMap` auto-collects when the run finishes) so repeated invocations of the same action
 * within one run push each governing-policy / middleware context message only once.
 */
const injectedContextsByRun = new WeakMap<ExecuteAgentParams, Map<string, Set<string>>>();

function selectUnpushedContextsForActionInRun(
    params: ExecuteAgentParams,
    actionKey: string,
    contexts: readonly string[],
): string[] {
    if (contexts.length === 0) {
        return [];
    }
    let byAction = injectedContextsByRun.get(params);
    if (!byAction) {
        byAction = new Map<string, Set<string>>();
        injectedContextsByRun.set(params, byAction);
    }
    let seenForAction = byAction.get(actionKey);
    if (!seenForAction) {
        seenForAction = new Set<string>();
        byAction.set(actionKey, seenForAction);
    }
    const fresh: string[] = [];
    for (const ctx of contexts) {
        if (!seenForAction.has(ctx)) {
            seenForAction.add(ctx);
            fresh.push(ctx);
        }
    }
    return fresh;
}

/**
 * Helper wrapping a single action dispatch with registered `BeforeAction` and `AfterAction`
 * middleware hooks, injecting any `InjectedContexts` into `params.conversationMessages` once per
 * action per run and merging hook `Metadata` into the action's `Context` before execution.
 */
export async function ExecuteActionWithMiddlewareHooks(input: {
    readonly Action: AgentAction;
    readonly ActionEntity: MJActionEntityExtended;
    readonly Params: ExecuteAgentParams;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AudienceReaders?: readonly UserInfo[];
    readonly ExtraHooks?: readonly BaseAgentMiddlewareHook[];
    readonly BaseActionContext: Record<string, unknown>;
    readonly Execute: (mergedContext: Record<string, unknown>) => Promise<ActionResult>;
}): Promise<ActionResult> {
    const beforeSummary = await AgentMiddlewareHookRegistry.Instance.RunBeforeAction(
        {
            Action: input.Action,
            ActionEntity: input.ActionEntity,
            Params: input.Params,
            ContextUser: input.ContextUser,
            Provider: input.Provider,
            AudienceReaders: input.AudienceReaders,
        },
        input.ExtraHooks,
    );
    if (beforeSummary.Blocked) {
        const blockedRunParams = new RunActionParams();
        blockedRunParams.Action = input.ActionEntity;
        blockedRunParams.Params = [];
        if (input.ContextUser) {
            blockedRunParams.ContextUser = input.ContextUser;
        }
        blockedRunParams.Filters = [];
        return {
            Success: false,
            Message: beforeSummary.BlockReason ?? 'Action blocked by middleware hook.',
            Params: [],
            RunParams: blockedRunParams,
        };
    }
    if (beforeSummary.InjectedContexts.length > 0 && Array.isArray(input.Params.conversationMessages)) {
        const actionKey = input.ActionEntity?.ID
            ? NormalizeUUID(input.ActionEntity.ID)
            : (input.ActionEntity?.Name || input.Action.name || '').trim().toLowerCase();
        const freshContexts = selectUnpushedContextsForActionInRun(
            input.Params,
            actionKey,
            beforeSummary.InjectedContexts,
        );
        if (freshContexts.length > 0) {
            input.Params.conversationMessages.push({
                role: 'system',
                content: freshContexts.join('\n\n'),
            });
        }
    }
    const mergedContext =
        Object.keys(beforeSummary.Metadata).length > 0
            ? { ...input.BaseActionContext, ...beforeSummary.Metadata }
            : input.BaseActionContext;

    const result = await input.Execute(mergedContext);
    await AgentMiddlewareHookRegistry.Instance.RunAfterAction(
        {
            Action: input.Action,
            ActionEntity: input.ActionEntity,
            Result: result,
            Params: input.Params,
            ContextUser: input.ContextUser,
            Provider: input.Provider,
            AudienceReaders: input.AudienceReaders,
            Metadata: beforeSummary.Metadata,
        },
        input.ExtraHooks,
    );
    return result;
}
