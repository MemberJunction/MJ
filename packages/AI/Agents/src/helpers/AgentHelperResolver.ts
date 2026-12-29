/**
 * @fileoverview Centralized resolution and per-run caching of pluggable `BaseAgent*Helper`
 * instances via `MJGlobal.Instance.ClassFactory`.
 *
 * Resolution precedence:
 * 1. Per-agent `helperPlugins` entry (`driverClass`, admin-only; **FORBIDDEN** for code-only
 *    security seams listed in {@link CODE_ONLY_HELPER_SEAMS}).
 * 2. Global `@RegisterClass(BaseHelper)` registration (highest priority wins).
 * 3. Direct instantiation of `DefaultCtor` fallback (safeguard when tests clear `ClassFactory`).
 *
 * @module @memberjunction/ai-agents
 */

import {
    IsForbiddenMetadataHelperSeam,
    ParseAgentHelperPlugins,
    type AgentHelperPluginEntry,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { type EffectiveAgentProperties } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    IsEngineBoundToProvider,
    ResolveProviderScopedEffectiveAgentProperties,
} from '../learning/CanonLearningPromptUtils';
import type { ProviderScopedEffectiveAgentProperties } from '../learning/CanonProviderModelBinding';
import {
    CODE_ONLY_HELPER_SEAMS,
    type AgentHelperPluginConfig,
    type AgentHelperSeamKey,
} from './base-agent-types';

/**
 * Constructor type for a zero-arg pluggable helper class.
 */
export type AgentHelperConstructor<T> = new () => T;

/**
 * Input options for {@link ResolveAgentHelper}.
 */
export interface ResolveAgentHelperOptions<TBase> {
    /** Seam key identifying the helper domain (checked against {@link CODE_ONLY_HELPER_SEAMS}). */
    SeamKey: AgentHelperSeamKey;
    /** Pluggable base token class registered with `@RegisterClass(BaseClass, ...)`. */
    BaseClass: AgentHelperConstructor<TBase>;
    /** Default implementation constructor used if `ClassFactory` has no registration loaded. */
    DefaultClass: AgentHelperConstructor<TBase>;
    /** Optional per-agent plugin `driverClass` override from `AIAgent.Configuration.helperPlugins`. */
    DriverClass?: string | null;
}

/** Default registration key used by built-in `Agent*Helper` implementations (avoids ClassFactory null-key warnings). */
export const DEFAULT_AGENT_HELPER_KEY = 'Default';

/**
 * Typed error thrown when a configured agent helper plugin cannot be resolved (either because
 * the requested seam is strictly code-only or because the `driverClass` is not registered).
 */
export class AgentHelperResolutionError extends Error {
    public readonly SeamKey: string;
    public readonly DriverClass: string;
    public readonly Reason: 'code-only' | 'unregistered';

    public constructor(
        message: string,
        seamKey: string,
        driverClass: string,
        reason: 'code-only' | 'unregistered'
    ) {
        super(message);
        this.name = 'AgentHelperResolutionError';
        this.SeamKey = seamKey;
        this.DriverClass = driverClass;
        this.Reason = reason;
    }
}

/**
 * Resolves a helper instance for the requested seam via `MJGlobal.Instance.ClassFactory`.
 *
 * Enforces the hard security invariant that code-only seams (`limits`, `actionPolicy`, `setup`,
 * `steps`, `actions`, `subAgents`) can **never** be replaced via metadata `DriverClass` configuration.
 *
 * Resolution order when `DriverClass` is omitted:
 * 1. Global unkeyed `@RegisterClass(BaseClass)` override (if registered by a consumer).
 * 2. Highest-priority `@RegisterClass(BaseClass, 'Default')` registration (built-in default or downstream override).
 * 3. Direct instantiation of `DefaultClass` fallback (safeguard when tests clear `ClassFactory`).
 */
export function ResolveAgentHelper<TBase>(options: ResolveAgentHelperOptions<TBase>): TBase {
    const trimmedDriver = options.DriverClass?.trim();
    if (trimmedDriver && trimmedDriver.length > 0) {
        if (CODE_ONLY_HELPER_SEAMS.has(options.SeamKey) || IsForbiddenMetadataHelperSeam(options.SeamKey)) {
            throw new AgentHelperResolutionError(
                `Security violation: helper seam '${options.SeamKey}' is code-only and cannot be overridden ` +
                `via agent metadata helperPlugins (requested driverClass '${trimmedDriver}'). ` +
                `Use @RegisterClass in server code instead.`,
                options.SeamKey,
                trimmedDriver,
                'code-only'
            );
        }
        const keyed = MJGlobal.Instance.ClassFactory.TryCreateInstance<TBase>(options.BaseClass, trimmedDriver);
        if (keyed.Resolved && keyed.Instance) {
            return keyed.Instance;
        }
        throw new AgentHelperResolutionError(
            `Failed to resolve helper plugin '${trimmedDriver}' for seam '${options.SeamKey}': ` +
            (keyed.Reason ?? 'no matching @RegisterClass registration found'),
            options.SeamKey,
            trimmedDriver,
            'unregistered'
        );
    }

    const factory = MJGlobal.Instance.ClassFactory;
    const defaultKeyLower = DEFAULT_AGENT_HELPER_KEY.toLowerCase();
    // Only consider truly unkeyed global overrides or explicit 'Default' registrations —
    // never let a keyed per-agent plugin (e.g. 'AcmePayloadHelper') bleed into unrelated agents.
    const globalRegs = factory
        .GetAllRegistrations(options.BaseClass)
        .filter((reg) => {
            const key = reg.Key?.trim().toLowerCase() ?? '';
            return key === '' || key === defaultKeyLower;
        });

    if (globalRegs.length > 0) {
        let best = globalRegs[0];
        for (let i = 1; i < globalRegs.length; i++) {
            // Highest priority wins; on ties, later registration wins (matches ClassFactory semantics).
            if (globalRegs[i].Priority >= best.Priority) {
                best = globalRegs[i];
            }
        }
        const SubClassCtor = best.SubClass as AgentHelperConstructor<TBase>;
        return new SubClassCtor();
    }

    return new options.DefaultClass();
}

/**
 * Per-`BaseAgent` instance helper cache. Cleared at the start of each `Execute()` run so
 * per-agent `helperPlugins` and newly registered `@RegisterClass` overrides take effect cleanly.
 */
export class AgentHelperCache {
    private readonly _instances = new Map<AgentHelperSeamKey, object>();
    private _pluginsBySeam = new Map<AgentHelperSeamKey, string>();

    /**
     * Resets cached helper instances and applies optional per-agent plugin bindings for a new run.
     */
    public ResetForRun(plugins?: ReadonlyArray<AgentHelperPluginConfig | AgentHelperPluginEntry>): void {
        this._instances.clear();
        this._pluginsBySeam.clear();
        if (!plugins || plugins.length === 0) {
            return;
        }
        // Sort ascending by priority so higher-priority entries win in the map.
        const sorted = [...plugins].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
        for (const plugin of sorted) {
            const seamKey = plugin.seam.trim();
            if (CODE_ONLY_HELPER_SEAMS.has(seamKey as AgentHelperSeamKey) || IsForbiddenMetadataHelperSeam(seamKey)) {
                throw new AgentHelperResolutionError(
                    `Security violation: helper seam '${plugin.seam}' is code-only and cannot be configured ` +
                    `in agent helperPlugins (driverClass '${plugin.driverClass}').`,
                    plugin.seam,
                    plugin.driverClass ?? '',
                    'code-only'
                );
            }
            if (plugin.driverClass?.trim()) {
                this._pluginsBySeam.set(seamKey as AgentHelperSeamKey, plugin.driverClass.trim());
            }
        }
    }

    /**
     * Returns the cached helper for `options.SeamKey`, resolving it lazily via
     * {@link ResolveAgentHelper} on first access.
     */
    public GetOrResolve<TBase extends object>(options: Omit<ResolveAgentHelperOptions<TBase>, 'DriverClass'>): TBase {
        const existing = this._instances.get(options.SeamKey);
        if (existing) {
            return existing as TBase;
        }
        const driverClass = this._pluginsBySeam.get(options.SeamKey);
        const resolved = ResolveAgentHelper<TBase>({
            ...options,
            DriverClass: driverClass,
        });
        this._instances.set(options.SeamKey, resolved);
        return resolved;
    }
}

/**
 * Safely resolves cascaded `EffectiveAgentProperties` for `agent` via `AIEngine.Instance`
 * (`Agent -> BaseAgent Chain -> Category -> Parent Categories -> AgentType -> System Default`).
 * Returns `null` silently ONLY when `AIEngine` is unconfigured (isolated unit tests); logs any
 * unexpected resolution error via `LogError` and re-throws if `failClosedOnUnexpectedError` is true.
 */
export function SafeResolveEffectiveAgentProperties(
    agent: MJAIAgentEntityExtended | null | undefined,
    failClosedOnUnexpectedError?: boolean,
): EffectiveAgentProperties | null;
export function SafeResolveEffectiveAgentProperties(
    agent: MJAIAgentEntityExtended | null | undefined,
    failClosedOnUnexpectedError: boolean,
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
): ProviderScopedEffectiveAgentProperties | null;
export function SafeResolveEffectiveAgentProperties(
    agent: MJAIAgentEntityExtended | null | undefined,
    failClosedOnUnexpectedError: boolean = false,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): EffectiveAgentProperties | ProviderScopedEffectiveAgentProperties | null {
    if (!agent) {
        return null;
    }
    try {
        // Astra R9-M2 / R10-H5: Never inherit defaults from global AIEngine.Instance when executing on a different provider.
        if (provider && !IsEngineBoundToProvider(AIEngine.Instance, provider)) {
            return ResolveProviderScopedEffectiveAgentProperties(agent, provider, contextUser);
        }
        if (typeof AIEngine.Instance?.ResolveEffectiveAgentProperties === 'function') {
            return AIEngine.Instance.ResolveEffectiveAgentProperties(agent);
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isUnconfigured = !AIEngine.Instance?.Loaded || /not configured|Config\(\)/i.test(msg);
        if (!isUnconfigured) {
            LogError(
                `SafeResolveEffectiveAgentProperties: unexpected error resolving cascade for agent '${agent.Name ?? agent.ID}': ${msg}`
            );
            if (failClosedOnUnexpectedError) {
                throw err;
            }
        }
    }
    return null;
}

/**
 * Resolves the ordered per-run `helperPlugins` list combining cascaded metadata bindings
 * (`AgentType -> Categories -> BaseAgent chain -> Agent`) with optional programmatic overrides.
 */
export function ResolveAgentHelperPluginsForRun(
    agent: MJAIAgentEntityExtended | null | undefined,
    runtimePlugins?: ReadonlyArray<AgentHelperPluginConfig | AgentHelperPluginEntry>,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Array<AgentHelperPluginConfig | AgentHelperPluginEntry> {
    const effective = SafeResolveEffectiveAgentProperties(agent, false, provider, contextUser);
    const cascaded = effective?.HelperPlugins ?? [];
    const metadataPlugins: AgentHelperPluginEntry[] =
        cascaded.length > 0
            ? cascaded
            : [
                  ...ParseAgentHelperPlugins(agent?.Configuration),
                  ...ParseAgentHelperPlugins(agent?.TypeConfiguration),
              ];
    return [...metadataPlugins, ...(runtimePlugins ?? [])];
}

/** Options controlling {@link IsAgentMemoryEligible}. */
export interface AgentMemoryEligibilityOptions {
    /** Optional agent IDs to exclude (e.g. Memory Manager itself or the orchestrating workflow agent). */
    readonly ExcludeAgentIDs?: ReadonlyArray<string | null | undefined>;
    /** When `true`, excludes the built-in `'Memory Manager'` and `'Agent Learning: Canon Cycle Workflow'` system agents. */
    readonly ExcludeSystemLearningAgents?: boolean;
    /**
     * When `true`, excludes personal derived instances (`BaseAgentID != null && InstantiationMode === 'None'`)
     * while retaining shared base and org-derived agents that inherit effective memory settings (M7 / R2-M6).
     */
    readonly ExcludePersonalInstances?: boolean;
    /** Executing provider used to evaluate provider-scoped inheritance and defaults (Astra R9-M2). */
    readonly Provider?: IMetadataProvider;
    /** Calling principal for principal-scoped secondary provider catalog lookup (Astra R10-H5). */
    readonly ContextUser?: UserInfo;
}

const SYSTEM_LEARNING_AGENT_NAMES = new Set<string>([
    'memory manager',
    'agent learning: canon cycle workflow',
]);

/**
 * Shared effective memory-eligibility predicate used by BOTH `MemoryManagerAgent` and the
 * `Agent Learning: Canon Cycle Workflow` (Steps 0 & 1) so inheritance cascades (`BaseAgentID`,
 * `Configuration.memory.injectNotes`, `Configuration.memory.injectExamples`) never drift (M7 / R2-M6).
 */
export function IsAgentMemoryEligible(
    agent: MJAIAgentEntityExtended | null | undefined,
    options?: AgentMemoryEligibilityOptions,
): boolean {
    if (!agent || (agent.Status ?? '').trim().toLowerCase() !== 'active') {
        return false;
    }
    if (options?.ExcludeAgentIDs?.some((id) => Boolean(id) && UUIDsEqual(agent.ID, id!))) {
        return false;
    }
    if (options?.ExcludeSystemLearningAgents) {
        const lowerName = (agent.Name ?? '').trim().toLowerCase();
        if (SYSTEM_LEARNING_AGENT_NAMES.has(lowerName)) {
            return false;
        }
    }
    if (options?.ExcludePersonalInstances && Boolean(agent.BaseAgentID) && agent.InstantiationMode === 'None') {
        return false;
    }
    const effective = SafeResolveEffectiveAgentProperties(agent, false, options?.Provider, options?.ContextUser);
    const notesEnabled = effective?.InjectNotes ?? Boolean(agent.InjectNotes);
    const examplesEnabled = effective?.InjectExamples ?? Boolean(agent.InjectExamples);
    return notesEnabled || examplesEnabled;
}
