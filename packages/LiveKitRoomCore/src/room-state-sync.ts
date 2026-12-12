/**
 * @fileoverview Wire protocol helpers for canonical `mj.roomState` synchronization packets
 * (Host Spotlight pinning across participants).
 *
 * @module @memberjunction/livekit-room-core
 */

/** Canonical `mj.roomState` payload synchronized over LiveKit reliable data packets. */
export interface LiveKitRoomStateMessage {
  /** Protocol version (1). */
  Version: 1;
  /** Participant identity pinned by the host to Spotlight, or `null` to clear Host Spotlight. */
  SpotlightIdentity: string | null;
  /** Identity of the host/sender who published the update, when available. */
  UpdatedByIdentity?: string;
  /** Epoch-ms timestamp when the state change was emitted. */
  UpdatedAt: number;
}

/** Serializes a {@link LiveKitRoomStateMessage} for reliable publish on `mj.roomState`. */
export function SerializeRoomStateMessage(message: LiveKitRoomStateMessage): string {
  return JSON.stringify({
    Version: 1,
    SpotlightIdentity: message.SpotlightIdentity,
    ...(message.UpdatedByIdentity ? { UpdatedByIdentity: message.UpdatedByIdentity } : {}),
    UpdatedAt: message.UpdatedAt,
  });
}

type RoomStateJsonField = string | number | boolean | null | undefined;

interface RawRoomStatePayload {
  Version?: RoomStateJsonField;
  SpotlightIdentity?: RoomStateJsonField;
  spotlightIdentity?: RoomStateJsonField;
  UpdatedByIdentity?: RoomStateJsonField;
  updatedByIdentity?: RoomStateJsonField;
  UpdatedAt?: RoomStateJsonField;
  updatedAt?: RoomStateJsonField;
}

/**
 * Parses an inbound `mj.roomState` payload tolerantly.
 * Returns `null` when malformed or missing a valid `SpotlightIdentity` (`string | null`).
 */
export function ParseRoomStateMessage(raw: string): LiveKitRoomStateMessage | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as RawRoomStatePayload | RoomStateJsonField | RoomStateJsonField[];
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rawSpotlight = parsed.SpotlightIdentity !== undefined ? parsed.SpotlightIdentity : parsed.spotlightIdentity;
    if (rawSpotlight !== null && typeof rawSpotlight !== 'string') {
      return null;
    }
    const spotlightIdentity = typeof rawSpotlight === 'string' && rawSpotlight.trim().length > 0 ? rawSpotlight.trim() : null;
    const rawUpdatedBy = parsed.UpdatedByIdentity ?? parsed.updatedByIdentity;
    const updatedByIdentity = typeof rawUpdatedBy === 'string' && rawUpdatedBy.trim().length > 0 ? rawUpdatedBy.trim() : undefined;
    const rawUpdatedAt = parsed.UpdatedAt ?? parsed.updatedAt;
    const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : Date.now();
    return {
      Version: 1,
      SpotlightIdentity: spotlightIdentity,
      ...(updatedByIdentity ? { UpdatedByIdentity: updatedByIdentity } : {}),
      UpdatedAt: updatedAt,
    };
  } catch {
    return null;
  }
}
