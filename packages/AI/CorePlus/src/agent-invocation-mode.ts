import type { MJAIAgentEntity } from '@memberjunction/core-entities';

/** `MJ: AI Agent Types.Name` of the Flow type. */
const FLOW_AGENT_TYPE_NAME = 'flow';

/**
 * The `InvocationMode` a new agent of this type gets when its author does not choose one.
 *
 * A Flow agent is a graph of steps that is run with data, not something a person converses with, so it
 * defaults to `Sub-Agent`. That keeps it out of the places that offer an agent to talk to (the chat
 * picker, @mentions, and the catalogs Sage and Find Candidate Agents search). It does not limit how the
 * agent runs: the Workflows page, schedules, record triggers and parent agents all still run it. To let
 * people reach a Flow from chat, put a Loop agent in front of it; to offer the Flow itself, set `Any`.
 *
 * Every other type defaults to `Any`.
 *
 * @param agentTypeName `MJ: AI Agent Types.Name`, compared without regard to case.
 */
export function DefaultInvocationModeForAgentType(
    agentTypeName: string | null | undefined
): MJAIAgentEntity['InvocationMode'] {
    return agentTypeName?.trim().toLowerCase() === FLOW_AGENT_TYPE_NAME ? 'Sub-Agent' : 'Any';
}
