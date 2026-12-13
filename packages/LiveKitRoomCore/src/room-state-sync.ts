/**
 * @fileoverview Wire protocol helpers for canonical `mj.roomState` synchronization packets
 * (Host Spotlight pinning, screen-share policy `Everyone | HostOnly`, and `AllowAnnotations` lock).
 *
 * @module @memberjunction/livekit-room-core
 */

/** Screen-share permission policy enforced across participants in a room. */
export type LiveKitSharePolicy = 'Everyone' | 'HostOnly' | 'Disabled';

/** Canonical `mj.roomState` payload synchronized over LiveKit reliable data packets. */
export interface LiveKitRoomStateMessage {
  /** Protocol version (1). */
  Version: 1;
  /** Participant identity pinned by the host to Spotlight, or `null` to clear Host Spotlight. */
  SpotlightIdentity: string | null;
  /** Optional screen-share permission policy (`'Everyone'`, `'HostOnly'`, or `'Disabled'`). */
  SharePolicy?: LiveKitSharePolicy;
  /** Optional host lock controlling whether non-host participants can draw screen-share annotations. */
  AllowAnnotations?: boolean;
  /** Identity of the host/sender who published the update, when available. */
  UpdatedByIdentity?: string;
  /** Epoch-ms timestamp when the state change was emitted. */
  UpdatedAt: number;
}

/** Evaluates whether the local participant is allowed to start a screen share under `sharePolicy`. */
export function CanParticipantShareScreen(sharePolicy: LiveKitSharePolicy | undefined, isHost: boolean): boolean {
  if (sharePolicy === 'Disabled') {
    return false;
  }
  if (sharePolicy === 'HostOnly') {
    return isHost;
  }
  return true;
}

/** Serializes a {@link LiveKitRoomStateMessage} for reliable publish on `mj.roomState`. */
export function SerializeRoomStateMessage(message: LiveKitRoomStateMessage): string {
  return JSON.stringify({
    Version: 1,
    SpotlightIdentity: message.SpotlightIdentity,
    ...(message.SharePolicy !== undefined ? { SharePolicy: message.SharePolicy } : {}),
    ...(message.AllowAnnotations !== undefined ? { AllowAnnotations: message.AllowAnnotations } : {}),
    ...(message.UpdatedByIdentity ? { UpdatedByIdentity: message.UpdatedByIdentity } : {}),
    UpdatedAt: message.UpdatedAt,
  });
}

type RoomStateJsonField = string | number | boolean | null | undefined;

interface RawRoomStatePayload {
  Version?: RoomStateJsonField;
  SpotlightIdentity?: RoomStateJsonField;
  spotlightIdentity?: RoomStateJsonField;
  SharePolicy?: RoomStateJsonField;
  sharePolicy?: RoomStateJsonField;
  AllowAnnotations?: RoomStateJsonField;
  allowAnnotations?: RoomStateJsonField;
  UpdatedByIdentity?: RoomStateJsonField;
  updatedByIdentity?: RoomStateJsonField;
  UpdatedAt?: RoomStateJsonField;
  updatedAt?: RoomStateJsonField;
}

function parseSharePolicy(raw: RoomStateJsonField): LiveKitSharePolicy | undefined {
  if (raw === 'Everyone' || raw === 'HostOnly' || raw === 'Disabled') {
    return raw;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'everyone') {
      return 'Everyone';
    }
    if (normalized === 'hostonly' || normalized === 'host-only' || normalized === 'host_only') {
      return 'HostOnly';
    }
    if (normalized === 'disabled' || normalized === 'none' || normalized === 'off') {
      return 'Disabled';
    }
  }
  return undefined;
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
    const sharePolicy = parseSharePolicy(parsed.SharePolicy !== undefined ? parsed.SharePolicy : parsed.sharePolicy);
    const rawAllowAnnotations = parsed.AllowAnnotations !== undefined ? parsed.AllowAnnotations : parsed.allowAnnotations;
    const allowAnnotations = typeof rawAllowAnnotations === 'boolean' ? rawAllowAnnotations : undefined;
    const rawUpdatedBy = parsed.UpdatedByIdentity ?? parsed.updatedByIdentity;
    const updatedByIdentity = typeof rawUpdatedBy === 'string' && rawUpdatedBy.trim().length > 0 ? rawUpdatedBy.trim() : undefined;
    const rawUpdatedAt = parsed.UpdatedAt ?? parsed.updatedAt;
    const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : Date.now();
    return {
      Version: 1,
      SpotlightIdentity: spotlightIdentity,
      ...(sharePolicy !== undefined ? { SharePolicy: sharePolicy } : {}),
      ...(allowAnnotations !== undefined ? { AllowAnnotations: allowAnnotations } : {}),
      ...(updatedByIdentity ? { UpdatedByIdentity: updatedByIdentity } : {}),
      UpdatedAt: updatedAt,
    };
  } catch {
    return null;
  }
}
