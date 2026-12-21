/**
 * Thin Angular-layer facade over `@memberjunction/mj-livekit-core`'s {@link TurnStatePoller}.
 */
import {
  TURN_POLL_DEFAULT_INTERVAL_MS as CORE_TURN_POLL_DEFAULT_INTERVAL_MS,
  TURN_POLL_MIN_INTERVAL_MS as CORE_TURN_POLL_MIN_INTERVAL_MS,
  TurnStatePoller as CoreTurnStatePoller,
  type TurnStateFetcher as CoreTurnStateFetcher,
} from '@memberjunction/mj-livekit-core';

export const TURN_POLL_DEFAULT_INTERVAL_MS = CORE_TURN_POLL_DEFAULT_INTERVAL_MS;
export const TURN_POLL_MIN_INTERVAL_MS = CORE_TURN_POLL_MIN_INTERVAL_MS;
export type TurnStateFetcher = CoreTurnStateFetcher;

export class TurnStatePoller extends CoreTurnStatePoller {}
