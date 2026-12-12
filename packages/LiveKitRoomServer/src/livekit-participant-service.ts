/**
 * @fileoverview {@link LiveKitParticipantService} — changes a participant in a live room through LiveKit's
 * `RoomServiceClient` (`livekit-server-sdk`). Today it records whether a person lets agents see their camera and shared
 * screen, marks an agent's bot audio-only when its avatar is taken down, and enforces server-side track mute. Human,
 * host, and guest client tokens carry no `canUpdateOwnMetadata`, because the same right would let anyone rename
 * themselves and rewrite the metadata that carries their role. Bot tokens selectively receive `canUpdateOwnMetadata: true`
 * to publish `lk.agent.state`, while server-side updates remain authoritative for participant moderation and vision flags.
 *
 * @module @memberjunction/livekit-room-server
 */

import { ParticipantInfo, RoomServiceClient, TrackSource, TrackType, TwirpError } from 'livekit-server-sdk';
import { AgentAvatarAudioOnlyAttributes, AgentVisionAttributes, type RealtimeAvatarUnavailableReason } from '@memberjunction/ai';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';
import { WsToHttpUrl } from './livekit-egress-service';

/** Metadata JSON flags inspected on a LiveKit room to detect E2EE. */
interface RoomE2eeMetadata {
  e2eeEnabled?: boolean;
  e2ee?: boolean;
  encryption?: string;
}

/** Participant attribute key used to push compact room turn-state snapshots (`mj.turn`) to in-room viewers. */
export const LIVEKIT_TURN_ATTRIBUTE_KEY = 'mj.turn';

/** Maximum UTF-8 bytes retained inside compact `mj.turn` participant attribute values. */
const MAX_COMPACT_TURN_ATTRIBUTE_BYTES = 1024;

/** Maximum length for truncated room or speaker strings if a snapshot exceeds LiveKit attribute byte limits. */
const MAX_COMPACT_FIELD_SLICE_LEN = 128;

/** Compact turn-taking snapshot pushed onto the room bot participant attribute `mj.turn`. */
export interface CompactTurnStateSnapshot {
  V: number;
  Room: string;
  Holder: string | null;
  HumanSpeaking: boolean;
  UpdatedAt: string;
}

/** Builds a compact `mj.turn` snapshot suitable for LiveKit participant attribute updates. */
export function BuildCompactTurnSnapshot(input: {
  RoomName: string;
  FloorHolderName?: string | null;
  FloorHolderAgentID?: string | null;
  HumanSpeaking?: boolean;
  UpdatedAt?: string | number;
}): CompactTurnStateSnapshot {
  const updatedAt =
    typeof input.UpdatedAt === 'number'
      ? new Date(input.UpdatedAt).toISOString()
      : (input.UpdatedAt ?? new Date().toISOString());
  return {
    V: 1,
    Room: input.RoomName,
    Holder: input.FloorHolderName ?? input.FloorHolderAgentID ?? null,
    HumanSpeaking: Boolean(input.HumanSpeaking),
    UpdatedAt: updatedAt,
  };
}

/** Serializes a compact turn snapshot within LiveKit participant attribute size limits. */
export function SerializeCompactTurnSnapshot(snapshot: CompactTurnStateSnapshot): string {
  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_COMPACT_TURN_ATTRIBUTE_BYTES) {
    return serialized;
  }
  const bounded: CompactTurnStateSnapshot = {
    ...snapshot,
    Room: snapshot.Room.slice(0, MAX_COMPACT_FIELD_SLICE_LEN),
    Holder: snapshot.Holder ? snapshot.Holder.slice(0, MAX_COMPACT_FIELD_SLICE_LEN) : null,
  };
  return JSON.stringify(bounded);
}

/** The subset of {@link RoomServiceClient} the service drives — an injectable seam for unit testing. */
export interface ParticipantUpdateClientLike {
  updateParticipant: (
    room: string,
    identity: string,
    options: { attributes?: Record<string, string>; metadata?: string; name?: string },
  ) => Promise<Partial<ParticipantInfo> | ParticipantInfo | void>;
  mutePublishedTrack?: RoomServiceClient['mutePublishedTrack'];
  getParticipant?: RoomServiceClient['getParticipant'];
  listRooms?: RoomServiceClient['listRooms'];
  removeParticipant?: RoomServiceClient['removeParticipant'];
  updateRoomMetadata?: RoomServiceClient['updateRoomMetadata'];
}

/** The outcome of changing a participant. */
export interface ParticipantUpdateResult {
  /** Whether LiveKit applied the change. */
  Success: boolean;
  /** `true` when LiveKit refused because that participant (or the room) does not exist. */
  NotInRoom?: boolean;
  /** What went wrong, when it failed. */
  ErrorMessage?: string;
}

/** Changes participants in live LiveKit rooms, on the server's authority. */
export class LiveKitParticipantService {
  private readonly configured: boolean;
  private readonly client: ParticipantUpdateClientLike;

  /**
   * @param config Explicit credentials; omitted fields fall back to environment variables (via
   *   {@link LiveKitTokenService}). The room service client uses the HTTP(S) form of the server URL.
   * @param client An injectable room service client (primarily for unit testing); defaults to a real
   *   `RoomServiceClient` built from the resolved credentials.
   */
  constructor(config?: Partial<LiveKitServerConfig>, client?: ParticipantUpdateClientLike) {
    const token = new LiveKitTokenService(config);
    this.configured = token.IsConfigured;
    this.client =
      client ?? new RoomServiceClient(WsToHttpUrl(token.ServerUrl), config?.ApiKey ?? process.env.LIVEKIT_API_KEY, config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET);
  }

  /** Whether LiveKit credentials are configured on this process. */
  public get IsConfigured(): boolean {
    return this.configured;
  }

  /**
   * Records whether a person lets agents see their camera and shared screen: sets their `mj.agentCanSee` attribute to
   * `'true'`, or removes it. The caller must already have established that `identity` is the person asking.
   *
   * @param roomName The room the person is in.
   * @param identity The person's participant identity.
   * @param allow `true` to let agents see, `false` to stop.
   * @returns Whether LiveKit applied it; never throws.
   */
  public async SetAgentVision(roomName: string, identity: string, allow: boolean): Promise<ParticipantUpdateResult> {
    return this.updateAttributes(roomName, identity, AgentVisionAttributes(allow));
  }

  /**
   * Marks an agent's bot audio-only in the room: sets its `mj.agentAvatar` attribute to `audio-only:<reason>`
   * on the server's authority when the bridge reports the avatar taken down.
   *
   * @param roomName The room the bot is in.
   * @param botIdentity The bot's participant identity.
   * @param reason Why the avatar can no longer be shown.
   * @returns Whether LiveKit applied it; never throws.
   */
  public async SetAgentAvatarAudioOnly(roomName: string, botIdentity: string, reason: RealtimeAvatarUnavailableReason): Promise<ParticipantUpdateResult> {
    return this.updateAttributes(roomName, botIdentity, AgentAvatarAudioOnlyAttributes(reason));
  }

  /**
   * Mutes or unmutes a participant's published track server-side via LiveKit's `RoomServiceClient.mutePublishedTrack`.
   * Resolves the participant's microphone/audio track SID automatically when `trackSid` is not supplied.
   */
  public async MuteParticipantAudio(
    roomName: string,
    identity: string,
    muted = true,
    trackSid?: string,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.mutePublishedTrack) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.mutePublishedTrack is unavailable.' };
    }
    try {
      let resolvedTrackSid = trackSid;
      if (!resolvedTrackSid) {
        if (!this.client.getParticipant) {
          return { Success: false, ErrorMessage: 'RoomServiceClient.getParticipant is required to resolve audio track SID.' };
        }
        const participant = await this.client.getParticipant(roomName, identity);
        const audioTrack = participant.tracks?.find(
          (t) => t.source === TrackSource.MICROPHONE || t.type === TrackType.AUDIO,
        );
        if (!audioTrack?.sid) {
          return { Success: false, ErrorMessage: `Participant ${identity} has no published audio track in room ${roomName}.` };
        }
        resolvedTrackSid = audioTrack.sid;
      }
      await this.client.mutePublishedTrack(roomName, identity, resolvedTrackSid, muted);
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Checks room metadata via `RoomServiceClient.listRooms` to detect whether end-to-end encryption (E2EE)
   * is active on the room. Returns `false` when unconfigured or when room metadata carries no E2EE flag.
   */
  public async IsRoomE2EE(roomName: string): Promise<boolean> {
    if (!this.configured || !this.client.listRooms) {
      return false;
    }
    try {
      const rooms = await this.client.listRooms([roomName]);
      const room = rooms.find((r) => r.name === roomName) ?? rooms[0];
      const raw = room?.metadata;
      if (!raw) {
        return false;
      }
      const parsed = JSON.parse(raw) as RoomE2eeMetadata;
      if (parsed.e2eeEnabled === true || parsed.e2ee === true) {
        return true;
      }
      return typeof parsed.encryption === 'string' && parsed.encryption.trim().length > 0 && parsed.encryption.trim().toLowerCase() !== 'none';
    } catch {
      return false;
    }
  }

  /**
   * Pushes a compact `mj.turn` participant attribute snapshot to the target participant
   * (typically the room host bot) so connected LiveKit viewers receive turn-taking updates
   * over native WebRTC attribute change events rather than polling `GetLiveKitRoomTurnState`.
   */
  public async SetParticipantTurnSnapshot(
    roomName: string,
    identity: string,
    snapshot: CompactTurnStateSnapshot,
  ): Promise<ParticipantUpdateResult> {
    return this.updateAttributes(roomName, identity, {
      [LIVEKIT_TURN_ATTRIBUTE_KEY]: SerializeCompactTurnSnapshot(snapshot),
    });
  }

  /**
   * Removes a participant (e.g. an AI agent bot during cross-instance session stop) from a LiveKit room
   * via `RoomServiceClient.removeParticipant`.
   */
  public async RemoveParticipant(roomName: string, identity: string): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.removeParticipant) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.removeParticipant is unavailable.' };
    }
    try {
      await this.client.removeParticipant(roomName, identity);
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Sets (or, with `''`, removes) a participant's attributes; reports LiveKit's refusal instead of throwing. */
  private async updateAttributes(roomName: string, identity: string, attributes: Record<string, string>): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    try {
      await this.client.updateParticipant(roomName, identity, { attributes });
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }
}
