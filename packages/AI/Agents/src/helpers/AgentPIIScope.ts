import type {
    AgentConfiguration, AIPromptExecutionScope, ExecuteAgentParams, MJAIAgentEntityExtended
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { ConfiguredPIIPolicy } from '@memberjunction/ai-prompts';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { SafeResolveEffectiveAgentProperties } from './AgentHelperResolver.js';
import { AgentPromptPrivacyScope, DelegatedPrivacyScope } from './AgentPrivacyScope.js';

type AgentPIIParams = Pick<
    ExecuteAgentParams,
    'agent' | 'piiPolicy' | 'conversationId' | 'PIIConversationID' | 'configurationId' | 'PrivacyRequirementID' | 'InheritedPrivacyRequirementIDs'
>;
type PromptPIIScope = Pick<
    AIPromptExecutionScope,
    'agent' | 'agentId' | 'piiPolicy' | 'conversationId' | 'PrivacyRequirementID' | 'InheritedPrivacyRequirementIDs'
>;

type FieldReadableRedactionSource = {
    RedactionModeID?: string | null;
    IsFieldReadableByActiveUser?: (fieldName: string) => boolean;
};

function canReadRedactionMode(entity: FieldReadableRedactionSource | null | undefined): boolean {
    if (!entity) return false;
    return typeof entity.IsFieldReadableByActiveUser === 'function'
        ? entity.IsFieldReadableByActiveUser('RedactionModeID')
        : true;
}

function readPromptRedactionMode(entity: FieldReadableRedactionSource | null | undefined): string | null | undefined {
    return canReadRedactionMode(entity) ? entity?.RedactionModeID : undefined;
}

/**
 * Reads `RedactionModeID` from an agent entity without triggering `FieldSecurityError` when
 * Field-Level Security denies the entity's active user read access to that column. Falls back
 * to the server-readable `AIEngine` record when available so PII enforcement still applies
 * internally in server memory without exposing the restricted field to the caller.
 */
export function ReadAgentRedactionModeID(agent: MJAIAgentEntityExtended | null | undefined): string | null | undefined {
    if (!agent) return undefined;
    if (canReadRedactionMode(agent)) {
        return agent.RedactionModeID;
    }
    const cached = agent.ID ? AIEngine.Instance.GetAgentByID?.(agent.ID) : undefined;
    if (cached && cached !== agent && canReadRedactionMode(cached)) {
        return cached.RedactionModeID;
    }
    return undefined;
}

/** Actions and helper prompts can run before the first turn renders the agent's prompt tree. */
function linkedPromptMode(agent: MJAIAgentEntityExtended): string | undefined {
    if (!agent?.ID) return undefined;
    const engine = AIEngine.Instance;
    const links = engine.GetEffectiveAgentPrompts?.(agent.ID, 'Active') ?? (engine.AgentPrompts ?? [])
        .filter(link => UUIDsEqual(link.AgentID, agent.ID) && link.Status === 'Active')
        .sort((a, b) => a.ExecutionOrder - b.ExecutionOrder);
    const typeID = agent.BaseAgentID ? SafeResolveEffectiveAgentProperties(agent, true)?.TypeID ?? agent.TypeID : agent.TypeID;
    const systemID = typeID && engine.AgentTypes?.find(type => UUIDsEqual(type.ID, typeID))?.SystemPromptID;
    if (!links.length && !systemID) return undefined;
    const prompts = IndexByUUID(engine.Prompts ?? []);
    for (const link of links) {
        const mode = readPromptRedactionMode(prompts.Get(link.PromptID));
        if (mode != null) return mode;
    }
    return systemID ? readPromptRedactionMode(prompts.Get(systemID)) ?? undefined : undefined;
}

function agentMode(agent: MJAIAgentEntityExtended, config?: AgentConfiguration) {
    // Reuse the rendered prompt pair on the turn path. Before setup (notably naming), consult the active links.
    const mode = config?.childPrompt || config?.systemPrompt
        ? readPromptRedactionMode(config.childPrompt) ?? readPromptRedactionMode(config.systemPrompt)
        : linkedPromptMode(agent);
    return mode ?? ReadAgentRedactionModeID(agent);
}

function hasExplicitMode(policy: AgentPIIParams['piiPolicy']): boolean {
    return typeof policy === 'string' || !!policy?.Mode || policy?.RedactionModeID != null;
}

/** Project only the effective mode. Never spread the agent entity into a prompt or a log. */
export function AgentPromptPIIScope(params: AgentPIIParams, runID?: string, config?: AgentConfiguration): PromptPIIScope {
    return {
        ...AgentPromptPrivacyScope(params, config),
        piiPolicy: params.piiPolicy,
        agentId: params.agent?.ID,
        agent: { RedactionModeID: hasExplicitMode(params.piiPolicy) ? ReadAgentRedactionModeID(params.agent) : agentMode(params.agent, config) },
        conversationId: params.PIIConversationID ?? params.conversationId ?? runID
    };
}

/** The common scope for the agent's auxiliary prompts, including work started before the first turn. */
export function AgentPromptExecutionScope(params: ExecuteAgentParams, runID?: string, config?: AgentConfiguration): AIPromptExecutionScope {
    return {
        ...AgentPromptPIIScope(params, runID, config),
        contextUser: params.contextUser,
        provider: params.provider,
        configurationId: params.configurationId,
        apiKeys: params.apiKeys,
        CredentialScope: params.CredentialScope
    };
}

/** Runtime overrides (including Off) travel intact. A parent metadata mode fills an unprotected child. */
export function DelegatedPIIScope(params: AgentPIIParams, child: MJAIAgentEntityExtended, childConfigurationID?: string,
    runID?: string, config?: AgentConfiguration): Pick<ExecuteAgentParams, 'piiPolicy' | 'PIIConversationID' | 'InheritedPrivacyRequirementIDs'> {
    const privacyScope = DelegatedPrivacyScope(params, config);
    const PIIConversationID = params.PIIConversationID ?? params.conversationId ?? runID;
    const runtime = params.piiPolicy;
    if (hasExplicitMode(runtime)) {
        return { ...privacyScope, piiPolicy: runtime, PIIConversationID };
    }
    const parentMode = agentMode(params.agent, config) ?? (params.configurationId
        ? ConfiguredPIIPolicy({ configurationId: params.configurationId })?.RedactionModeID : undefined);
    // An inherited configuration isn't a child override. A preset may select its own protected chain.
    const childPreset = childConfigurationID && !UUIDsEqual(childConfigurationID, params.configurationId);
    if (parentMode == null || agentMode(child) != null ||
        (childPreset && ConfiguredPIIPolicy({ configurationId: childConfigurationID }))) {
        return { ...privacyScope, piiPolicy: runtime, PIIConversationID };
    }
    const options = typeof runtime === 'object' ? runtime : {};
    return { ...privacyScope, piiPolicy: { ...options, RedactionModeID: parentMode }, PIIConversationID };
}
