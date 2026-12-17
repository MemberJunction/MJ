/**
 * @fileoverview {@link LiveKitWebhookParser}: verifies and reads LiveKit's server webhooks.
 *
 * LiveKit posts room and participant events (`room_started`, `participant_joined`, `participant_left`, …) to a URL
 * configured on the project, signed with the project's API secret. For phone calls the event MJ acts on is a **SIP
 * participant joining a room**: it is how MJ learns that a call arrived and which number was dialed. This parser checks
 * the signature (a forged event must never make MJ start an agent) and reduces the SDK's protobuf event to a plain value.
 *
 * @module @memberjunction/livekit-room-server
 */

import { EgressStatus, WebhookReceiver } from 'livekit-server-sdk';
import type { MeetingRecordingMode } from './livekit-egress-service';
import { LiveKitTokenService, type LiveKitServerConfig } from './livekit-token-service';
import { LIVEKIT_PARTICIPANT_KIND_SIP, LIVEKIT_SIP_ATTRIBUTES } from './livekit-sip-service';
import { RoomAudioPlayer } from './room-audio/room-audio-player';
import { LiveKitAgentRoomCoordinator } from './livekit-agent-room-coordinator';

/** Egress request classification extracted from LiveKit's `EgressInfo.request` oneof. */
export type WebhookEgressType = 'room_composite' | 'track' | 'track_composite' | 'participant' | 'web' | 'replay';

/** Reduced egress metadata extracted from a verified LiveKit webhook payload. */
export interface WebhookEgressInfo {
  /** LiveKit egress job ID (`egressInfo.egressId`). */
  EgressID: string;
  /** Room name associated with the egress job. */
  RoomName: string;
  /** Numeric LiveKit `EgressStatus` enum value. */
  Status: number;
  /** True when the egress completed without error (`EgressStatus.EGRESS_COMPLETE` or error-free `egress_ended`). */
  IsCompleted: boolean;
  /** True when the egress failed, aborted, hit limits, or reported a non-empty error string. */
  IsFailed: boolean;
  /** LiveKit egress job kind extracted from `EgressInfo.request`, when present. */
  EgressType?: WebhookEgressType;
  /** Canonical MJ recording mode derived from `EgressInfo.request`, when present. */
  RecordingMode?: MeetingRecordingMode;
  /** LiveKit track SID (`TR_...`) for per-track or track-composite egress jobs, when present. */
  TrackID?: string;
  /** Best-effort storage location/object key reported in `fileResults[0]` or `file`. */
  OutputLocation?: string;
  /** File size in bytes when present in the webhook payload. */
  OutputSizeBytes?: number;
  /** Recording duration in milliseconds when present in the webhook payload. */
  OutputDurationMs?: number;
  /** Error text from `egressInfo.error` when the egress failed. */
  Error?: string;
}

/** A LiveKit webhook event reduced to what MJ looks at. */
export interface LiveKitRoomWebhookEvent {
  /** Unique webhook event ID (`id`), when provided by LiveKit, for replay/idempotency deduplication. */
  EventID?: string;
  /** The event name, e.g. `participant_joined`, `egress_ended`, `room_finished`. */
  Event: string;
  RoomName: string;
  ParticipantIdentity: string;
  /** True when the participant is a phone (SIP) participant. */
  IsSipParticipant: boolean;
  /** The caller's number, for a SIP participant (`sip.phoneNumber`). */
  CallerNumber?: string;
  /** The number that was dialed, for a SIP participant (`sip.trunkPhoneNumber`). */
  DialedNumber?: string;
  /** LiveKit's call id, for a SIP participant. */
  SipCallID?: string;
  /** Reduced egress payload when the webhook carries `egressInfo`. */
  Egress?: WebhookEgressInfo;
}

/** Structural shape of `egressInfo` inside LiveKit SDK `WebhookEvent`. */
export interface WebhookEgressPayloadLike {
  egressId?: string;
  roomName?: string;
  status?: number;
  error?: string;
  request?:
    | { case: 'roomComposite'; value?: { audioOnly?: boolean } }
    | { case: 'track'; value?: { trackId?: string } }
    | { case: 'trackComposite'; value?: { audioTrackId?: string; videoTrackId?: string } }
    | { case: 'participant'; value?: { identity?: string } }
    | { case: 'web'; value?: { url?: string } }
    | { case: 'replay'; value?: { replayId?: string } }
    | { case: 'egress'; value?: object }
    | { case?: undefined; value?: undefined };
  roomComposite?: { audioOnly?: boolean };
  track?: { trackId?: string };
  trackComposite?: { audioTrackId?: string; videoTrackId?: string };
  participant?: { identity?: string };
  web?: { url?: string };
  replay?: { replayId?: string };
  file?: { filename?: string; location?: string; size?: number | bigint; duration?: number | bigint };
  fileResults?: Array<{ filename?: string; location?: string; size?: number | bigint; duration?: number | bigint }>;
}

/** The part of the SDK receiver the parser uses (so tests inject a fake). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface WebhookReceiverLike {
  receive(body: string, authHeader?: string): Promise<{
    id?: string;
    event: string;
    room?: { name: string };
    participant?: { identity: string; kind: number; attributes: { [key: string]: string } };
    egressInfo?: WebhookEgressPayloadLike;
  }>;
}

/** Divisor converting LiveKit protobuf nanosecond durations into integer milliseconds. */
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

function extractEgressRequestKind(egressInfo: WebhookEgressPayloadLike): {
  EgressType?: WebhookEgressType;
  RecordingMode?: MeetingRecordingMode;
  TrackID?: string;
} {
  const req = egressInfo.request;
  if (req?.case === 'track' || (!req?.case && egressInfo.track)) {
    const trackId = (req?.case === 'track' ? req.value?.trackId : egressInfo.track?.trackId)?.trim() || undefined;
    return {
      EgressType: 'track',
      RecordingMode: 'PerTrack',
      ...(trackId ? { TrackID: trackId } : {}),
    };
  }
  if (req?.case === 'trackComposite' || (!req?.case && egressInfo.trackComposite)) {
    const val = req?.case === 'trackComposite' ? req.value : egressInfo.trackComposite;
    const trackId = (val?.audioTrackId || val?.videoTrackId)?.trim() || undefined;
    return {
      EgressType: 'track_composite',
      RecordingMode: 'PerTrack',
      ...(trackId ? { TrackID: trackId } : {}),
    };
  }
  if (req?.case === 'roomComposite' || (!req?.case && egressInfo.roomComposite)) {
    const audioOnly = req?.case === 'roomComposite' ? req.value?.audioOnly === true : egressInfo.roomComposite?.audioOnly === true;
    return {
      EgressType: 'room_composite',
      RecordingMode: audioOnly ? 'AudioOnly' : 'Composite',
    };
  }
  if (req?.case === 'participant' || (!req?.case && egressInfo.participant)) {
    return { EgressType: 'participant' };
  }
  if (req?.case === 'web' || (!req?.case && egressInfo.web)) {
    return { EgressType: 'web' };
  }
  if (req?.case === 'replay' || (!req?.case && egressInfo.replay)) {
    return { EgressType: 'replay' };
  }
  return {};
}

function extractEgressInfo(egressInfo: WebhookEgressPayloadLike | undefined, fallbackRoomName: string): WebhookEgressInfo | undefined {
  if (!egressInfo?.egressId) {
    return undefined;
  }
  const primaryFile = egressInfo.fileResults?.[0] ?? egressInfo.file;
  const outputLocation = primaryFile?.location || primaryFile?.filename || undefined;
  const rawSize = primaryFile?.size != null ? Number(primaryFile.size) : undefined;
  const rawDurationNs = primaryFile?.duration != null ? Number(primaryFile.duration) : undefined;
  const status = Number(egressInfo.status ?? 0);
  const errorText = egressInfo.error ? String(egressInfo.error) : undefined;
  const isFailed =
    Boolean(errorText) ||
    status === EgressStatus.EGRESS_FAILED ||
    status === EgressStatus.EGRESS_ABORTED ||
    status === EgressStatus.EGRESS_LIMIT_REACHED;
  const isCompleted = !isFailed && status === EgressStatus.EGRESS_COMPLETE;
  const requestKind = extractEgressRequestKind(egressInfo);

  return {
    EgressID: egressInfo.egressId,
    RoomName: egressInfo.roomName ?? fallbackRoomName,
    Status: status,
    IsCompleted: isCompleted,
    IsFailed: isFailed,
    ...requestKind,
    ...(outputLocation ? { OutputLocation: outputLocation } : {}),
    ...(rawSize !== undefined && Number.isFinite(rawSize) ? { OutputSizeBytes: rawSize } : {}),
    ...(rawDurationNs !== undefined && Number.isFinite(rawDurationNs)
      ? { OutputDurationMs: Math.round(rawDurationNs / NANOSECONDS_PER_MILLISECOND) }
      : {}),
    ...(errorText ? { Error: errorText } : {}),
  };
}

/** Verifies and parses LiveKit webhooks. */
export class LiveKitWebhookParser {
  private readonly receiver: WebhookReceiverLike;

  /**
   * @param config Explicit credentials; omitted fields fall back to the `LIVEKIT_*` environment variables.
   * @param receiver Injectable receiver (tests); defaults to the SDK's `WebhookReceiver`.
   * @throws {Error} when no receiver is injected and the API key and secret are not configured.
   */
  constructor(config?: Partial<LiveKitServerConfig>, receiver?: WebhookReceiverLike) {
    if (receiver) {
      this.receiver = receiver;
      return;
    }
    const apiKey = config?.ApiKey ?? process.env.LIVEKIT_API_KEY ?? '';
    const apiSecret = config?.ApiSecret ?? process.env.LIVEKIT_API_SECRET ?? '';
    if (!new LiveKitTokenService(config).IsConfigured) {
      throw new Error('LiveKit webhooks cannot be verified: LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are not all set.');
    }
    this.receiver = new WebhookReceiver(apiKey, apiSecret);
  }

  /**
   * Verifies the request's signature and returns the event.
   *
   * One event is also acted on here, because every LiveKit webhook MJ receives passes through this method: on a
   * verified `room_finished` both the room's {@link RoomAudioPlayer} playbacks (hold music) and its active
   * {@link LiveKitAgentRoomCoordinator} agent sessions are stopped via `BridgeDisconnectReason = 'HostEnded'`,
   * so no bot outlives its room. That cleanup runs in the background and never throws.
   *
   * @param body The raw request body (the signature covers the exact bytes, so do not re-serialise parsed JSON).
   * @param authHeader The request's `Authorization` header.
   * @throws {Error} when the signature is missing or does not verify.
   */
  public async Parse(body: string, authHeader?: string): Promise<LiveKitRoomWebhookEvent> {
    const event = await this.receiver.receive(body, authHeader);
    const participant = event.participant;
    const isSip = participant?.kind === LIVEKIT_PARTICIPANT_KIND_SIP;
    const attributes = participant?.attributes ?? {};
    const roomName = event.room?.name ?? event.egressInfo?.roomName ?? '';
    if (event.event === 'room_finished' && roomName) {
      void RoomAudioPlayer.Instance.StopAllInRoom(roomName);
      void LiveKitAgentRoomCoordinator.Instance.HandleRoomClosed(roomName, 'HostEnded');
    }
    const egress = extractEgressInfo(event.egressInfo, roomName);
    return {
      ...(event.id ? { EventID: event.id } : {}),
      Event: event.event,
      RoomName: roomName,
      ParticipantIdentity: participant?.identity ?? '',
      IsSipParticipant: isSip,
      CallerNumber: isSip ? (attributes[LIVEKIT_SIP_ATTRIBUTES.CallerNumber] ?? attributes['sipPhoneNumber']) : undefined,
      DialedNumber: isSip ? (attributes[LIVEKIT_SIP_ATTRIBUTES.DialedNumber] ?? attributes['sipTrunkPhoneNumber']) : undefined,
      SipCallID: isSip ? (attributes[LIVEKIT_SIP_ATTRIBUTES.CallID] ?? attributes['sipCallId']) : undefined,
      ...(egress ? { Egress: egress } : {}),
    };
  }
}
