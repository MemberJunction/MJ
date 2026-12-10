/**
 * @fileoverview Authoritative host narrowing and tool-policy contracts shared across
 * browser runtimes, MJServer resolvers, and realtime session services.
 *
 * All narrowing functions are strictly monotonic: a host or downstream layer can ONLY
 * restrict (narrow) channels, output modality, or tool policy — never widen an agent,
 * application, or persisted session restriction.
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    IsRealtimeOutputMode,
    MinRealtimeOutputMode,
    type RealtimeOutputMode,
} from '@memberjunction/ai';
import { IsPlainObject } from '@memberjunction/global';

/**
 * Tool execution ceiling for an agent or realtime session.
 * - `'full'`: normal user/agent permissions apply.
 * - `'read-only'`: strictly read-only execution; direct actions, delegated target runs,
 *   sub-agents, and entity/channel CRUD guards fail closed on any non-`'read'` operation.
 */
export type RealtimeToolPolicy = 'full' | 'read-only';

/** Valid {@link RealtimeToolPolicy} values, for runtime validation. */
export const REALTIME_TOOL_POLICIES: readonly RealtimeToolPolicy[] = ['full', 'read-only'];

/** Numeric restrictiveness rank: lower rank is stricter (`'read-only'` beats `'full'`). */
const TOOL_POLICY_RANK: Readonly<Record<RealtimeToolPolicy, number>> = {
    'read-only': 0,
    full: 1,
};

/** Type guard for {@link RealtimeToolPolicy}. */
export function IsRealtimeToolPolicy(value: unknown): value is RealtimeToolPolicy {
    return typeof value === 'string' && (REALTIME_TOOL_POLICIES as readonly string[]).includes(value);
}

/**
 * Monotonic narrowing across {@link RealtimeToolPolicy} layers: `'read-only'` always wins
 * over `'full'` so neither a host, sub-agent, nor credential refresh can widen a read-only ceiling.
 */
export function MinRealtimeToolPolicy(
    ...policies: ReadonlyArray<RealtimeToolPolicy | null | undefined>
): RealtimeToolPolicy {
    let best: RealtimeToolPolicy = 'full';
    for (const policy of policies) {
        if (policy && TOOL_POLICY_RANK[policy] < TOOL_POLICY_RANK[best]) {
            best = policy;
        }
    }
    return best;
}

/** Channel allow-list / block-list narrowing imposed by an embedding host surface. */
export interface RealtimeHostChannelNarrowing {
    /** When non-empty, only channels whose keys match this list survive (never lifts prior exclusions). */
    Only?: string[];
    /** Channels explicitly vetoed by the embedding host surface. */
    Exclude?: string[];
}

/**
 * Authoritative narrowing constraints imposed by an embedding host surface (e.g. Notetaker Studio).
 * Persisted server-side under protected session config keys and re-applied identically on token refresh.
 */
export interface RealtimeHostNarrowing {
    /** Optional channel allow-list / block-list. Never widens agent/app/registry policy. */
    Channels?: RealtimeHostChannelNarrowing;
    /** Host may force `'listen-only'`; never widens a `'listen-only'` agent/session back to `'audio-and-text'`. */
    OutputMode?: RealtimeOutputMode;
    /** Host may force `'read-only'`; never widens a `'read-only'` agent/session back to `'full'`. */
    ToolPolicy?: RealtimeToolPolicy;
}

/** Reads a trimmed, case-insensitively deduplicated string array from untyped JSON. */
function readNarrowingKeyList(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') {
            continue;
        }
        const trimmed = item.trim();
        const key = trimmed.toLowerCase();
        if (key.length > 0 && !seen.has(key)) {
            seen.add(key);
            out.push(trimmed);
        }
    }
    return out.length > 0 ? out : undefined;
}

/** Tolerantly normalizes an untyped {@link RealtimeHostNarrowing} payload (accepts PascalCase or camelCase). */
export function NormalizeRealtimeHostNarrowing(raw: unknown): RealtimeHostNarrowing | undefined {
    if (!IsPlainObject(raw)) {
        return undefined;
    }
    const result: RealtimeHostNarrowing = {};

    const rawChannels = raw['Channels'] ?? raw['channels'];
    if (IsPlainObject(rawChannels)) {
        const only = readNarrowingKeyList(rawChannels['Only'] ?? rawChannels['only']);
        const exclude = readNarrowingKeyList(rawChannels['Exclude'] ?? rawChannels['exclude']);
        if (only || exclude) {
            result.Channels = {
                ...(only ? { Only: only } : {}),
                ...(exclude ? { Exclude: exclude } : {}),
            };
        }
    }

    const rawOutputMode = raw['OutputMode'] ?? raw['outputMode'];
    if (IsRealtimeOutputMode(rawOutputMode)) {
        result.OutputMode = rawOutputMode;
    }

    const rawToolPolicy = raw['ToolPolicy'] ?? raw['toolPolicy'];
    if (IsRealtimeToolPolicy(rawToolPolicy)) {
        result.ToolPolicy = rawToolPolicy;
    }

    return Object.keys(result).length > 0 ? result : undefined;
}

/** Safely parses a JSON string into a normalized {@link RealtimeHostNarrowing}, returning `undefined` on invalid input. */
export function ParseRealtimeHostNarrowing(json: string | null | undefined): RealtimeHostNarrowing | undefined {
    if (typeof json !== 'string' || json.trim().length === 0) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(json);
        return NormalizeRealtimeHostNarrowing(parsed);
    } catch {
        return undefined;
    }
}

/**
 * Intersects two {@link RealtimeHostNarrowing} objects monotonically so the result is always
 * at least as restrictive as BOTH inputs (never widens `Only`, always unions `Exclude`, and
 * clamps `OutputMode` and `ToolPolicy` to the stricter value).
 */
export function NarrowRealtimeHostNarrowing(
    base: RealtimeHostNarrowing | null | undefined,
    overlay: RealtimeHostNarrowing | null | undefined
): RealtimeHostNarrowing | undefined {
    if (!base && !overlay) {
        return undefined;
    }
    if (!base) {
        return NormalizeRealtimeHostNarrowing(overlay);
    }
    if (!overlay) {
        return NormalizeRealtimeHostNarrowing(base);
    }

    const result: RealtimeHostNarrowing = {};

    const baseOnly = base.Channels?.Only;
    const overlayOnly = overlay.Channels?.Only;
    let combinedOnly: string[] | undefined;
    if (baseOnly && baseOnly.length > 0 && overlayOnly && overlayOnly.length > 0) {
        const overlaySet = new Set(overlayOnly.map((k) => k.trim().toLowerCase()));
        combinedOnly = baseOnly.filter((k) => overlaySet.has(k.trim().toLowerCase()));
    } else if (baseOnly && baseOnly.length > 0) {
        combinedOnly = [...baseOnly];
    } else if (overlayOnly && overlayOnly.length > 0) {
        combinedOnly = [...overlayOnly];
    }

    const combinedExclude = readNarrowingKeyList([
        ...(base.Channels?.Exclude ?? []),
        ...(overlay.Channels?.Exclude ?? []),
    ]);

    if (combinedOnly !== undefined || combinedExclude !== undefined) {
        result.Channels = {
            ...(combinedOnly !== undefined ? { Only: combinedOnly } : {}),
            ...(combinedExclude !== undefined ? { Exclude: combinedExclude } : {}),
        };
    }

    if (base.OutputMode || overlay.OutputMode) {
        result.OutputMode = MinRealtimeOutputMode(base.OutputMode, overlay.OutputMode);
    }
    if (base.ToolPolicy || overlay.ToolPolicy) {
        result.ToolPolicy = MinRealtimeToolPolicy(base.ToolPolicy, overlay.ToolPolicy);
    }

    return Object.keys(result).length > 0 ? result : undefined;
}
