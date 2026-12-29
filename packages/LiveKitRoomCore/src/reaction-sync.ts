/**
 * Pure emoji reaction (`mj.reaction`) serialization, validation, and expiry helpers.
 */

/** Wire payload exchanged over `mj.reaction` for floating emoji bursts and optional chat message badges. */
export interface LiveKitReactionMessage {
  /** Discriminator fixed to `'mj.reaction'`. */
  Kind: 'mj.reaction';
  /** Emoji glyph (e.g. `'👍'`, `'❤️'`, `'🎉'`, `'👏'`, `'😂'`). */
  Emoji: string;
  /** Unique client event identifier for animation keying and deduplication. */
  EventId: string;
  /** Sender participant identity populated from the wire envelope or payload. */
  SenderIdentity?: string;
  /** Sender display name shown beneath the floating emoji pill. */
  SenderDisplayName?: string;
  /** Optional persisted `MeetingChatMessage.ID` when targeting a specific chat bubble. */
  TargetMessageId?: string;
  /** Epoch-ms timestamp when the reaction was emitted. */
  SentAt: number;
}

/** Maximum accepted grapheme/string length for an emoji reaction payload. */
const MAX_EMOJI_LENGTH = 32;

/** Parses a JSON `mj.reaction` payload; returns `null` when malformed or empty. */
export function ParseReactionMessage(
  text: string,
  fallbackSenderIdentity?: string,
  fallbackSenderDisplayName?: string,
): LiveKitReactionMessage | null {
  if (!text) {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Partial<LiveKitReactionMessage>;
    if (!parsed || typeof parsed !== 'object' || parsed.Kind !== 'mj.reaction') {
      return null;
    }
    const emoji = typeof parsed.Emoji === 'string' ? parsed.Emoji.trim() : '';
    if (!emoji || emoji.length > MAX_EMOJI_LENGTH) {
      return null;
    }
    const sentAt = typeof parsed.SentAt === 'number' && Number.isFinite(parsed.SentAt) ? parsed.SentAt : Date.now();
    const senderIdentity =
      typeof parsed.SenderIdentity === 'string' && parsed.SenderIdentity.trim().length > 0
        ? parsed.SenderIdentity.trim()
        : fallbackSenderIdentity;
    const senderDisplayName =
      typeof parsed.SenderDisplayName === 'string' && parsed.SenderDisplayName.trim().length > 0
        ? parsed.SenderDisplayName.trim()
        : fallbackSenderDisplayName;
    const eventId =
      typeof parsed.EventId === 'string' && parsed.EventId.trim().length > 0
        ? parsed.EventId.trim()
        : `${senderIdentity ?? 'anon'}-${emoji}-${sentAt}`;

    return {
      Kind: 'mj.reaction',
      Emoji: emoji,
      EventId: eventId,
      ...(senderIdentity ? { SenderIdentity: senderIdentity } : {}),
      ...(senderDisplayName ? { SenderDisplayName: senderDisplayName } : {}),
      ...(typeof parsed.TargetMessageId === 'string' && parsed.TargetMessageId.trim().length > 0
        ? { TargetMessageId: parsed.TargetMessageId.trim() }
        : {}),
      SentAt: sentAt,
    };
  } catch {
    return null;
  }
}

/** Serializes a reaction event into JSON for publishing on `mj.reaction`. */
export function SerializeReactionMessage(msg: Omit<LiveKitReactionMessage, 'Kind'>): string {
  const payload: LiveKitReactionMessage = {
    Kind: 'mj.reaction',
    Emoji: msg.Emoji.trim(),
    EventId: msg.EventId,
    SentAt: msg.SentAt,
    ...(msg.SenderIdentity ? { SenderIdentity: msg.SenderIdentity } : {}),
    ...(msg.SenderDisplayName ? { SenderDisplayName: msg.SenderDisplayName } : {}),
    ...(msg.TargetMessageId ? { TargetMessageId: msg.TargetMessageId } : {}),
  };
  return JSON.stringify(payload);
}

/** Returns only reactions younger than `ttlMs` relative to `nowMs`. */
export function PruneExpiredReactions<T extends { SentAt: number }>(
  items: readonly T[],
  nowMs: number,
  ttlMs: number,
): T[] {
  return items.filter((item) => nowMs - item.SentAt <= ttlMs);
}
