/**
 * Canonical LiveKit data/stream topics and participant attributes shared across
 * MemberJunction client, bridge, and server packages.
 *
 * All outbound writers emit canonical `mj.*` and `lk.*` identifiers. Readers accept
 * legacy hyphenated `lk-*` topic aliases (`lk-chat`, `lk-whiteboard`, `lk-agent-state`)
 * for one release window so rolling upgrades remain wire-compatible.
 */

/** Canonical topic identifiers for room data channels, text streams, and byte streams. */
export const LIVEKIT_CANONICAL_TOPICS = {
  /** Room chat messages exchanged over data packets or text streams. */
  Chat: 'mj.chat',
  /** Synchronized whiteboard snapshot payloads. */
  Whiteboard: 'mj.whiteboard',
  /** Participant hand-raise state toggles routed to meeting controls. */
  HandRaised: 'mj.handRaised',
  /** Legacy data-channel carrier topic mapped to canonical agent state semantics. */
  AgentState: 'lk.agent.state',
} as const;

/** Canonical topic for targeted host/co-host moderation notices (`mj.moderation`). */
export const LIVEKIT_MODERATION_TOPIC = 'mj.moderation' as const;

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

/** Canonical topic for host-synchronized room layout state (Host Spotlight pinning, share policy, and annotation lock). */
export const LIVEKIT_ROOM_STATE_TOPIC = 'mj.roomState' as const;

/** Canonical topic for live normalized 0..1 screen-share vector annotations (`mj.annotate`). */
export const LIVEKIT_ANNOTATE_TOPIC = 'mj.annotate' as const;

/** Canonical topic for transient emoji reaction bursts (`mj.reaction`). */
export const LIVEKIT_REACTION_TOPIC = 'mj.reaction' as const;

/** Canonical topic for late-joiner whiteboard sync requests (`mj.whiteboard.syncReq`). */
export const LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC = 'mj.whiteboard.syncReq' as const;

/** Canonical topic for ephemeral high-resolution AI vision attachment byte streams (`mj.vision.attachment`). */
export const LIVEKIT_VISION_ATTACHMENT_TOPIC = 'mj.vision.attachment' as const;

/** Canonical LiveKit topic for real-time speech-to-text caption streams (`lk.transcription`). */
export const LIVEKIT_TRANSCRIPTION_TOPIC = 'lk.transcription' as const;

/** Legacy hyphenated topics accepted on read for one release during migration. */
export const LIVEKIT_LEGACY_TOPICS = {
  /** Legacy chat data-channel topic (superseded by `mj.chat`). */
  Chat: 'lk-chat',
  /** Legacy whiteboard data-channel topic (superseded by `mj.whiteboard`). */
  Whiteboard: 'lk-whiteboard',
  /** Legacy agent-state data-channel topic (superseded by `lk.agent.state`). */
  AgentState: 'lk-agent-state',
} as const;

/** Union of canonical LiveKit room topic literals. */
export type LiveKitCanonicalTopic = (typeof LIVEKIT_CANONICAL_TOPICS)[keyof typeof LIVEKIT_CANONICAL_TOPICS];

/** Union of legacy hyphenated LiveKit room topic literals. */
export type LiveKitLegacyTopic = (typeof LIVEKIT_LEGACY_TOPICS)[keyof typeof LIVEKIT_LEGACY_TOPICS];

/** Any topic literal recognized by canonical or legacy readers. */
export type LiveKitKnownTopic = LiveKitCanonicalTopic | LiveKitLegacyTopic;

/** Lookup table mapping legacy `lk-*` topic names onto their canonical `mj.*` / `lk.*` equivalents. */
export const LIVEKIT_LEGACY_TOPIC_TO_CANONICAL: Readonly<Record<LiveKitLegacyTopic, LiveKitCanonicalTopic>> = {
  [LIVEKIT_LEGACY_TOPICS.Chat]: LIVEKIT_CANONICAL_TOPICS.Chat,
  [LIVEKIT_LEGACY_TOPICS.Whiteboard]: LIVEKIT_CANONICAL_TOPICS.Whiteboard,
  [LIVEKIT_LEGACY_TOPICS.AgentState]: LIVEKIT_CANONICAL_TOPICS.AgentState,
};

/** Accepted inbound topic variants (canonical first, legacy fallback second) per channel. */
export const LIVEKIT_TOPIC_COMPAT_ALIASES: Readonly<Record<LiveKitCanonicalTopic, readonly string[]>> = {
  [LIVEKIT_CANONICAL_TOPICS.Chat]: [LIVEKIT_CANONICAL_TOPICS.Chat, LIVEKIT_LEGACY_TOPICS.Chat],
  [LIVEKIT_CANONICAL_TOPICS.Whiteboard]: [LIVEKIT_CANONICAL_TOPICS.Whiteboard, LIVEKIT_LEGACY_TOPICS.Whiteboard],
  [LIVEKIT_CANONICAL_TOPICS.HandRaised]: [LIVEKIT_CANONICAL_TOPICS.HandRaised],
  [LIVEKIT_CANONICAL_TOPICS.AgentState]: [LIVEKIT_CANONICAL_TOPICS.AgentState, LIVEKIT_LEGACY_TOPICS.AgentState],
};

/** Canonical participant attribute keys used across LiveKit SDK v2.19+ / rtc-node and MJ. */
export const LIVEKIT_CANONICAL_ATTRIBUTES = {
  /** Agent lifecycle state (`idle` | `initializing` | `listening` | `thinking` | `speaking`). */
  AgentState: 'lk.agent.state',
  /** LiveKit agent declared input modalities. */
  AgentInputs: 'lk.agent.inputs',
  /** LiveKit agent declared output modalities. */
  AgentOutputs: 'lk.agent.outputs',
  /** Participant identity an avatar worker publishes on behalf of. */
  PublishOnBehalf: 'lk.publish_on_behalf',
  /** Speech transcription segment identifier. */
  SegmentId: 'lk.segment_id',
  /** Track SID referenced by a transcription stream. */
  TranscribedTrackId: 'lk.transcribed_track_id',
  /** Boolean flag string indicating final transcription segment. */
  TranscriptionFinal: 'lk.transcription_final',
  /** Server-managed participant consent allowing agents to see camera/screen frames. */
  AgentCanSee: 'mj.agentCanSee',
  /** Agent participant attribute advertising active visual observation. */
  AgentWatches: 'mj.agentWatches',
  /** Agent participant attribute indicating avatar readiness or audio-only fallback reason. */
  AgentAvatar: 'mj.agentAvatar',
} as const;

/** Union of canonical LiveKit and MJ participant attribute keys. */
export type LiveKitCanonicalAttribute = (typeof LIVEKIT_CANONICAL_ATTRIBUTES)[keyof typeof LIVEKIT_CANONICAL_ATTRIBUTES];

/** Canonical `lk.agent.state` attribute values defined by LiveKit Agents protocol. */
export const LIVEKIT_AGENT_STATES = ['idle', 'initializing', 'listening', 'thinking', 'speaking'] as const;

/** Strongly typed lifecycle state carried by the `lk.agent.state` participant attribute. */
export type LiveKitAgentState = (typeof LIVEKIT_AGENT_STATES)[number];

/**
 * Normalizes legacy hyphenated `lk-*` topic names onto canonical `mj.*` / `lk.*` topics.
 * Unknown or already-canonical topics are returned unchanged.
 */
export function NormalizeLiveKitTopic(topic: string | undefined): string | undefined {
  if (topic === undefined) {
    return undefined;
  }
  const normalized = topic.trim();
  if (normalized === '') {
    return '';
  }
  if (Object.prototype.hasOwnProperty.call(LIVEKIT_LEGACY_TOPIC_TO_CANONICAL, normalized)) {
    return LIVEKIT_LEGACY_TOPIC_TO_CANONICAL[normalized as LiveKitLegacyTopic];
  }
  return normalized;
}

/** Returns true when `topic` is one of the deprecated legacy `lk-*` aliases. */
export function IsLegacyLiveKitTopic(topic: string | undefined): topic is LiveKitLegacyTopic {
  if (!topic) {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(LIVEKIT_LEGACY_TOPIC_TO_CANONICAL, topic.trim());
}

/** Returns true when `topic` matches one of the canonical `mj.*` / `lk.*` topics verbatim. */
export function IsCanonicalLiveKitTopic(topic: string | undefined): topic is LiveKitCanonicalTopic {
  if (!topic) {
    return false;
  }
  const trimmed = topic.trim();
  return (Object.values(LIVEKIT_CANONICAL_TOPICS) as readonly string[]).includes(trimmed);
}

/** Returns true for either canonical `mj.chat` or legacy `lk-chat`. */
export function IsChatTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_CANONICAL_TOPICS.Chat;
}

/** Returns true for either canonical `mj.whiteboard` or legacy `lk-whiteboard`. */
export function IsWhiteboardTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_CANONICAL_TOPICS.Whiteboard;
}

/** Returns true for canonical `mj.handRaised`. */
export function IsHandRaisedTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_CANONICAL_TOPICS.HandRaised;
}

/** Returns true for canonical `mj.roomState`. */
export function IsRoomStateTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_ROOM_STATE_TOPIC;
}

/** Returns true for canonical `mj.annotate`. */
export function IsAnnotateTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_ANNOTATE_TOPIC;
}

/** Returns true for canonical `mj.reaction`. */
export function IsReactionTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_REACTION_TOPIC;
}

/** Returns true for canonical `mj.whiteboard.syncReq`. */
export function IsWhiteboardSyncReqTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC;
}

/** Returns true for canonical `mj.vision.attachment`. */
export function IsVisionAttachmentTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_VISION_ATTACHMENT_TOPIC;
}

/** Returns true for canonical `mj.transcription` (`lk.transcription`). */
export function IsTranscriptionTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_TRANSCRIPTION_TOPIC;
}

/** Returns true for canonical `mj.callControl`. */
export function IsCallControlTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_CALL_CONTROL_TOPIC;
}

/** Type guard verifying whether a string value is a valid {@link LiveKitCallControlAction}. */
export function IsValidCallControlAction(value: unknown): value is LiveKitCallControlAction {
  return typeof value === 'string' && (LIVEKIT_CALL_CONTROL_ACTIONS as readonly string[]).includes(value);
}

/** Serializes a {@link LiveKitCallControlMessage} for transmission on {@link LIVEKIT_CALL_CONTROL_TOPIC}. */
export function SerializeCallControlMessage(message: LiveKitCallControlMessage): string {
  return JSON.stringify(message);
}

/**
 * Parses and validates a JSON payload received on {@link LIVEKIT_CALL_CONTROL_TOPIC}.
 * Returns `null` when malformed or carrying an unrecognized action.
 */
export function ParseCallControlMessage(text: string): LiveKitCallControlMessage | null {
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const candidate = raw as { Action?: unknown; action?: unknown; Reason?: unknown; reason?: unknown; TimestampMs?: unknown };
    const action = candidate.Action ?? candidate.action;
    if (!IsValidCallControlAction(action)) {
      return null;
    }
    const rawReason = candidate.Reason ?? candidate.reason;
    const reason = typeof rawReason === 'string' && rawReason.trim().length > 0 ? rawReason.trim() : undefined;
    const timestampMs = typeof candidate.TimestampMs === 'number' && Number.isFinite(candidate.TimestampMs)
      ? candidate.TimestampMs
      : Date.now();
    return {
      Action: action,
      ...(reason ? { Reason: reason } : {}),
      TimestampMs: timestampMs,
    };
  } catch {
    return null;
  }
}

/** Returns true for either canonical `lk.agent.state` or legacy `lk-agent-state`. */
export function IsAgentStateTopic(topic: string | undefined): boolean {
  return NormalizeLiveKitTopic(topic) === LIVEKIT_CANONICAL_TOPICS.AgentState;
}

/** Type guard verifying whether a string value is a valid {@link LiveKitAgentState}. */
export function IsValidAgentState(value: string | undefined): value is LiveKitAgentState {
  if (!value) {
    return false;
  }
  return (LIVEKIT_AGENT_STATES as readonly string[]).includes(value.trim());
}

/**
 * Extracts and validates the `lk.agent.state` attribute from a participant attribute map.
 * Returns `null` when missing or unrecognized.
 */
export function ReadAgentStateAttribute(attributes: Readonly<Record<string, string>> | undefined): LiveKitAgentState | null {
  if (!attributes) {
    return null;
  }
  const raw = attributes[LIVEKIT_CANONICAL_ATTRIBUTES.AgentState];
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return IsValidAgentState(trimmed) ? trimmed : null;
}
