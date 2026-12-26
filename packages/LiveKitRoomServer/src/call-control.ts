/**
 * @fileoverview Server-side L0 call-control protocol constants and serializers (`mj.callControl`).
 *
 * Kept independent of `@memberjunction/livekit-room-core` (an L1 browser/client package that depends
 * on `livekit-client` and `@memberjunction/ai-realtime-client`) so server packages (`LiveKitRoomServer`,
 * `MJServer`, `ServerBootstrap`) never pull browser WebRTC/realtime-client modules into the server graph.
 *
 * @module @memberjunction/livekit-room-server
 */

/** Canonical topic for server/agent-initiated L0 call-control commands (`mj.callControl`). */
export const LIVEKIT_CALL_CONTROL_TOPIC = 'mj.callControl' as const;

/** L0 session-lifecycle actions an agent may issue over {@link LIVEKIT_CALL_CONTROL_TOPIC}. */
export const LIVEKIT_CALL_CONTROL_ACTIONS = ['EndVoiceCall', 'StopScreenShare', 'StopCamera'] as const;

/** Union of valid {@link LIVEKIT_CALL_CONTROL_ACTIONS} values. */
export type LiveKitCallControlAction = (typeof LIVEKIT_CALL_CONTROL_ACTIONS)[number];

/** Payload sent over {@link LIVEKIT_CALL_CONTROL_TOPIC} by a server/agent host tool. */
export interface LiveKitCallControlMessage {
  /** Action requested by the agent or server. */
  Action: LiveKitCallControlAction;
  /** Optional human-readable reason. */
  Reason?: string;
  /** Sender timestamp in epoch milliseconds. */
  TimestampMs: number;
}

/** Type guard verifying whether a string value is a valid {@link LiveKitCallControlAction}. */
export function IsValidCallControlAction(value: unknown): value is LiveKitCallControlAction {
  return typeof value === 'string' && (LIVEKIT_CALL_CONTROL_ACTIONS as readonly string[]).includes(value);
}

/** Serializes a {@link LiveKitCallControlMessage} for transmission on {@link LIVEKIT_CALL_CONTROL_TOPIC}. */
export function SerializeCallControlMessage(message: LiveKitCallControlMessage): string {
  return JSON.stringify(message);
}
