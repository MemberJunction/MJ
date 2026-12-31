import { UUIDsEqual } from '@memberjunction/global';

/** Well-known seeded Loop Agent Type ID in `MJ: AI Agent Types`. */
export const LOOP_AGENT_TYPE_ID = 'F7926101-5099-4FA5-836A-479D9707C818';

/** Well-known seeded Flow Agent Type ID in `MJ: AI Agent Types`. */
export const FLOW_AGENT_TYPE_ID = '4F6A189B-C068-4736-9F23-3FF540B40FDD';

/** Which of the two authorable agent types a spec names, from its type's name when given, else its ID. */
export function ResolveAgentKind(
    typeId: string | undefined,
    explicitName?: string,
): 'Loop' | 'Flow' | 'Other' {
    const label = (explicitName ?? '').toLowerCase();
    if (label.includes('loop')) return 'Loop';
    if (label.includes('flow')) return 'Flow';
    if (!typeId) return 'Other';
    if (UUIDsEqual(typeId, LOOP_AGENT_TYPE_ID)) return 'Loop';
    if (UUIDsEqual(typeId, FLOW_AGENT_TYPE_ID)) return 'Flow';
    return 'Other';
}
