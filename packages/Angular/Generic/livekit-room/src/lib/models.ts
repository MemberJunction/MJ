import {
  AUDIO_METER_ATTACK,
  AUDIO_METER_BIN_COUNT,
  AUDIO_METER_DECAY,
  AUDIO_METER_SILENCE_FLOOR,
  type LiveKitDevice,
} from '@memberjunction/livekit-room-core';
import type { MediaAudioMeterSettings } from '@memberjunction/ng-realtime-media';

/** How the room's meters move: seven bars, quick to rise and slow to fall, as LiveKit's meter always did. */
export const LIVEKIT_METER_SETTINGS: Readonly<MediaAudioMeterSettings> = Object.freeze({
  BarCount: AUDIO_METER_BIN_COUNT,
  Attack: AUDIO_METER_ATTACK,
  Decay: AUDIO_METER_DECAY,
  SilenceFloor: AUDIO_METER_SILENCE_FLOOR,
});

/** File attachment metadata persisted in `MJ: Files` and rendered on chat messages. */
export interface LiveKitChatAttachment {
  /** Foreign key ID of the `MJ: Files` record in MJStorage. */
  FileID: string;
  /** Display filename shown on the attachment chip. */
  FileName: string;
  /** Optional MIME content type. */
  MimeType?: string;
  /** Optional file size in bytes. */
  SizeBytes?: number;
}

/** Reaction entry toggled on a chat message. */
export interface LiveKitChatReaction {
  /** Emoji glyph. */
  Emoji: string;
  /** Authenticated user ID when known. */
  UserID?: string;
  /** Participant identity. */
  Identity: string;
  /** Participant display name. */
  DisplayName: string;
  /** ISO-8601 UTC timestamp. */
  CreatedAt: string;
}

/** Payload emitted by the upgraded chat composer supporting public, DM, reply, attachment, and ephemeral vision drops. */
export interface LiveKitChatComposeRequest {
  /** Trimmed UTF-8 message body. */
  Text: string;
  /** Message visibility scope (`'Everyone'` or `'DM'`). */
  Scope: 'Everyone' | 'DM';
  /** Target recipient participant identity when `Scope === 'DM'`. */
  RecipientIdentity?: string;
  /** Target recipient display name when `Scope === 'DM'`. */
  RecipientDisplayName?: string;
  /** Optional persisted `MeetingChatMessage.ID` being replied to. */
  ParentMessageID?: string;
  /** Attached `MJ: Files` descriptors for persistent drops. */
  Attachments?: LiveKitChatAttachment[];
  /**
   * Client-generated ID of the optimistic message the room appended locally. The host passes it back to
   * `LiveKitRoomComponent.ReconcileSentChatMessage` once the persisted record (with its server ID) returns,
   * so the sent message is replaced in place instead of rendering twice.
   */
  ClientMessageID?: string;
}

/** Snapshot metadata emitted when clicking "Save to MJ Artifact" on the whiteboard surface. */
export interface LiveKitWhiteboardArtifactSaveRequest {
  /** User-visible whiteboard title. */
  Title: string;
  /** Serialized JSON snapshot of the whiteboard state. */
  SnapshotJson: string;
}

/** One chat message rendered in the chat panel (sourced from archive hydration or LiveKit data/text streams). */
export interface LiveKitChatMessage {
  /** Optional persisted `MeetingChatMessage.ID`. */
  ID?: string;
  /** The sender's display name. */
  Sender: string;
  /** The sender's participant identity, when known. */
  SenderIdentity?: string;
  /** Message scope (`'Everyone'` by default, or `'DM'` for direct messages). */
  Scope?: 'Everyone' | 'DM';
  /** Recipient identity when `Scope === 'DM'`. */
  RecipientIdentity?: string;
  /** Recipient display name when `Scope === 'DM'`. */
  RecipientDisplayName?: string;
  /** Optional parent `MeetingChatMessage.ID` for threaded replies. */
  ParentMessageID?: string;
  /** The message text. */
  Text: string;
  /** Attached `MJ: Files` descriptors. */
  Attachments?: LiveKitChatAttachment[];
  /** Emoji reactions on this message. */
  Reactions?: LiveKitChatReaction[];
  /** Epoch-ms timestamp. */
  Timestamp: number;
  /** Whether the local user sent this message. */
  IsLocal: boolean;
  /**
   * The user's own message did not go out: the send failed, or a `BeforeSendData` handler canceled it. The chat marks it
   * "Not sent", with a Retry that sends it again. Absent on a message that went out and on everyone else's.
   */
  NotSent?: boolean;
}

/** A selection emitted by the device menu. */
export interface LiveKitDeviceSelection {
  /** The device kind being switched. */
  Kind: LiveKitDevice['Kind'];
  /** The selected device id. */
  DeviceId: string;
}

/** The set of devices the device menu renders. */
export interface LiveKitDeviceLists {
  /** Available microphones. */
  Microphones: LiveKitDevice[];
  /** Available cameras. */
  Cameras: LiveKitDevice[];
  /** Available speakers (audio outputs). */
  Speakers: LiveKitDevice[];
}

import { LIVEKIT_CANONICAL_TOPICS } from '@memberjunction/livekit-room-core';

/** The data-channel topic the chat panel publishes under (`mj.chat`). Legacy `lk-chat` is still accepted on read. */
export const LIVEKIT_CHAT_TOPIC = LIVEKIT_CANONICAL_TOPICS.Chat;

/**
 * The canonical agent-state key/topic (`lk.agent.state`). Legacy `lk-agent-state` data messages are still accepted
 * on read for one release while modern bots publish `lk.agent.state` via participant attributes.
 */
export const LIVEKIT_AGENT_STATE_TOPIC = LIVEKIT_CANONICAL_TOPICS.AgentState;

/**
 * The data-channel topic collaborative whiteboard snapshots are published under (`mj.whiteboard`). Legacy
 * `lk-whiteboard` is still accepted on read.
 */
export const LIVEKIT_WHITEBOARD_TOPIC = LIVEKIT_CANONICAL_TOPICS.Whiteboard;

/** The canonical data-channel topic used to publish participant hand-raise state toggles (`mj.handRaised`). */
export const LIVEKIT_HAND_RAISED_TOPIC = LIVEKIT_CANONICAL_TOPICS.HandRaised;

// ── Turn-taking display models ─────────────────────────────────────────────────────
// Structurally identical to the shapes the MJ binding reads from the server (see
// `LiveKitRoomTurnState` in `@memberjunction/graphql-dataprovider`), declared here so this generic package
// stays MJ-agnostic: any host that can produce these objects can drive the turn-taking panel.

/** The kinds of events a room's turn-taking log records. */
export type LiveKitTurnEventKind =
  | 'FloorGranted'
  | 'FloorReleased'
  | 'FloorDenied'
  | 'Yielded'
  | 'Backchannel'
  | 'HumanSpeech'
  | 'HumanPreempted'
  | 'LoopCapReached';

/** One recorded turn-taking event. */
export interface LiveKitTurnEventModel {
  /** Monotonic per-room sequence number. */
  Seq: number;
  /** Epoch-ms the event happened. */
  AtMs: number;
  /** What happened. */
  Type: LiveKitTurnEventKind;
  /** The agent session the event is about, when it concerns one. */
  AgentSessionId?: string;
  /** For `Yielded`: the agent the floor was handed to. */
  ToAgentSessionId?: string;
  /** A short machine-readable reason (e.g. `HeldByOtherAgent`). */
  Reason?: string;
}

/** One agent seated in the room. */
export interface LiveKitTurnAgentModel {
  /** The agent's session id (matches the ids elsewhere in the state). */
  AgentSessionID: string;
  /** The names the agent answers to; the first is its display name. */
  Names: string[];
  /** The configured turn-taking mode. */
  TurnMode: 'Passive' | 'Active' | 'Hybrid';
  /** How it decides it was addressed. */
  Addressing: 'ModelSide' | 'Regex';
  /** Whether its model is full-duplex. */
  FullDuplex: boolean;
}

/** A room's live turn-taking state. */
export interface LiveKitTurnStateModel {
  /** The agent session holding the floor, or `null` when it is free. */
  FloorHolderAgentSessionId: string | null;
  /** Whether a person is speaking right now. */
  HumanSpeaking: boolean;
  /** The agent session the floor is reserved for after a hand-off, or `null`. */
  PendingHandoffToAgentSessionId: string | null;
  /** Consecutive agent turns since a person last spoke. */
  ConsecutiveAgentTurns: number;
  /** The cap on consecutive agent turns. */
  MaxConsecutiveAgentTurns: number;
  /** Whether the loop cap is reached — agents are passive until a person speaks. */
  LoopCapReached: boolean;
  /** How many backchannels the room has recorded. */
  BackchannelCount: number;
  /** The most recent events, oldest first. */
  RecentEvents: LiveKitTurnEventModel[];
  /** The agents seated in the room. */
  Agents: LiveKitTurnAgentModel[];
}
