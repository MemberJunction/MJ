/**
 * @fileoverview Room-awareness text for **model-native multi-agent turn-taking** — the default when
 * `MJ_REALTIME_MODERATOR_MODE` is not `'on'`. In that mode no moderator gates speech and no `i_am_addressed` /
 * `yield_turn` tools are bound: every agent hears the whole room and the model's own conversational judgment
 * (plus barge-in) does the turn-taking. What the model needs for that judgment is *who is in the room* and a few
 * natural norms, which these pure builders produce:
 *
 * - {@link BuildInitialRoomAwarenessFraming} — appended to the system prompt when an agent joins (the LiveKit
 *   coordinator's host framing), naming the agent, its specialty, and the agents already present.
 * - {@link BuildRoomRosterContextNote} — the live context note the bridge engine sends each session whenever the
 *   room's roster (humans or agents) changes.
 *
 * Both are deliberately free of any tool names: in model-native mode the model takes turns by conversation, not by
 * calling tools.
 *
 * @module @memberjunction/ai-bridge-server
 */

/** One AI agent in a room, as the roster text describes it. */
export interface RoomRosterAgent {
    /** The agent's display name. */
    Name: string;
    /** A short role / specialty (the voiced agent's description), when known. */
    Role?: string;
}

/** One human participant in a room. */
export interface RoomRosterHuman {
    /** The platform participant identity (dedupe key). */
    Identity: string;
    /** The display name, when the platform reports one. */
    DisplayName: string;
}

/** Inputs for {@link BuildRoomRosterContextNote}. */
export interface RoomRosterContextInput {
    /** The session receiving the note. */
    Self: RoomRosterAgent;
    /** The OTHER AI agents currently in the room (excluding {@link RoomRosterContextInput.Self}). */
    OtherAgents: RoomRosterAgent[];
    /** The humans currently in the room (deduplicated by the builder on `Identity`). */
    Humans: RoomRosterHuman[];
}

/**
 * The conversational norms for a shared room, phrased for the model. Kept free of tool names on purpose.
 */
export const MULTI_PARTY_CONVERSATION_GUIDANCE =
    'Listen naturally to the whole room. Respond when someone addresses you by name, when a question falls within your ' +
    'specialty, or when your perspective adds real value to the conversation. Keep your turns crisp and conversational. ' +
    'If a person starts speaking, stop and yield to them right away. Never talk over another speaker, and stay quiet ' +
    'when another agent is directly handling the question.';

/** Describes an agent as `Name` or `Name (role)`. */
function describeAgent(agent: RoomRosterAgent): string {
    const role = agent.Role?.trim();
    return role ? `${agent.Name} (${role})` : agent.Name;
}

/** The identity sentence: the agent's own name and, when known, its specialty. */
function describeSelf(self: RoomRosterAgent): string {
    const role = self.Role?.trim();
    return role ? `You are ${self.Name}. Your role / specialty: ${role}.` : `You are ${self.Name}.`;
}

/** Deduplicates humans by identity (case-insensitive), keeping the first display name seen. */
export function DedupeRoomHumans(humans: RoomRosterHuman[]): RoomRosterHuman[] {
    const seen = new Set<string>();
    const out: RoomRosterHuman[] = [];
    for (const human of humans) {
        const key = human.Identity.trim().toLowerCase();
        if (key.length === 0 || seen.has(key)) {
            continue;
        }
        seen.add(key);
        out.push(human);
    }
    return out;
}

/**
 * Builds the system-prompt framing an agent gets when it joins a room in model-native mode: who it is, which agents
 * are already there, and how a shared room works. A solo agent is told to treat a one-on-one conversation normally, so
 * the framing never makes a single agent hesitant.
 *
 * @param self The joining agent.
 * @param existingAgents The agents already in the room.
 * @returns The framing text.
 */
export function BuildInitialRoomAwarenessFraming(self: RoomRosterAgent, existingAgents: RoomRosterAgent[]): string {
    const lines: string[] = ['## Room awareness', describeSelf(self)];
    if (existingAgents.length > 0) {
        lines.push(`Other AI agents already in this room: ${existingAgents.map(describeAgent).join('; ')}.`);
    }
    lines.push(
        'You are in a live room that people and other AI agents may join or leave; you will be told when that happens. ' +
            'When it is just you and one person, talk with them as a normal one-on-one conversation.',
    );
    lines.push(`When several people or agents share the room: ${MULTI_PARTY_CONVERSATION_GUIDANCE}`);
    return lines.join('\n');
}

/**
 * Builds the live roster note for one session: its identity, who else is present, and — when the room is shared —
 * the conversational norms. Returns `null` when nobody else is known to be in the room (a solo agent needs no note).
 *
 * @param input The receiving session plus the room's other agents and humans.
 * @returns The note text, or `null` when there is no one else to describe.
 */
export function BuildRoomRosterContextNote(input: RoomRosterContextInput): string | null {
    const humans = DedupeRoomHumans(input.Humans);
    if (humans.length === 0 && input.OtherAgents.length === 0) {
        return null;
    }
    const lines: string[] = ['[room] Who is in the room right now.', describeSelf(input.Self)];
    lines.push(
        humans.length > 0
            ? `People: ${humans.map((h) => h.DisplayName.trim() || h.Identity).join(', ')}.`
            : 'People: none detected yet.',
    );
    lines.push(
        input.OtherAgents.length > 0
            ? `Other AI agents: ${input.OtherAgents.map(describeAgent).join('; ')}.`
            : 'Other AI agents: none — you are the only AI agent here.',
    );
    if (input.OtherAgents.length > 0 || humans.length > 1) {
        lines.push(MULTI_PARTY_CONVERSATION_GUIDANCE);
    }
    return lines.join('\n');
}
