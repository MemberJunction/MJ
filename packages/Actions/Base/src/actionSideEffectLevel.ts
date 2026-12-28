/**
 * @fileoverview Authoritative, fail-closed side-effect classification for MemberJunction Actions.
 *
 * Used by `ToolPolicy: 'read-only'` gates across direct realtime actions, delegated agent runs,
 * and sub-agent propagation. Resolution precedence:
 * 1. Explicit side effects win unless a sensitive action also declares itself read-only.
 * 2. If `disallowWhenTainted === true`, fail closed to `'irreversible'`.
 * 3. Integration action read `Verb` (`Get`, `List`, `Search`, `Find`, `Query`) with `disallowWhenTainted !== true` -> `'read'`.
 * 4. Fail-closed default for every unannotated/unknown action -> `'write-recoverable'`.
 *
 * Never guesses safety from action display names.
 *
 * @module @memberjunction/actions-base
 */

import type { MJActionEntity_IActionConfiguration } from '@memberjunction/core-entities';
import { IsPlainObject } from '@memberjunction/global';

/** Authoritative side-effect classification for fail-closed `ToolPolicy` enforcement. */
export type ActionSideEffectLevel = 'read' | 'write-recoverable' | 'irreversible';

/** Valid {@link ActionSideEffectLevel} values, for runtime validation. */
export const ACTION_SIDE_EFFECT_LEVELS: readonly ActionSideEffectLevel[] = [
    'read',
    'write-recoverable',
    'irreversible',
];

/** Integration action `Verb` values known to perform strictly read-only retrieval. */
const READ_INTEGRATION_VERBS: ReadonlySet<string> = new Set([
    'get',
    'list',
    'search',
    'find',
    'query',
]);

/**
 * Permissive structural view of `MJActionEntity_IActionConfiguration` allowing untrusted string
 * values for `sideEffectLevel` so {@link ResolveActionSideEffectLevel} can validate them fail-closed.
 */
export interface ActionSideEffectConfigObject
    extends Omit<Partial<MJActionEntity_IActionConfiguration>, 'sideEffectLevel'> {
    sideEffectLevel?: ActionSideEffectLevel | string; // case-violation-ok-legacy-back-compat: mirrors persisted MJ: Actions.Config JSON key
}

/** Minimal structural shape accepted by {@link ResolveActionSideEffectLevel}. */
export interface ActionSideEffectCandidate {
    /** Raw JSON column on `MJActionEntity` (`Config_`). */
    readonly Config_?: string | null;
    /** Optional raw JSON string on lightweight DTOs/mocks (note `BaseEntity.Config` is a method, ignored). */
    readonly Config?: unknown;
    /** Parsed JSONType accessor on `MJActionEntity`. */
    readonly ConfigObject?: ActionSideEffectConfigObject | null;
}

/** Type guard for {@link ActionSideEffectLevel}. */
export function IsActionSideEffectLevel(value: unknown): value is ActionSideEffectLevel {
    return typeof value === 'string' && (ACTION_SIDE_EFFECT_LEVELS as readonly string[]).includes(value);
}

/** Safely extracts the structured configuration object from an action entity or raw JSON string. */
function readActionConfigObject(
    actionEntity: ActionSideEffectCandidate | null | undefined
): Record<string, unknown> | null {
    if (!actionEntity) {
        return null;
    }
    if (IsPlainObject(actionEntity.ConfigObject)) {
        return actionEntity.ConfigObject as Record<string, unknown>;
    }
    const rawJson =
        typeof actionEntity.Config_ === 'string' && actionEntity.Config_.trim().length > 0
            ? actionEntity.Config_
            : typeof actionEntity.Config === 'string' && actionEntity.Config.trim().length > 0
              ? actionEntity.Config
              : null;
    if (rawJson) {
        try {
            const parsed: unknown = JSON.parse(rawJson);
            return IsPlainObject(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * Resolves the authoritative side-effect level of an action entity using fail-closed semantics.
 *
 * Precedence:
 * 1. Explicit levels win except for `read` on an action that disallows tainted input.
 * 2. Explicit `disallowWhenTainted === true` fails closed to `'irreversible'`.
 * 3. Integration `Verb` in `{Get, List, Search, Find, Query}` (case-insensitive) -> `'read'`.
 * 4. All other / unannotated / missing actions fail closed to `'write-recoverable'`.
 */
export function ResolveActionSideEffectLevel(
    actionEntity: ActionSideEffectCandidate | null | undefined
): ActionSideEffectLevel {
    const config = readActionConfigObject(actionEntity);
    if (!config) {
        return 'write-recoverable';
    }

    const explicit = config['sideEffectLevel'];
    // Even a read can disclose protected data (for example, by reversing a pseudonym).
    if (IsActionSideEffectLevel(explicit) && !(explicit === 'read' && config['disallowWhenTainted'] === true)) {
        return explicit;
    }

    if (config['disallowWhenTainted'] === true) {
        return 'irreversible';
    }

    const verb = config['Verb'];
    if (typeof verb === 'string' && READ_INTEGRATION_VERBS.has(verb.trim().toLowerCase())) {
        return 'read';
    }

    return 'write-recoverable';
}

/** Convenience predicate: `true` strictly when {@link ResolveActionSideEffectLevel} resolves to `'read'`. */
export function IsReadOnlyAction(actionEntity: ActionSideEffectCandidate | null | undefined): boolean {
    return ResolveActionSideEffectLevel(actionEntity) === 'read';
}
