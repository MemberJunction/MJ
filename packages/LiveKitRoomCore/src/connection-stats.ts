/**
 * @fileoverview Pure WebRTC `RTCStatsReport` aggregator for {@link LiveKitRoomController.GetConnectionStats}.
 * Extracts RTT, packet loss %, jitter, inbound/outbound bitrate, negotiated audio/video codecs, and
 * Direct vs. Relay ICE transport status without touching DOM or Angular APIs.
 *
 * @module @memberjunction/livekit-room-core
 */

import type { LiveKitConnectionStats, LiveKitIceTransportMode, LiveKitParticipantView } from './types';

/** Minimal structural shape of an individual RTC stats entry (mirrors WebRTC `RTCStats` dictionaries). */
export interface RtcStatsEntryLike {
  /** Stats record identifier. */
  id?: string;
  /** Stats record type (`'candidate-pair'`, `'local-candidate'`, `'remote-candidate'`, `'inbound-rtp'`, `'outbound-rtp'`, `'remote-inbound-rtp'`, `'codec'`). */
  type?: string;
  /** Current round-trip time in seconds (`candidate-pair`). */
  currentRoundTripTime?: number;
  /** Round-trip time in seconds (`remote-inbound-rtp`). */
  roundTripTime?: number;
  /** Whether a candidate pair is nominated by ICE. */
  nominated?: boolean;
  /** Whether a candidate pair is selected. */
  selected?: boolean;
  /** Candidate-pair state (`'succeeded'`, `'in-progress'`, `'failed'`, etc.). */
  state?: string;
  /** Referenced local ICE candidate ID (`candidate-pair`). */
  localCandidateId?: string;
  /** Referenced remote ICE candidate ID (`candidate-pair`). */
  remoteCandidateId?: string;
  /** ICE candidate type (`'host'`, `'srflx'`, `'prflx'`, `'relay'`). */
  candidateType?: string;
  /** Media kind (`'audio'` | `'video'`). */
  kind?: string;
  /** Media type alias on older implementations. */
  mediaType?: string;
  /** Referenced codec stats ID (`inbound-rtp` / `outbound-rtp`). */
  codecId?: string;
  /** Codec MIME type (`'audio/opus'`, `'video/VP8'`, etc.). */
  mimeType?: string;
  /** Total received payload bytes (`inbound-rtp`). */
  bytesReceived?: number;
  /** Total transmitted payload bytes (`outbound-rtp`). */
  bytesSent?: number;
  /** Total received RTP packets (`inbound-rtp`). */
  packetsReceived?: number;
  /** Total sent RTP packets (`outbound-rtp`). */
  packetsSent?: number;
  /** Total lost RTP packets (`inbound-rtp` or `remote-inbound-rtp`). */
  packetsLost?: number;
  /** Packet jitter in seconds (`inbound-rtp` or `remote-inbound-rtp`). */
  jitter?: number;
}

/** Minimal `RTCStatsReport` shape satisfied natively by browser `RTCStatsReport` and `Map<string, RtcStatsEntryLike>`. */
export interface RtcStatsReportLike {
  /** Iterates over all stats entries in the report. */
  forEach(callbackfn: (value: RtcStatsEntryLike) => void): void;
}

/** Point-in-time byte and packet counters retained between `GetConnectionStats()` samples for bitrate deltas. */
export interface LiveKitStatsSampleCursor {
  /** Epoch-ms timestamp of the sample. */
  TimestampMs: number;
  /** Cumulative inbound bytes across all reports at `TimestampMs`. */
  BytesReceived: number;
  /** Cumulative outbound bytes across all reports at `TimestampMs`. */
  BytesSent: number;
  /** Cumulative received packets at `TimestampMs`. */
  PacketsReceived: number;
  /** Cumulative lost packets at `TimestampMs`. */
  PacketsLost: number;
}

const MS_PER_SECOND = 1000; // Convert WebRTC seconds (RTT, jitter) to milliseconds
const BITS_PER_BYTE = 8; // Convert byte deltas to bits for kbps calculation
const BITS_PER_KILOBIT = 1000; // Divide bits/sec by 1000 for kbps
const PERCENT_SCALE = 100; // Convert fraction to 0..100 percentage

/**
 * Returns an empty/disconnected {@link LiveKitConnectionStats} snapshot when no peer connection is active.
 */
export function CreateEmptyConnectionStats(
  quality: LiveKitParticipantView['ConnectionQuality'] = 'unknown',
  capturedAt = Date.now(),
): LiveKitConnectionStats {
  return {
    CapturedAt: capturedAt,
    RttMs: null,
    PacketLossPercent: 0,
    JitterMs: null,
    InboundBitrateKbps: 0,
    OutboundBitrateKbps: 0,
    TotalBitrateKbps: 0,
    AudioCodec: null,
    VideoCodec: null,
    CodecSummary: '—',
    TransportMode: 'unknown',
    ConnectionQuality: quality,
  };
}

/**
 * Parses one or more WebRTC `RTCStatsReport` objects into a normalized {@link LiveKitConnectionStats}
 * snapshot plus an updated {@link LiveKitStatsSampleCursor} for delta bitrate/loss calculation.
 */
export function ParseRtcStatsReports(
  reports: ReadonlyArray<RtcStatsReportLike>,
  previousCursor?: LiveKitStatsSampleCursor,
  quality: LiveKitParticipantView['ConnectionQuality'] = 'unknown',
  nowMs = Date.now(),
): { Stats: LiveKitConnectionStats; Cursor: LiveKitStatsSampleCursor } {
  if (reports.length === 0) {
    return {
      Stats: CreateEmptyConnectionStats(quality, nowMs),
      Cursor: { TimestampMs: nowMs, BytesReceived: 0, BytesSent: 0, PacketsReceived: 0, PacketsLost: 0 },
    };
  }

  const state = collectStatsState(reports);
  const { inboundKbps, outboundKbps } = computeBitrates(state.BytesReceived, state.BytesSent, previousCursor, nowMs);
  const lossPct = computePacketLossPercent(state.PacketsReceived, state.PacketsLost, previousCursor);
  const codecSummary = formatCodecSummary(state.AudioCodec, state.VideoCodec);

  const stats: LiveKitConnectionStats = {
    CapturedAt: nowMs,
    RttMs: state.RttMs,
    PacketLossPercent: lossPct,
    JitterMs: state.JitterMs,
    InboundBitrateKbps: inboundKbps,
    OutboundBitrateKbps: outboundKbps,
    TotalBitrateKbps: inboundKbps + outboundKbps,
    AudioCodec: state.AudioCodec,
    VideoCodec: state.VideoCodec,
    CodecSummary: codecSummary,
    TransportMode: state.TransportMode,
    ...(state.LocalCandidateType ? { LocalCandidateType: state.LocalCandidateType } : {}),
    ...(state.RemoteCandidateType ? { RemoteCandidateType: state.RemoteCandidateType } : {}),
    ConnectionQuality: quality,
  };

  return {
    Stats: stats,
    Cursor: {
      TimestampMs: nowMs,
      BytesReceived: state.BytesReceived,
      BytesSent: state.BytesSent,
      PacketsReceived: state.PacketsReceived,
      PacketsLost: state.PacketsLost,
    },
  };
}

interface CollectedStatsState {
  RttMs: number | null;
  JitterMs: number | null;
  BytesReceived: number;
  BytesSent: number;
  PacketsReceived: number;
  PacketsLost: number;
  AudioCodec: string | null;
  VideoCodec: string | null;
  TransportMode: LiveKitIceTransportMode;
  LocalCandidateType?: string;
  RemoteCandidateType?: string;
}

function collectStatsState(reports: ReadonlyArray<RtcStatsReportLike>): CollectedStatsState {
  const codecs = new Map<string, string>();
  const localCandidates = new Map<string, string>();
  const remoteCandidates = new Map<string, string>();
  const pairs: RtcStatsEntryLike[] = [];

  let bytesReceived = 0;
  let bytesSent = 0;
  let packetsReceived = 0;
  let packetsLost = 0;
  let maxJitterMs: number | null = null;
  let fallbackRttMs: number | null = null;
  let audioCodec: string | null = null;
  let videoCodec: string | null = null;

  const rtpEntries: RtcStatsEntryLike[] = [];

  for (const report of reports) {
    report.forEach((entry) => {
      switch (entry.type) {
        case 'codec':
          if (entry.id && entry.mimeType) {
            codecs.set(entry.id, normalizeCodecMime(entry.mimeType));
          }
          break;
        case 'local-candidate':
          if (entry.id && entry.candidateType) {
            localCandidates.set(entry.id, entry.candidateType);
          }
          break;
        case 'remote-candidate':
          if (entry.id && entry.candidateType) {
            remoteCandidates.set(entry.id, entry.candidateType);
          }
          break;
        case 'candidate-pair':
          pairs.push(entry);
          break;
        case 'inbound-rtp':
        case 'outbound-rtp':
        case 'remote-inbound-rtp':
          rtpEntries.push(entry);
          break;
        default:
          break;
      }
    });
  }

  for (const entry of rtpEntries) {
    if (entry.type === 'inbound-rtp') {
      bytesReceived += entry.bytesReceived ?? 0;
      packetsReceived += entry.packetsReceived ?? 0;
      packetsLost += Math.max(0, entry.packetsLost ?? 0);
      maxJitterMs = maxNullable(maxJitterMs, toRoundedMs(entry.jitter));
      const codec = entry.codecId ? codecs.get(entry.codecId) : undefined;
      const kind = entry.kind ?? entry.mediaType;
      if (codec && kind === 'audio' && !audioCodec) {
        audioCodec = codec;
      } else if (codec && kind === 'video' && !videoCodec) {
        videoCodec = codec;
      }
    } else if (entry.type === 'outbound-rtp') {
      bytesSent += entry.bytesSent ?? 0;
      packetsSentFallbackCheck(entry);
      const codec = entry.codecId ? codecs.get(entry.codecId) : undefined;
      const kind = entry.kind ?? entry.mediaType;
      if (codec && kind === 'audio' && !audioCodec) {
        audioCodec = codec;
      } else if (codec && kind === 'video' && !videoCodec) {
        videoCodec = codec;
      }
    } else if (entry.type === 'remote-inbound-rtp') {
      if (entry.packetsLost != null && entry.packetsLost > 0 && packetsLost === 0) {
        packetsLost += entry.packetsLost;
      }
      fallbackRttMs = maxNullable(fallbackRttMs, toRoundedMs(entry.roundTripTime));
      maxJitterMs = maxNullable(maxJitterMs, toRoundedMs(entry.jitter));
    }
  }

  const activePair = selectActiveCandidatePair(pairs);
  const localType = activePair?.localCandidateId ? localCandidates.get(activePair.localCandidateId) : undefined;
  const remoteType = activePair?.remoteCandidateId ? remoteCandidates.get(activePair.remoteCandidateId) : undefined;
  const pairRttMs = toRoundedMs(activePair?.currentRoundTripTime);

  return {
    RttMs: pairRttMs ?? fallbackRttMs,
    JitterMs: maxJitterMs,
    BytesReceived: bytesReceived,
    BytesSent: bytesSent,
    PacketsReceived: packetsReceived,
    PacketsLost: packetsLost,
    AudioCodec: audioCodec,
    VideoCodec: videoCodec,
    TransportMode: resolveTransportMode(localType, remoteType),
    LocalCandidateType: localType,
    RemoteCandidateType: remoteType,
  };
}

function packetsSentFallbackCheck(_entry: RtcStatsEntryLike): void {
  // Outbound packet loss is surfaced on remote-inbound-rtp; no-op placeholder keeps switch exhaustive.
}

function selectActiveCandidatePair(pairs: ReadonlyArray<RtcStatsEntryLike>): RtcStatsEntryLike | undefined {
  return (
    pairs.find((p) => p.state === 'succeeded' && (p.nominated || p.selected)) ??
    pairs.find((p) => p.state === 'succeeded') ??
    pairs.find((p) => p.currentRoundTripTime != null)
  );
}

function resolveTransportMode(localType?: string, remoteType?: string): LiveKitIceTransportMode {
  if (!localType && !remoteType) {
    return 'unknown';
  }
  if (localType === 'relay' || remoteType === 'relay') {
    return 'relay';
  }
  return 'direct';
}

function computeBitrates(
  bytesReceived: number,
  bytesSent: number,
  previousCursor: LiveKitStatsSampleCursor | undefined,
  nowMs: number,
): { inboundKbps: number; outboundKbps: number } {
  if (!previousCursor || nowMs <= previousCursor.TimestampMs) {
    return { inboundKbps: 0, outboundKbps: 0 };
  }
  const elapsedSeconds = (nowMs - previousCursor.TimestampMs) / MS_PER_SECOND;
  const recvDelta = Math.max(0, bytesReceived - previousCursor.BytesReceived);
  const sentDelta = Math.max(0, bytesSent - previousCursor.BytesSent);
  return {
    inboundKbps: Math.round((recvDelta * BITS_PER_BYTE) / elapsedSeconds / BITS_PER_KILOBIT),
    outboundKbps: Math.round((sentDelta * BITS_PER_BYTE) / elapsedSeconds / BITS_PER_KILOBIT),
  };
}

function computePacketLossPercent(
  packetsReceived: number,
  packetsLost: number,
  previousCursor: LiveKitStatsSampleCursor | undefined,
): number {
  if (previousCursor) {
    const recvDelta = Math.max(0, packetsReceived - previousCursor.PacketsReceived);
    const lostDelta = Math.max(0, packetsLost - previousCursor.PacketsLost);
    const totalDelta = recvDelta + lostDelta;
    if (totalDelta > 0) {
      return roundOneDecimal((lostDelta / totalDelta) * PERCENT_SCALE);
    }
  }
  const total = packetsReceived + packetsLost;
  if (total <= 0) {
    return 0;
  }
  return roundOneDecimal((packetsLost / total) * PERCENT_SCALE);
}

function normalizeCodecMime(mimeType: string): string {
  const slashIndex = mimeType.indexOf('/');
  const raw = slashIndex >= 0 ? mimeType.slice(slashIndex + 1) : mimeType;
  return raw.trim().toLowerCase();
}

function formatCodecSummary(audioCodec: string | null, videoCodec: string | null): string {
  if (audioCodec && videoCodec) {
    return `${audioCodec} / ${videoCodec}`;
  }
  return audioCodec ?? videoCodec ?? '—';
}

function toRoundedMs(seconds: number | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return roundOneDecimal(seconds * MS_PER_SECOND);
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a == null) {
    return b;
  }
  if (b == null) {
    return a;
  }
  return Math.max(a, b);
}
