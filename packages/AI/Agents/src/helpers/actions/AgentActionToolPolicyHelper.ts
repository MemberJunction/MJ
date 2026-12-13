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
import type { AgentAction, ExecuteAgentParams, RealtimeToolPolicy } from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import { POLICY_DENIED_RESULT_CODE } from '../base-agent-types';

/** Default leading verbs treated as read-only fallback when an action omits explicit read-only metadata. */
export const DEFAULT_READ_ONLY_ACTION_NAME_PREFIXES: readonly string[] = [
    'get', 'list', 'search', 'find', 'query', 'read', 'fetch', 'lookup',
    'describe', 'inspect', 'calculate', 'analyze', 'count', 'check', 'view', 'show',
];

/** Default leading verbs treated as mutating/outbound fallback when an action omits explicit metadata. */
export const DEFAULT_MUTATING_ACTION_NAME_PREFIXES: readonly string[] = [
    'create', 'update', 'delete', 'upsert', 'remove', 'archive', 'send', 'post',
    'modify', 'write', 'insert', 'drop', 'patch', 'put', 'merge', 'assign',
    'approve', 'reject', 'cancel', 'close', 'complete', 'trigger', 'deploy', 'publish',
];

/** Default object nouns paired with embedded write verbs (e.g. "HubSpot Create Contact"). */
export const DEFAULT_MUTATING_ACTION_OBJECT_NOUNS: readonly string[] = [
    'record', 'email', 'message', 'item', 'contact', 'deal', 'task',
    'notification', 'lead', 'ticket', 'company',
];

/** Optional rule overrides for {@link IsActionAllowedInReadOnlyMode}. */
export interface ReadOnlyActionNameRules {
    ReadOnlyPrefixes?: readonly string[];
    MutatingPrefixes?: readonly string[];
    MutatingObjectNouns?: readonly string[];
}

/**
 * Extracts lowercase ASCII letter tokens from `text` in a single linear pass (no regex backtracking).
 */
function extractLowercaseWords(text: string): string[] {
    const words: string[] = [];
    let start = -1;
    for (let i = 0; i <= text.length; i++) {
        const code = i < text.length ? text.charCodeAt(i) : 0;
        const isAlpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
        if (isAlpha) {
            if (start === -1) start = i;
        } else if (start !== -1) {
            words.push(text.slice(start, i).toLowerCase());
            start = -1;
        }
    }
    return words;
}

/**
 * Evaluates whether an action is permitted during read-only Side Question execution.
 *
 * Resolution precedence (metadata first, linear name fallback last):
 * 1. `Action.Config_Object.isReadOnly` (`true` allows, `false` blocks).
 * 2. `Action.Config_Object.sideEffectLevel` (`'read'` allows, `'write-recoverable'`/`'irreversible'` blocks).
 * 3. `Action.Config_Object.disallowWhenTainted === true` blocks.
 * 4. `Action.Config_Object.Verb` (integration routing metadata: read verbs allow, write verbs block).
 * 5. Linear word-token fallback on `Action.Name`.
 */
export function IsActionAllowedInReadOnlyMode(
    actionEntity: MJActionEntityExtended,
    rules?: ReadOnlyActionNameRules
): boolean {
    const readPrefixes = rules?.ReadOnlyPrefixes ?? DEFAULT_READ_ONLY_ACTION_NAME_PREFIXES;
    const mutatingPrefixes = rules?.MutatingPrefixes ?? DEFAULT_MUTATING_ACTION_NAME_PREFIXES;
    const objectNouns = rules?.MutatingObjectNouns ?? DEFAULT_MUTATING_ACTION_OBJECT_NOUNS;
    const cfg = actionEntity.Config_Object ??
        (actionEntity as { ConfigObject?: MJActionEntityExtended['Config_Object'] }).ConfigObject;

    if (cfg?.isReadOnly === true) return true;
    if (cfg?.isReadOnly === false) return false;
    if (cfg?.sideEffectLevel === 'read') return true;
    if (cfg?.sideEffectLevel === 'write-recoverable' || cfg?.sideEffectLevel === 'irreversible') return false;
    if (cfg?.disallowWhenTainted === true) return false;

    if (cfg?.Verb) {
        const verb = cfg.Verb.trim().toLowerCase();
        if (readPrefixes.includes(verb)) return true;
        if (mutatingPrefixes.includes(verb)) return false;
    }

    const words = extractLowercaseWords(actionEntity.Name ?? '');
    if (words.length === 0 || readPrefixes.includes(words[0])) return true;
    if (mutatingPrefixes.includes(words[0])) return false;
    if (words[0] === 'execute' && words[1] === 'mcp') return false;

    const embeddedWriteVerbs = ['create', 'update', 'delete', 'remove', 'send'];
    for (let i = 0; i < words.length - 1; i++) {
        if (embeddedWriteVerbs.includes(words[i]) && objectNouns.includes(words[i + 1])) {
            return false;
        }
    }
    return true;
}

/**
 * Evaluates whether an action invocation must be refused under Side Question `ReadOnlyMode`.
 * Returns a structured `POLICY_DENIED` {@link ActionResult} when blocked, or `null` when allowed.
 */
export function EvaluateSideQuestionReadOnlyAction(
    params: ExecuteAgentParams,
    action: AgentAction,
    actionEntity: MJActionEntityExtended,
    actionParams: ActionParam[],
    contextUser: UserInfo | undefined,
    isAllowed: (entity: MJActionEntityExtended, runParams?: ExecuteAgentParams) => boolean = (entity) => IsActionAllowedInReadOnlyMode(entity)
): ActionResult | null {
    if (!params.SideQuestionContext?.ReadOnlyMode) {
        return null;
    }
    if (isAllowed(actionEntity, params)) {
        return null;
    }
    const actionName = (actionEntity.Name || action.name || '').trim();
    return {
        Success: false,
        ResultCode: POLICY_DENIED_RESULT_CODE,
        Message: `Action "${actionName || action.name}" was blocked: Side Questions run in read-only mode and cannot run mutating or outbound actions.`,
        Params: [],
        RunParams: {
            Action: actionEntity,
            Params: actionParams,
            ContextUser: contextUser,
            Filters: [],
        },
    };
}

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
