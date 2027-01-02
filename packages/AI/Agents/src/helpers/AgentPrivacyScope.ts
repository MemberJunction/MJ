import { GetActiveAIPrivacyScope } from '@memberjunction/ai';
import type { AgentConfiguration, AIPromptExecutionScope, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { AIEngine, type GovernedAIDriverOptions } from '@memberjunction/aiengine';
import { NormalizeUUID } from '@memberjunction/global';

type AgentPrivacyParams = Pick<
    ExecuteAgentParams,
    'agent' | 'configurationId' | 'PrivacyRequirementID' | 'InheritedPrivacyRequirementIDs'
>;

type PromptPrivacyScope = Pick<AIPromptExecutionScope, 'PrivacyRequirementID' | 'InheritedPrivacyRequirementIDs'>;

/**
 * FLS-safe reader for `PrivacyRequirementID` / `DefaultPrivacyRequirementID` that falls back to
 * server-side `AIEngine` catalog metadata if Field-Level Security hides the column from the caller.
 */
function readPrivacyFieldSafe<TField extends 'PrivacyRequirementID' | 'DefaultPrivacyRequirementID'>(
    entity: unknown,
    fieldName: TField,
    fallback?: () => unknown
): string | null {
    const readRaw = (obj: unknown): string | null => {
        if (!obj || typeof obj !== 'object') return null;
        const rec = obj as Record<string, unknown> & {
            IsFieldReadableByActiveUser?: (f: string) => boolean;
        };
        if (typeof rec.IsFieldReadableByActiveUser === 'function' && !rec.IsFieldReadableByActiveUser(fieldName)) {
            return null;
        }
        try {
            const val = rec[fieldName];
            return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
        } catch {
            return null;
        }
    };
    return readRaw(entity) ?? (fallback ? readRaw(fallback()) : null);
}

/**
 * Monotonically collects all `AIPrivacyRequirement.ID` values that apply to an agent run across:
 * 1. Active `AsyncLocalStorage` privacy scope (outer caller / parent agent)
 * 2. `params.InheritedPrivacyRequirementIDs` (delegated from parent agent)
 * 3. `params.PrivacyRequirementID` (per-run tightening)
 * 4. `params.agent`'s full `BaseAgentID` inheritance chain + FLS-safe direct `agent.PrivacyRequirementID`
 * 5. `params.configurationId`'s `AIConfiguration` chain (`DefaultPrivacyRequirementID`)
 * 6. Rendered `config.systemPrompt` and `config.childPrompt` (`PrivacyRequirementID`)
 *
 * Returns a deduplicated array preserving encounter order. Never drops or loosens any requirement.
 */
export function CollectAgentPrivacyRequirementIDs(
    params: AgentPrivacyParams,
    config?: AgentConfiguration
): string[] {
    const collected: string[] = [];
    const seen = new Set<string>();
    const push = (id: string | null | undefined): void => {
        if (!id || id.trim().length === 0) return;
        const norm = NormalizeUUID(id);
        if (!seen.has(norm)) {
            seen.add(norm);
            collected.push(id.trim());
        }
    };

    const activeScope = GetActiveAIPrivacyScope();
    for (const id of activeScope?.RequirementIDs ?? []) {
        push(id);
    }
    for (const id of params.InheritedPrivacyRequirementIDs ?? []) {
        push(id);
    }
    push(params.PrivacyRequirementID);

    const engine = AIEngine.Instance;

    // 0. Instance-wide default privacy requirement + IsDefault AIConfiguration floor (P0-1 / P1-2)
    if (engine?.InstanceDefaultPrivacyRequirementID) {
        push(engine.InstanceDefaultPrivacyRequirementID);
    }
    const defaultCfg = (engine?.Configurations ?? []).find(
        (c) => c.IsDefault === true && typeof c.Status === 'string' && c.Status.trim().toLowerCase() === 'active'
    );
    if (defaultCfg) {
        push(readPrivacyFieldSafe(defaultCfg, 'DefaultPrivacyRequirementID'));
    }

    if (params.agent?.ID && typeof engine?.GetAgentPrivacyRequirementChain === 'function') {
        for (const entry of engine.GetAgentPrivacyRequirementChain(params.agent.ID)) {
            push(entry.ID);
        }
    }
    const agentFallback = () => (params.agent?.ID ? engine?.GetAgentByID?.(params.agent.ID) : undefined);
    push(readPrivacyFieldSafe(params.agent, 'PrivacyRequirementID', agentFallback));

    // Also include requirements attached to the agent's configured prompts (P1-8)
    if (params.agent?.ID && Array.isArray(engine?.AgentPrompts)) {
        const agentNorm = NormalizeUUID(params.agent.ID);
        for (const ap of engine.AgentPrompts) {
            if (ap.AgentID && NormalizeUUID(ap.AgentID) === agentNorm && ap.PromptID) {
                const pr = engine.GetPromptByID?.(ap.PromptID);
                if (pr) {
                    push(readPrivacyFieldSafe(pr, 'PrivacyRequirementID'));
                }
            }
        }
    }

    if (params.configurationId && typeof engine?.GetConfigurationChain === 'function') {
        try {
            const chain = engine.GetConfigurationChain(params.configurationId);
            for (const cfg of chain) {
                push(readPrivacyFieldSafe(cfg, 'DefaultPrivacyRequirementID'));
            }
        } catch {
            // Broken/cyclic configuration chains fail closed inside AIPrivacyPolicyEvaluator
        }
    }

    if (config?.systemPrompt) {
        push(readPrivacyFieldSafe(config.systemPrompt, 'PrivacyRequirementID', () => engine?.GetPromptByID?.(config.systemPrompt.ID)));
    }
    if (config?.childPrompt) {
        push(readPrivacyFieldSafe(config.childPrompt, 'PrivacyRequirementID', () => engine?.GetPromptByID?.(config.childPrompt.ID)));
    }

    return collected;
}

/**
 * Projects monotonic privacy requirement scope onto an `AIPromptParams` / `AIPromptExecutionScope`.
 */
export function AgentPromptPrivacyScope(
    params: AgentPrivacyParams,
    config?: AgentConfiguration
): PromptPrivacyScope {
    const inherited = CollectAgentPrivacyRequirementIDs(params, config);
    return {
        PrivacyRequirementID: params.PrivacyRequirementID,
        InheritedPrivacyRequirementIDs: inherited.length > 0 ? inherited : undefined,
    };
}

/**
 * Builds the monotonic privacy scope delegated from a parent agent to a sub-agent, handoff target,
 * or realtime co-agent. A child can tighten requirements via its own metadata or configuration,
 * never loosen any requirement inherited from its parent.
 */
export function DelegatedPrivacyScope(
    params: AgentPrivacyParams,
    config?: AgentConfiguration
): Pick<ExecuteAgentParams, 'InheritedPrivacyRequirementIDs'> {
    const inherited = CollectAgentPrivacyRequirementIDs(params, config);
    return inherited.length > 0 ? { InheritedPrivacyRequirementIDs: inherited } : {};
}

/**
 * Convenience gateway for agent subclasses (e.g., `HarnessAgentBase`) that depend on
 * `@memberjunction/ai-agents` without declaring a direct dependency on `@memberjunction/aiengine`.
 */
export async function AssertAgentPrivacyCompliance(
    options: Omit<GovernedAIDriverOptions, 'BaseClass' | 'ExtraConstructorArgs' | 'APIKey' | 'OpenAICompatibleConfig'>
): ReturnType<typeof AIEngine.Instance.AssertPrivacyCompliance> {
    if (typeof AIEngine.Instance?.AssertPrivacyCompliance !== 'function') {
        return { requirement: null, evaluation: null, auditSnapshot: null };
    }
    return AIEngine.Instance.AssertPrivacyCompliance(options);
}
