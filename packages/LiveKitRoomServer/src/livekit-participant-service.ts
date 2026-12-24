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

import { DataPacket_Kind, ParticipantInfo, ParticipantPermission, RoomServiceClient, TrackSource, TrackType, TwirpError } from 'livekit-server-sdk';
import { AgentAvatarAudioOnlyAttributes, AgentVisionAttributes, type RealtimeAvatarUnavailableReason } from '@memberjunction/ai';
import {
  LIVEKIT_CALL_CONTROL_TOPIC,
  SerializeCallControlMessage,
  type LiveKitCallControlAction,
} from '@memberjunction/livekit-room-core';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';
import { WsToHttpUrl } from './livekit-egress-service';
import { LIVEKIT_PARTICIPANT_KIND_SIP } from './livekit-sip-service';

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
    options: {
      attributes?: Record<string, string>;
      metadata?: string;
      name?: string;
      permission?: Partial<ParticipantPermission>;
    },
  ) => Promise<Partial<ParticipantInfo> | ParticipantInfo | void>;
  mutePublishedTrack?: RoomServiceClient['mutePublishedTrack'];
  getParticipant?: RoomServiceClient['getParticipant'];
  listRooms?: RoomServiceClient['listRooms'];
  removeParticipant?: RoomServiceClient['removeParticipant'];
  updateRoomMetadata?: RoomServiceClient['updateRoomMetadata'];
  updateSubscriptions?: RoomServiceClient['updateSubscriptions'];
  listParticipants?: RoomServiceClient['listParticipants'];
  sendData?: (
    room: string,
    data: Uint8Array,
    kind: DataPacket_Kind,
    options: { destinationIdentities?: string[]; topic?: string },
  ) => Promise<void>;
}

/** Batch result for server-side Mute All operations across room participants. */
export interface MuteAllParticipantsResult {
  /** `true` when LiveKit processed the batch without fatal room errors. */
  Success: boolean;
  /** Participant identities whose audio tracks were muted. */
  MutedIdentities: string[];
  /** Participant identities that could not be muted with per-participant errors. */
  FailedIdentities: Array<{ Identity: string; ErrorMessage: string }>;
  /** Top-level error when the batch could not run. */
  ErrorMessage?: string;
}

/** Configuration options for {@link LiveKitParticipantService}. */
export interface LiveKitParticipantServiceOptions {
  /**
   * Explicit opt-in enabling selective track subscription mutations (`UpdateTrackSubscriptions`) for SIP
   * participants (whisper). Disabled by default (`false`) and fails closed until live SIP media-mixing
   * verification passes. Falls back to `process.env.LIVEKIT_ENABLE_SIP_WHISPER === 'true'`.
   */
  EnableSipWhisper?: boolean;
}

/** Parameters for mutating a participant's live room permissions (e.g., publish promotion / barge). */
export interface UpdateParticipantPermissionsParams {
  /** Target LiveKit room name. */
  RoomName: string;
  /** Target participant identity. */
  Identity: string;
  /** Whether the participant may publish media tracks. */
  CanPublish?: boolean;
  /** Whether the participant may subscribe to other tracks in the room. */
  CanSubscribe?: boolean;
  /** Whether the participant may publish data-channel messages. */
  CanPublishData?: boolean;
  /**
   * Specific track sources allowed when `CanPublish` is enabled.
   * Note: LiveKit treats an empty array as permitting any track source, not none.
   */
  CanPublishSources?: TrackSource[];
  /**
   * Whether the participant is hidden from other participants in the room.
   * Note: a barge promotion requires `Hidden: false` alongside `CanPublish: true` so other participants receive audio.
   */
  Hidden?: boolean;
}

/**
 * Optional token-revocation settings for {@link LiveKitParticipantService.RemoveParticipant}.
 *
 * **LiveKit server requirements:**
 * - Self-hosted LiveKit disables token revocation by default; enable `token_revocation: { enabled: true }`
 *   in the LiveKit server config, otherwise LiveKit ignores `revokeTokenTs` and still returns success.
 * - LiveKit retains revocation entries for `11m10s` by default (`token_revocation.ttl`), which covers
 *   the 300-second default observer TTL (`DEFAULT_OBSERVER_TTL_SECONDS`). If callers mint tokens with a
 *   longer `TtlSeconds`, configure `token_revocation.ttl` to match.
 * - `RevokeTokenTs` must be within 60 seconds of the LiveKit server clock or LiveKit rejects the
 *   `removeParticipant` call without removing the participant.
 */
export interface RemoveParticipantOptions {
  /** When true, passes a `revokeTokenTs` cutoff (current Unix seconds) to LiveKit's `removeParticipant` API. */
  RevokeToken?: boolean;
  /**
   * Explicit Unix timestamp (in seconds, finite and non-negative) forwarded as `revokeTokenTs` to
   * `removeParticipant`. Overrides `RevokeToken`. Must be within 60 seconds of LiveKit server time.
   */
  RevokeTokenTs?: bigint | number;
}

/** Classification of a target participant for selective subscription gating. */
export type TrackSubscriptionParticipantKind = 'sip' | 'standard';

/** Parameters for selective per-track subscription updates (e.g., whisper isolation). */
export interface UpdateTrackSubscriptionsParams {
  /** Target LiveKit room name. */
  RoomName: string;
  /** Participant identity whose track subscriptions are updated. */
  Identity: string;
  /** Track SIDs to subscribe or unsubscribe. */
  TrackSids: string[];
  /** `true` to subscribe, `false` to unsubscribe. */
  Subscribe: boolean;
  /**
   * Optional participant kind (`'sip' | 'standard'`). When omitted, the service inspects `listParticipants`
   * if available; unverified or SIP participants fail closed unless SIP whisper is explicitly enabled.
   */
  TargetParticipantKind?: TrackSubscriptionParticipantKind;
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
  private static readonly permissionUpdateChains = new Map<string, Promise<void>>();
  private readonly configured: boolean;
  private readonly sipWhisperEnabled: boolean;
  private readonly client: ParticipantUpdateClientLike;

  /**
   * @param config Explicit credentials; omitted fields fall back to environment variables (via
   *   {@link LiveKitTokenService}). The room service client uses the HTTP(S) form of the server URL.
   * @param client An injectable room service client (primarily for unit testing); defaults to a real
   *   `RoomServiceClient` built from the resolved credentials.
   * @param options Optional feature-gate configuration (e.g. `EnableSipWhisper`, disabled by default).
   */
  constructor(
    config?: Partial<LiveKitServerConfig>,
    client?: ParticipantUpdateClientLike,
    options?: LiveKitParticipantServiceOptions,
  ) {
    const token = new LiveKitTokenService(config);
    this.configured = token.IsConfigured;
    this.sipWhisperEnabled = options?.EnableSipWhisper ?? process.env.LIVEKIT_ENABLE_SIP_WHISPER === 'true';
    this.client =
      client ?? new RoomServiceClient(WsToHttpUrl(token.ServerUrl), config?.ApiKey ?? process.env.LIVEKIT_API_KEY, config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET);
  }

  /** Whether LiveKit credentials are configured on this process. */
  public get IsConfigured(): boolean {
    return this.configured;
  }

  /** Whether selective track-subscription mutations for SIP participants (whisper) are explicitly enabled. */
  public get IsSipWhisperEnabled(): boolean {
    return this.sipWhisperEnabled;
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
   * Updates a live participant's room permissions (for example, promoting an observer to publish audio for barge
   * or revoking publish permission when returning to silent observation). Never grants `canUpdateMetadata`.
   *
   * **Authorization precondition:** This is a low-level server primitive that performs no authorization checks
   * itself. Callers MUST authorize the requesting user via {@link RoomAuthorizationService.AuthorizeRoomObservation}
   * before calling `UpdateParticipantPermissions`.
   *
   * @param params Target room, participant identity, and permission fields to update.
   * @returns Whether LiveKit applied the permission update; never throws.
   */
  public async UpdateParticipantPermissions(params: UpdateParticipantPermissionsParams): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    const roomName = params.RoomName.trim();
    const identity = params.Identity.trim();
    if (!roomName || !identity) {
      return { Success: false, ErrorMessage: 'RoomName and Identity are required.' };
    }

    const patch = this.buildPermissionPatch(params);
    if (Object.keys(patch).length === 0) {
      return { Success: false, ErrorMessage: 'At least one permission field must be specified.' };
    }

    return this.serializeParticipantPermissionUpdate(roomName, identity, () =>
      this.runRoomServiceOperation(roomName, identity, async () => {
        const current = await this.readCurrentParticipantPermission(roomName, identity);
        if (!current.Ok) {
          return current.Result;
        }
        const permission = this.mergeParticipantPermission(current.Permission, patch);
        await this.client.updateParticipant(roomName, identity, { permission });
        return { Success: true };
      }),
    );
  }

  /**
   * Removes a participant (e.g. an AI agent bot or observer) from a LiveKit room via
   * `RoomServiceClient.removeParticipant`. Pass `{ RevokeToken: true }` (or an explicit non-negative
   * `RevokeTokenTs` Unix-second cutoff within 60 seconds of LiveKit server time) to include
   * `revokeTokenTs` in the removal request. Self-hosted LiveKit servers require
   * `token_revocation: { enabled: true }` to enforce revocation (default retention `11m10s`).
   */
  public async RemoveParticipant(
    roomName: string,
    identity: string,
    options?: RemoveParticipantOptions,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.removeParticipant) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.removeParticipant is unavailable.' };
    }
    const resolvedRevokeTs = this.resolveRevokeTokenTs(options);
    if (!resolvedRevokeTs.Ok) {
      return { Success: false, ErrorMessage: resolvedRevokeTs.ErrorMessage };
    }
    try {
      if (resolvedRevokeTs.Value !== undefined) {
        await this.client.removeParticipant(roomName, identity, { revokeTokenTs: resolvedRevokeTs.Value });
      } else {
        await this.client.removeParticipant(roomName, identity);
      }
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Mutes or unmutes a participant's camera video track server-side via `RoomServiceClient.mutePublishedTrack`.
   */
  public async MuteParticipantVideo(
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
          return { Success: false, ErrorMessage: 'RoomServiceClient.getParticipant is required to resolve video track SID.' };
        }
        const participant = await this.client.getParticipant(roomName, identity);
        const videoTrack = participant.tracks?.find(
          (t) => t.source === TrackSource.CAMERA || t.type === TrackType.VIDEO,
        );
        if (!videoTrack?.sid) {
          return { Success: false, ErrorMessage: `Participant ${identity} has no published video track in room ${roomName}.` };
        }
        resolvedTrackSid = videoTrack.sid;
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
   * Stops a participant's camera video server-side (mutes any active camera track and marks
   * `mj.videoStopped` so the UI displays host-stopped camera state cleanly).
   */
  public async StopParticipantVideo(roomName: string, identity: string): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    const muteRes = await this.MuteParticipantVideo(roomName, identity, true);
    if (!muteRes.Success && muteRes.NotInRoom) {
      return muteRes;
    }
    await this.updateAttributes(roomName, identity, { 'mj.videoStopped': 'true' });
    return muteRes.Success ? muteRes : { Success: true };
  }

  /**
   * Server-side mutes audio across all supplied participant identities.
   * Individual participants without an active microphone track are reported in `FailedIdentities` without aborting others.
   */
  public async MuteAllParticipantsAudio(
    roomName: string,
    identities: readonly string[],
  ): Promise<MuteAllParticipantsResult> {
    if (!this.configured) {
      return {
        Success: false,
        MutedIdentities: [],
        FailedIdentities: [],
        ErrorMessage: 'LiveKit is not configured on this server.',
      };
    }
    const mutedIdentities: string[] = [];
    const failedIdentities: Array<{ Identity: string; ErrorMessage: string }> = [];
    for (const identity of identities) {
      const res = await this.MuteParticipantAudio(roomName, identity, true);
      if (res.Success) {
        mutedIdentities.push(identity);
      } else {
        failedIdentities.push({
          Identity: identity,
          ErrorMessage: res.ErrorMessage ?? 'Unable to mute participant audio.',
        });
      }
    }
    return {
      Success: failedIdentities.length === 0,
      MutedIdentities: mutedIdentities,
      FailedIdentities: failedIdentities,
      ...(failedIdentities.length > 0
        ? {
            ErrorMessage: `Failed to mute ${failedIdentities.length} participant(s): ${failedIdentities.map((f) => f.Identity).join(', ')}`,
          }
        : {}),
    };
  }

  /**
   * Checks whether the LiveKit room currently has active composite egress recording (`room.activeRecording`).
   * Returns `false` when LiveKit is unconfigured or the room is not currently live.
   */
  public async IsRoomRecordingActive(roomName: string): Promise<boolean> {
    if (!this.configured || !this.client.listRooms) {
      return false;
    }
    try {
      const rooms = await this.client.listRooms([roomName]);
      const room = rooms.find((r) => r.name === roomName) ?? rooms[0];
      return Boolean(room?.activeRecording);
    } catch {
      return false;
    }
  }

  /**
   * Dispatches a server-originated `mj.callControl` data packet (empty `FromIdentity` on clients,
   * proving server authority) for L0 session-lifecycle tools (`EndVoiceCall`, `StopScreenShare`, `StopCamera`).
   */
  public async BroadcastCallControlEvent(
    roomName: string,
    payload: { Action: LiveKitCallControlAction; Reason?: string; TimestampMs?: number },
    destinationIdentities?: string[],
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.sendData) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.sendData is unavailable.' };
    }
    try {
      const encoded = new TextEncoder().encode(
        SerializeCallControlMessage({
          Action: payload.Action,
          ...(payload.Reason ? { Reason: payload.Reason } : {}),
          TimestampMs: payload.TimestampMs ?? Date.now(),
        }),
      );
      await this.client.sendData(roomName, encoded, DataPacket_Kind.RELIABLE, {
        ...(destinationIdentities && destinationIdentities.length > 0 ? { destinationIdentities } : {}),
        topic: LIVEKIT_CALL_CONTROL_TOPIC,
      });
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `Room ${roomName} not found.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Dispatches a server-originated `mj.moderation` data packet (empty `FromIdentity` on clients,
   * proving server authority) to all participants or a targeted subset of identities.
   */
  public async BroadcastModerationEvent(
    roomName: string,
    payload: Record<string, unknown>,
    destinationIdentities?: string[],
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.sendData) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.sendData is unavailable.' };
    }
    try {
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          Version: 1,
          ...payload,
        }),
      );
      await this.client.sendData(roomName, encoded, DataPacket_Kind.RELIABLE, {
        ...(destinationIdentities && destinationIdentities.length > 0 ? { destinationIdentities } : {}),
        topic: 'mj.moderation',
      });
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `Room ${roomName} not found.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Dispatches a targeted `mj.moderation` data packet asking a muted participant to unmute their microphone.
   * Clients present a consent prompt rather than silently unmuting on behalf of another person.
   */
  public async RequestParticipantUnmute(
    roomName: string,
    targetIdentity: string,
    requestedByIdentity: string,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.sendData) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.sendData is unavailable.' };
    }
    try {
      const payload = new TextEncoder().encode(
        JSON.stringify({
          Version: 1,
          Action: 'RequestUnmute',
          TargetIdentity: targetIdentity,
          RequestedByIdentity: requestedByIdentity,
          RequestedAt: new Date().toISOString(),
        }),
      );
      await this.client.sendData(roomName, payload, DataPacket_Kind.RELIABLE, {
        destinationIdentities: [targetIdentity],
        topic: 'mj.moderation',
      });
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${targetIdentity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Enforces screen-share capability server-side on a live participant by updating LiveKit
   * `permission.canPublishSources` and publishing the `mj.canShareScreen` participant attribute.
   */
  public async SetParticipantScreenSharePermission(
    roomName: string,
    identity: string,
    canShareScreen: boolean,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    try {
      const allowedSources: TrackSource[] = canShareScreen
        ? [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]
        : [TrackSource.MICROPHONE, TrackSource.CAMERA];
      await this.client.updateParticipant(roomName, identity, {
        attributes: { 'mj.canShareScreen': canShareScreen ? 'true' : 'false' },
        permission: {
          canPublish: true,
          canSubscribe: true,
          canPublishData: true,
          canPublishSources: allowedSources,
        },
      });
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Updates LiveKit room metadata with the current LockState and AccessPolicy so in-room clients
   * observe lock transitions immediately without polling.
   */
  public async UpdateRoomLockState(
    roomName: string,
    lockState: 'Unlocked' | 'Locked',
    accessPolicy?: string,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.updateRoomMetadata) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.updateRoomMetadata is unavailable.' };
    }
    try {
      let existingMeta: Record<string, string | number | boolean | null> = {};
      if (this.client.listRooms) {
        const rooms = await this.client.listRooms([roomName]);
        const room = rooms.find((r) => r.name === roomName) ?? rooms[0];
        if (room?.metadata) {
          try {
            existingMeta = JSON.parse(room.metadata) as Record<string, string | number | boolean | null>;
          } catch {
            existingMeta = {};
          }
        }
      }
      const nextMeta = {
        ...existingMeta,
        lockState,
        ...(accessPolicy ? { accessPolicy } : {}),
        lockUpdatedAt: new Date().toISOString(),
      };
      await this.client.updateRoomMetadata(roomName, JSON.stringify(nextMeta));
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `Room ${roomName} not found.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Stamps `e2eeEnabled` into LiveKit room metadata so server-side services (cloud egress, agent join)
   * can independently verify E2EE status without trusting client mutation arguments.
   */
  public async UpdateRoomE2EEState(roomName: string, enabled: boolean): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    if (!this.client.updateRoomMetadata) {
      return { Success: false, ErrorMessage: 'RoomServiceClient.updateRoomMetadata is unavailable.' };
    }
    try {
      let existingMeta: Record<string, string | number | boolean | null> = {};
      if (this.client.listRooms) {
        const rooms = await this.client.listRooms([roomName]);
        const room = rooms.find((r) => r.name === roomName) ?? rooms[0];
        if (room?.metadata) {
          try {
            existingMeta = JSON.parse(room.metadata) as Record<string, string | number | boolean | null>;
          } catch {
            existingMeta = {};
          }
        }
      }
      const nextMeta = {
        ...existingMeta,
        e2eeEnabled: enabled,
        e2eeUpdatedAt: new Date().toISOString(),
      };
      await this.client.updateRoomMetadata(roomName, JSON.stringify(nextMeta));
      return { Success: true };
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `Room ${roomName} not found.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Updates selective per-track subscriptions for a participant (used for whisper track isolation).
   * Feature-gated and fail-closed by default whenever the target is a SIP participant or cannot be
   * verified as a non-SIP (`'standard'`) participant.
   *
   * **Authorization precondition:** This is a low-level server primitive that performs no authorization checks
   * itself. Callers MUST authorize the requesting user via {@link RoomAuthorizationService.AuthorizeRoomObservation}
   * before calling `UpdateTrackSubscriptions`.
   *
   * @param params Target room, participant identity, track SIDs, and subscribe flag.
   * @returns Whether LiveKit applied the subscription change; never throws.
   */
  public async UpdateTrackSubscriptions(params: UpdateTrackSubscriptionsParams): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    const roomName = params.RoomName.trim();
    const identity = params.Identity.trim();
    const trackSids = params.TrackSids.map((sid) => sid.trim()).filter(Boolean);
    if (!roomName || !identity || trackSids.length === 0) {
      return { Success: false, ErrorMessage: 'RoomName, Identity, and at least one TrackSid are required.' };
    }
    if (typeof this.client.updateSubscriptions !== 'function') {
      return { Success: false, ErrorMessage: 'LiveKit RoomServiceClient does not support updateSubscriptions.' };
    }
    const updateSubscriptions = this.client.updateSubscriptions.bind(this.client);

    return this.runRoomServiceOperation(roomName, identity, async () => {
      const targetCheck = await this.resolveTargetSubscriptionGate(roomName, identity, params.TargetParticipantKind);
      if (!targetCheck.Allowed) {
        return targetCheck.Result;
      }
      await updateSubscriptions(roomName, identity, trackSids, params.Subscribe);
      return { Success: true };
    });
  }

  /** Builds a `Partial<ParticipantPermission>` patch from strongly-typed parameters. */
  private buildPermissionPatch(params: UpdateParticipantPermissionsParams): Partial<ParticipantPermission> {
    const permission: Partial<ParticipantPermission> = {};
    if (params.CanPublish !== undefined) {
      permission.canPublish = params.CanPublish;
    }
    if (params.CanSubscribe !== undefined) {
      permission.canSubscribe = params.CanSubscribe;
    }
    if (params.CanPublishData !== undefined) {
      permission.canPublishData = params.CanPublishData;
    }
    if (params.CanPublishSources !== undefined) {
      permission.canPublishSources = params.CanPublishSources;
    }
    if (params.Hidden !== undefined) {
      permission.hidden = params.Hidden;
    }
    return permission;
  }

  /**
   * Reads a participant's current `ParticipantPermission` from LiveKit (`getParticipant`, falling back to
   * `listParticipants`). Fails closed when neither read method exists, the participant is absent, or LiveKit
   * omits `permission`.
   */
  private async readCurrentParticipantPermission(
    roomName: string,
    identity: string,
  ): Promise<{ Ok: true; Permission: ParticipantPermission } | { Ok: false; Result: ParticipantUpdateResult }> {
    let participant: ParticipantInfo | undefined;
    if (typeof this.client.getParticipant === 'function') {
      participant = await this.client.getParticipant(roomName, identity);
    } else if (typeof this.client.listParticipants === 'function') {
      const participants = await this.client.listParticipants(roomName);
      participant = participants.find((p) => p.identity === identity);
      if (!participant) {
        return {
          Ok: false,
          Result: { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` },
        };
      }
    } else {
      return {
        Ok: false,
        Result: {
          Success: false,
          ErrorMessage: 'RoomServiceClient.getParticipant or listParticipants is required to read current permissions before updating.',
        },
      };
    }

    if (!participant?.permission) {
      return {
        Ok: false,
        Result: {
          Success: false,
          ErrorMessage: `Current permissions for ${identity} in room ${roomName} could not be read.`,
        },
      };
    }
    return { Ok: true, Permission: participant.permission };
  }

  /**
   * Merges requested permission changes onto a full copy of the participant's current `ParticipantPermission`
   * so LiveKit's atomic permission replacement preserves every existing field (including `canSubscribe`,
   * `hidden`, `recorder`, `agent`, `canUpdateMetadata`, `canSubscribeMetrics`, `canManageAgentSession`, and
   * any future protocol fields). Never sets `canUpdateMetadata` from caller input.
   */
  private mergeParticipantPermission(
    current: ParticipantPermission,
    patch: Partial<ParticipantPermission>,
  ): ParticipantPermission {
    const permission = typeof current.clone === 'function' ? current.clone() : new ParticipantPermission(current);
    permission.canPublishSources = [...(current.canPublishSources ?? [])];
    if (patch.canSubscribe !== undefined) {
      permission.canSubscribe = patch.canSubscribe;
    }
    if (patch.canPublish !== undefined) {
      permission.canPublish = patch.canPublish;
    }
    if (patch.canPublishData !== undefined) {
      permission.canPublishData = patch.canPublishData;
    }
    if (patch.canPublishSources !== undefined) {
      permission.canPublishSources = [...patch.canPublishSources];
    }
    if (patch.hidden !== undefined) {
      permission.hidden = patch.hidden;
    }
    return permission;
  }

  /** Serializes concurrent read-merge-write permission updates for the same `(roomName, identity)` pair across instances in this process. */
  private async serializeParticipantPermissionUpdate<T>(
    roomName: string,
    identity: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = `${roomName}\0${identity}`;
    const prior = LiveKitParticipantService.permissionUpdateChains.get(key) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const currentGate = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const nextTail = prior.then(() => currentGate);
    LiveKitParticipantService.permissionUpdateChains.set(key, nextTail);

    await prior;
    try {
      return await operation();
    } finally {
      releaseCurrent();
      if (LiveKitParticipantService.permissionUpdateChains.get(key) === nextTail) {
        LiveKitParticipantService.permissionUpdateChains.delete(key);
      }
    }
  }

  /** Validates and resolves an optional `revokeTokenTs` Unix-second cutoff for `RemoveParticipant`. */
  private resolveRevokeTokenTs(
    options?: RemoveParticipantOptions,
  ): { Ok: true; Value: bigint | undefined } | { Ok: false; ErrorMessage: string } {
    if (options?.RevokeTokenTs !== undefined) {
      if (typeof options.RevokeTokenTs === 'bigint') {
        if (options.RevokeTokenTs < 0n) {
          return { Ok: false, ErrorMessage: 'RevokeTokenTs must be a non-negative Unix timestamp in seconds.' };
        }
        return { Ok: true, Value: options.RevokeTokenTs };
      }
      if (typeof options.RevokeTokenTs === 'number' && Number.isFinite(options.RevokeTokenTs) && options.RevokeTokenTs >= 0) {
        return { Ok: true, Value: BigInt(Math.floor(options.RevokeTokenTs)) };
      }
      return { Ok: false, ErrorMessage: 'RevokeTokenTs must be a finite non-negative Unix timestamp in seconds.' };
    }
    if (options?.RevokeToken === true) {
      return { Ok: true, Value: BigInt(Math.floor(Date.now() / 1000)) };
    }
    return { Ok: true, Value: undefined };
  }

  /** Evaluates the fail-closed SIP whisper feature gate for `UpdateTrackSubscriptions`. */
  private async resolveTargetSubscriptionGate(
    roomName: string,
    identity: string,
    hint?: TrackSubscriptionParticipantKind,
  ): Promise<{ Allowed: true } | { Allowed: false; Result: ParticipantUpdateResult }> {
    if (hint === 'sip') {
      return this.sipWhisperEnabled
        ? { Allowed: true }
        : { Allowed: false, Result: { Success: false, ErrorMessage: SIP_WHISPER_DISABLED_MESSAGE } };
    }

    if (typeof this.client.listParticipants === 'function') {
      const participants = await this.client.listParticipants(roomName);
      // Match participant identity exactly so a standard participant differing only in case cannot shadow a SIP participant.
      const target = participants.find((p) => p.identity === identity);
      if (!target) {
        return { Allowed: false, Result: { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` } };
      }
      // Also fail closed when any case-colliding participant in the room is a SIP participant.
      const hasCaseCollidingSipParticipant = participants.some(
        (p) => p.identity.toLowerCase() === identity.toLowerCase() && p.kind === LIVEKIT_PARTICIPANT_KIND_SIP,
      );
      if (target.kind === LIVEKIT_PARTICIPANT_KIND_SIP || hasCaseCollidingSipParticipant) {
        return this.sipWhisperEnabled
          ? { Allowed: true }
          : { Allowed: false, Result: { Success: false, ErrorMessage: SIP_WHISPER_DISABLED_MESSAGE } };
      }
      return { Allowed: true };
    }

    if (hint === 'standard') {
      return { Allowed: true };
    }

    return this.sipWhisperEnabled
      ? { Allowed: true }
      : { Allowed: false, Result: { Success: false, ErrorMessage: SIP_WHISPER_DISABLED_MESSAGE } };
  }

  /** Sets (or, with `''`, removes) a participant's attributes; reports LiveKit's refusal instead of throwing. */
  private async updateAttributes(roomName: string, identity: string, attributes: Record<string, string>): Promise<ParticipantUpdateResult> {
    return this.runRoomServiceOperation(roomName, identity, async () => {
      await this.client.updateParticipant(roomName, identity, { attributes });
      return { Success: true };
    });
  }

  /** Executes a RoomServiceClient mutation and normalizes Twirp/transport errors into {@link ParticipantUpdateResult}. */
  private async runRoomServiceOperation(
    roomName: string,
    identity: string,
    operation: () => Promise<ParticipantUpdateResult>,
  ): Promise<ParticipantUpdateResult> {
    if (!this.configured) {
      return { Success: false, ErrorMessage: 'LiveKit is not configured on this server.' };
    }
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') {
        return { Success: false, NotInRoom: true, ErrorMessage: `${identity} is not in room ${roomName}.` };
      }
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }
}

const SIP_WHISPER_DISABLED_MESSAGE =
  'Selective track subscriptions for SIP or unverified participants (whisper) are disabled by feature gate until live SIP verification completes.';
