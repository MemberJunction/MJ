/**
 * @fileoverview Pure-TS turn-taking option constants, parsers, and roster badge builders.
 * Zero Angular, zero DOM.
 */

import type { LiveKitRoomTurnState } from '@memberjunction/graphql-dataprovider';

/** The turn-taking mode an agent runs in. */
export type TurnModeChoice = 'Passive' | 'Active' | 'Hybrid';

/** How an agent decides it has been addressed. */
export type TurnAddressingChoice = 'Auto' | 'ModelSide' | 'Regex';

/** One entry in a turn-taking picker. */
export interface TurnTakingOption<T extends string> {
  Value: T;
  Label: string;
  Hint: string;
}

/** The turn-taking modes a user can seat an agent with. */
export const TURN_MODE_OPTIONS: ReadonlyArray<TurnTakingOption<TurnModeChoice>> = [
  { Value: 'Passive', Label: 'Passive', Hint: 'Speaks only when addressed, or when handed the floor.' },
  { Value: 'Active', Label: 'Active', Hint: 'Joins in whenever the floor is free.' },
  { Value: 'Hybrid', Label: 'Hybrid', Hint: 'Speaks when addressed, and chips in when the conversation invites it.' },
];

/** The addressing modes a user can seat an agent with. */
export const TURN_ADDRESSING_OPTIONS: ReadonlyArray<TurnTakingOption<TurnAddressingChoice>> = [
  { Value: 'Auto', Label: 'Auto', Hint: 'The model judges whether it was addressed when it can; name matching otherwise.' },
  { Value: 'ModelSide', Label: 'Model-side', Hint: 'The model judges whether it was addressed (it reports back through a host tool).' },
  { Value: 'Regex', Label: 'Name match', Hint: 'The agent answers only when its name is said.' },
];

/** Parses a raw string as a {@link TurnModeChoice}, or `null` if unknown/empty. */
export function ParseTurnMode(value: string | null | undefined): TurnModeChoice | null {
  return TURN_MODE_OPTIONS.find(o => o.Value === value)?.Value ?? null;
}

/** Parses a raw string as a {@link TurnAddressingChoice}, or `null` if unknown/empty. */
export function ParseTurnAddressing(value: string | null | undefined): TurnAddressingChoice | null {
  return TURN_ADDRESSING_OPTIONS.find(o => o.Value === value)?.Value ?? null;
}

/** How a roster row shows an agent's place in the turn-taking. */
export interface RosterTurnBadge {
  HasFloor: boolean;
  HasReservation: boolean;
  Label: string;
}

/** Builds the turn-taking badge for one agent in the roster from the room's live state. */
export function BuildRosterTurnBadge(state: LiveKitRoomTurnState | null, sessionBridgeId: string): RosterTurnBadge | null {
  const agent = state?.Agents.find(a => a.SessionBridgeID.toLowerCase() === sessionBridgeId.toLowerCase());
  if (!state || !agent) {
    return null;
  }
  const id = agent.AgentSessionID.toLowerCase();
  const addressing = agent.Addressing === 'ModelSide' ? 'Model-side' : 'Name match';
  return {
    HasFloor: state.FloorHolderAgentSessionId?.toLowerCase() === id,
    HasReservation: state.PendingHandoffToAgentSessionId?.toLowerCase() === id,
    Label: `${agent.TurnMode} · ${addressing}`,
  };
}

/** Whether the room's turn-taking state should be polled. */
export function ShouldPollTurnState(enabled: boolean, roomName: string | null, agentCount: number, panelOpen: boolean): boolean {
  return enabled && !!roomName && (agentCount >= 2 || panelOpen);
}
