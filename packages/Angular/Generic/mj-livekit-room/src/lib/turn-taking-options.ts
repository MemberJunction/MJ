/**
 * Thin Angular-layer facade over `@memberjunction/mj-livekit-core` turn-taking option helpers.
 */
import type { LiveKitRoomTurnState } from '@memberjunction/graphql-dataprovider';
import {
  BuildRosterTurnBadge as CoreBuildRosterTurnBadge,
  ParseTurnAddressing as CoreParseTurnAddressing,
  ParseTurnMode as CoreParseTurnMode,
  ShouldPollTurnState as CoreShouldPollTurnState,
  TURN_ADDRESSING_OPTIONS as CORE_TURN_ADDRESSING_OPTIONS,
  TURN_MODE_OPTIONS as CORE_TURN_MODE_OPTIONS,
  type RosterTurnBadge as CoreRosterTurnBadge,
  type TurnAddressingChoice as CoreTurnAddressingChoice,
  type TurnModeChoice as CoreTurnModeChoice,
  type TurnTakingOption as CoreTurnTakingOption,
} from '@memberjunction/mj-livekit-core';

export type TurnModeChoice = CoreTurnModeChoice;
export type TurnAddressingChoice = CoreTurnAddressingChoice;
export type TurnTakingOption<T extends string> = CoreTurnTakingOption<T>;
export type RosterTurnBadge = CoreRosterTurnBadge;

export const TURN_MODE_OPTIONS: ReadonlyArray<TurnTakingOption<TurnModeChoice>> = CORE_TURN_MODE_OPTIONS;
export const TURN_ADDRESSING_OPTIONS: ReadonlyArray<TurnTakingOption<TurnAddressingChoice>> = CORE_TURN_ADDRESSING_OPTIONS;

export function ParseTurnMode(value: string | null | undefined): TurnModeChoice | null {
  return CoreParseTurnMode(value);
}

export function ParseTurnAddressing(value: string | null | undefined): TurnAddressingChoice | null {
  return CoreParseTurnAddressing(value);
}

export function BuildRosterTurnBadge(state: LiveKitRoomTurnState | null, sessionBridgeId: string): RosterTurnBadge | null {
  return CoreBuildRosterTurnBadge(state, sessionBridgeId);
}

export function ShouldPollTurnState(enabled: boolean, roomName: string | null, agentCount: number, panelOpen: boolean): boolean {
  return CoreShouldPollTurnState(enabled, roomName, agentCount, panelOpen);
}
