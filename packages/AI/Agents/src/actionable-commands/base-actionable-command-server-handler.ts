/**
 * @fileoverview Pluggable server-side registry for Actionable Commands.
 *
 * OpenApps, BizApps, and core MJ modules register concrete subclasses via
 * `@RegisterClass(BaseServerActionableCommandHandler, '<commandType>')` to provide:
 * - `Sanitize`: server-side anti-spoofing, schema validation, and deduplication
 * - `GetPromptInstructions`: optional Loop Agent system-prompt snippet when opted in
 * - `HandleHeadless`: optional server-side execution seam for headless & GraphQL callers
 *
 * Security invariant: plugin commands are strictly {@link ActionableCommand} (triggered
 * explicitly by a user click or authenticated headless caller), NEVER {@link AutomaticCommand}.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    ActionableCommand,
    MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJGlobal, RequiresSubclass } from '@memberjunction/global';

/** Context supplied to {@link BaseServerActionableCommandHandler.Sanitize}. */
export interface ServerActionableCommandSanitizeContext {
    /** Currently executing agent entity (if available). */
    Agent?: MJAIAgentEntityExtended | null;
    /** Authenticated user for whom the agent run is executing. */
    ContextUser?: UserInfo;
    /** Optional per-request metadata provider. */
    MetadataProvider?: IMetadataProvider | null;
    /** Optional raw run data bag (`ExecuteAgentParams.data`). */
    RunData?: Record<string, unknown>;
}

/** Context supplied to {@link BaseServerActionableCommandHandler.GetPromptInstructions}. */
export interface ServerActionableCommandPromptContext {
    Agent?: MJAIAgentEntityExtended | null;
    PromptParams?: Record<string, unknown>;
}

/** Context supplied to {@link BaseServerActionableCommandHandler.HandleHeadless}. */
export interface ServerActionableCommandHeadlessContext {
    /** Authenticated caller submitting the headless command response. */
    ContextUser: UserInfo;
    /** Optional per-request metadata provider. */
    MetadataProvider?: IMetadataProvider | null;
    /** Optional conversation ID for audit/logging correlation. */
    ConversationId?: string | null;
    /** Optional conversation detail ID for audit/logging correlation. */
    ConversationDetailId?: string | null;
}

/** Structured outcome returned by {@link BaseServerActionableCommandHandler.HandleHeadless}. */
export interface HeadlessActionableCommandResult {
    Success: boolean;
    Message?: string;
    Data?: Record<string, unknown>;
}

/**
 * Abstract base class for server-side pluggable {@link ActionableCommand} handlers.
 *
 * Register subclasses with:
 * ```ts
 * @RegisterClass(BaseServerActionableCommandHandler, 'fpna:approve-scenario')
 * export class ApproveScenarioCommandHandler extends BaseServerActionableCommandHandler<CustomActionableCommand> { ... }
 * ```
 */
@RequiresSubclass()
export abstract class BaseServerActionableCommandHandler<
    TCmd extends ActionableCommand = ActionableCommand,
> {
    /**
     * Optional server-side anti-spoofing, scope/payload validation, and deduplication hook
     * invoked before commands are persisted to `ConversationDetail.ActionableCommands` or
     * returned to headless/GraphQL callers.
     */
    public Sanitize?(
        commands: readonly TCmd[],
        context: ServerActionableCommandSanitizeContext
    ): Promise<TCmd[]> | TCmd[];

    /**
     * Optional prompt-instruction snippet contributed when this command plugin is enabled
     * for the executing agent.
     */
    public GetPromptInstructions?(
        context: ServerActionableCommandPromptContext
    ): string | null;

    /**
     * Optional headless execution seam invoked by server services or the GraphQL
     * `HandleAgentActionableCommand` mutation when a headless caller responds to an
     * actionable command programmatically.
     */
    public HandleHeadless?(
        command: TCmd,
        responsePayload: Record<string, unknown>,
        context: ServerActionableCommandHeadlessContext
    ): Promise<HeadlessActionableCommandResult>;
}

/**
 * Resolves the highest-priority registered {@link BaseServerActionableCommandHandler}
 * for `commandType`, or `null` if no handler is registered.
 */
export function ResolveServerActionableCommandHandler<
    TCmd extends ActionableCommand = ActionableCommand,
>(commandType: string): BaseServerActionableCommandHandler<TCmd> | null {
    const clean = commandType.trim();
    if (!clean) {
        return null;
    }
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
        BaseServerActionableCommandHandler,
        clean
    );
    if (!registration) {
        return null;
    }
    return (
        MJGlobal.Instance.ClassFactory.CreateInstance<BaseServerActionableCommandHandler<TCmd>>(
            BaseServerActionableCommandHandler,
            clean
        ) ?? null
    );
}

/**
 * Returns one instance of every distinct registered {@link BaseServerActionableCommandHandler}
 * keyed by command type.
 */
export function GetAllRegisteredServerActionableCommandHandlers(): Map<
    string,
    BaseServerActionableCommandHandler
> {
    const result = new Map<string, BaseServerActionableCommandHandler>();
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
        BaseServerActionableCommandHandler
    );
    for (const reg of registrations) {
        const key = reg.Key?.trim();
        if (!key || result.has(key)) {
            continue;
        }
        const instance = ResolveServerActionableCommandHandler(key);
        if (instance) {
            result.set(key, instance);
        }
    }
    return result;
}

/**
 * Runs registered {@link BaseServerActionableCommandHandler.Sanitize} hooks over all
 * actionable commands grouped by `command.type`, preserving overall first-seen type order.
 */
export async function SanitizeActionableCommandsWithPlugins(
    commands: readonly ActionableCommand[] | undefined,
    context: ServerActionableCommandSanitizeContext
): Promise<ActionableCommand[] | undefined> {
    if (!commands || commands.length === 0) {
        return undefined;
    }

    const typeOrder: string[] = [];
    const grouped = new Map<string, ActionableCommand[]>();
    for (const cmd of commands) {
        if (!cmd || typeof cmd.type !== 'string' || !cmd.type.trim()) {
            continue;
        }
        const typeKey = cmd.type.trim();
        let list = grouped.get(typeKey);
        if (!list) {
            list = [];
            grouped.set(typeKey, list);
            typeOrder.push(typeKey);
        }
        list.push(cmd);
    }

    const sanitizedAll: ActionableCommand[] = [];
    for (const typeKey of typeOrder) {
        const group = grouped.get(typeKey) ?? [];
        const handler = ResolveServerActionableCommandHandler(typeKey);
        if (handler && typeof handler.Sanitize === 'function') {
            const cleaned = await handler.Sanitize(group, context);
            if (Array.isArray(cleaned) && cleaned.length > 0) {
                sanitizedAll.push(...cleaned);
            }
        } else {
            sanitizedAll.push(...group);
        }
    }

    return sanitizedAll.length > 0 ? sanitizedAll : undefined;
}

/**
 * Collects opt-in prompt instructions from all registered server actionable command handlers.
 */
export function CollectPluginActionableCommandPromptInstructions(
    context: ServerActionableCommandPromptContext
): string[] {
    const snippets: string[] = [];
    const handlers = GetAllRegisteredServerActionableCommandHandlers();
    for (const handler of handlers.values()) {
        if (typeof handler.GetPromptInstructions === 'function') {
            const text = handler.GetPromptInstructions(context);
            if (text && text.trim().length > 0) {
                snippets.push(text.trim());
            }
        }
    }
    return snippets;
}

/**
 * Dispatches a headless/GraphQL caller's structured response to the registered
 * {@link BaseServerActionableCommandHandler.HandleHeadless} handler for `command.type`.
 */
export async function HandleActionableCommandHeadless(
    command: ActionableCommand,
    responsePayload: Record<string, unknown>,
    context: ServerActionableCommandHeadlessContext
): Promise<HeadlessActionableCommandResult> {
    if (!command || typeof command.type !== 'string' || !command.type.trim()) {
        return {
            Success: false,
            Message: 'Invalid actionable command: missing non-empty type.',
        };
    }
    const handler = ResolveServerActionableCommandHandler(command.type);
    if (!handler || typeof handler.HandleHeadless !== 'function') {
        return {
            Success: false,
            Message: `No headless server handler is registered for actionable command type "${command.type}".`,
        };
    }
    return handler.HandleHeadless(command, responsePayload, context);
}
