import { AgentStepTypeRegistry } from '../helpers/steps/AgentStepTypeRegistry';
import type { LoopAgentResponse } from './loop-agent-response-type';

/**
 * Returns true when `stepType` resolves to an enabled custom step applicable to Loop agents.
 */
export function IsRegisteredCustomLoopStep(stepType: string | undefined): boolean {
    if (!stepType) {
        return false;
    }
    const customPolicy = AgentStepTypeRegistry.Instance.ResolveEffectivePolicy(stepType);
    return Boolean(
        customPolicy &&
        !customPolicy.IsBuiltIn &&
        customPolicy.DefaultEnabledInPrompt &&
        (customPolicy.AppliesTo === 'Loop' || customPolicy.AppliesTo === 'Both' || customPolicy.AppliesTo === 'All')
    );
}

/**
 * Returns true when `nextStep` carries concrete pending work that must execute rather than
 * being silently dropped if the model also set `taskComplete: true`.
 *
 * `Chat` and `Pipeline` are dispatched ahead of the `taskComplete` gate, while `ClientTools`
 * and `Handoff` keep their dedicated pre-emption rules. Empty/no-op steps (e.g. `actions: []`,
 * `skills: []`, bare `Retry` with no `messageIndex`) return false so `taskComplete: true`
 * still finishes cleanly without looping.
 */
export function HasExecutableLoopNextStep(nextStep: LoopAgentResponse['nextStep']): boolean {
    if (!nextStep) {
        return false;
    }
    switch (nextStep.type) {
        case 'Actions':
            return Array.isArray(nextStep.actions) && nextStep.actions.length > 0;
        case 'Sub-Agent':
            return Boolean(nextStep.subAgent) || (Array.isArray(nextStep.subAgents) && nextStep.subAgents.length > 0);
        case 'Skill':
            return Array.isArray(nextStep.skills) && nextStep.skills.length > 0;
        case 'ForEach':
            return Boolean(nextStep.forEach);
        case 'While':
            return Boolean(nextStep.while);
        case 'Tasks':
            return Boolean(nextStep.tasks && Array.isArray(nextStep.tasks.tasks) && nextStep.tasks.tasks.length > 0);
        case 'Plan':
            return typeof nextStep.plan === 'string' && nextStep.plan.trim().length > 0;
        case 'Retry':
            return typeof nextStep.messageIndex === 'number';
        case 'Chat':
        case 'ClientTools':
        case 'Pipeline':
        case 'Handoff':
            return false;
        default:
            return IsRegisteredCustomLoopStep(nextStep.type);
    }
}
