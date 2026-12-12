import { describe, it, expect } from 'vitest';
import { CreateEmptyConnectionStats, ParseRtcStatsReports, type RtcStatsEntryLike, type RtcStatsReportLike } from '../connection-stats';
import { LiveKitRoomController } from '../livekit-room-controller';
import { FakeLiveKitRoomSdk } from '../fake-livekit-room-sdk';

function makeStatsReport(entries: RtcStatsEntryLike[]): RtcStatsReportLike {
  const map = new Map<string, RtcStatsEntryLike>();
  entries.forEach((entry, index) => {
    map.set(entry.id ?? `entry-${index}`, entry);
  });
  return map;
}

describe('WebRTC Connection Stats & LiveKitRoomController.GetConnectionStats()', () => {
  it('returns clean empty stats when disconnected', async () => {
    const empty = CreateEmptyConnectionStats();
    expect(empty.RttMs).toBeNull();
    expect(empty.TransportMode).toBe('unknown');
    expect(empty.CodecSummary).toBe('—');

    const controller = new LiveKitRoomController({ RoomFactory: () => new FakeLiveKitRoomSdk() });
    const stats = await controller.GetConnectionStats();
    expect(stats.TransportMode).toBe('unknown');
    expect(stats.InboundBitrateKbps).toBe(0);
  });

  it('computes RTT, packet loss %, jitter, delta bitrates, codecs, and Direct ICE status', () => {
    const firstReport = makeStatsReport([
      { id: 'codec-a', type: 'codec', mimeType: 'audio/opus' },
      { id: 'codec-v', type: 'codec', mimeType: 'video/VP8' },
      { id: 'loc-1', type: 'local-candidate', candidateType: 'srflx' },
      { id: 'rem-1', type: 'remote-candidate', candidateType: 'host' },
      {
        id: 'pair-1',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'loc-1',
        remoteCandidateId: 'rem-1',
        currentRoundTripTime: 0.024,
      },
      {
        id: 'in-audio',
        type: 'inbound-rtp',
        kind: 'audio',
        codecId: 'codec-a',
        bytesReceived: 10_000,
        packetsReceived: 100,
        packetsLost: 0,
        jitter: 0.004,
      },
      {
        id: 'out-video',
        type: 'outbound-rtp',
        kind: 'video',
        codecId: 'codec-v',
        bytesSent: 50_000,
        packetsSent: 200,
      },
    ]);

    const sample1 = ParseRtcStatsReports([firstReport], undefined, 'excellent', 1000);
    expect(sample1.Stats.RttMs).toBe(24);
    expect(sample1.Stats.JitterMs).toBe(4);
    expect(sample1.Stats.PacketLossPercent).toBe(0);
    expect(sample1.Stats.AudioCodec).toBe('opus');
    expect(sample1.Stats.VideoCodec).toBe('vp8');
    expect(sample1.Stats.CodecSummary).toBe('opus / vp8');
    expect(sample1.Stats.TransportMode).toBe('direct');
    expect(sample1.Stats.ConnectionQuality).toBe('excellent');

    // Second sample 2 seconds later: +125,000 bytes inbound (500 kbps), +250,000 bytes outbound (1000 kbps), 5 lost of 100
    const secondReport = makeStatsReport([
      { id: 'codec-a', type: 'codec', mimeType: 'audio/opus' },
      { id: 'codec-v', type: 'codec', mimeType: 'video/VP8' },
      { id: 'loc-1', type: 'local-candidate', candidateType: 'srflx' },
      { id: 'rem-1', type: 'remote-candidate', candidateType: 'host' },
      {
        id: 'pair-1',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'loc-1',
        remoteCandidateId: 'rem-1',
        currentRoundTripTime: 0.03,
      },
      {
        id: 'in-audio',
        type: 'inbound-rtp',
        kind: 'audio',
        codecId: 'codec-a',
        bytesReceived: 135_000,
        packetsReceived: 195,
        packetsLost: 5,
        jitter: 0.0085,
      },
      {
        id: 'out-video',
        type: 'outbound-rtp',
        kind: 'video',
        codecId: 'codec-v',
        bytesSent: 300_000,
        packetsSent: 400,
      },
    ]);

    const sample2 = ParseRtcStatsReports([secondReport], sample1.Cursor, 'good', 3000);
    expect(sample2.Stats.RttMs).toBe(30);
    expect(sample2.Stats.JitterMs).toBe(8.5);
    expect(sample2.Stats.InboundBitrateKbps).toBe(500);
    expect(sample2.Stats.OutboundBitrateKbps).toBe(1000);
    expect(sample2.Stats.TotalBitrateKbps).toBe(1500);
    expect(sample2.Stats.PacketLossPercent).toBe(5);
    expect(sample2.Stats.TransportMode).toBe('direct');
  });

  it('reports Relay ICE status when either local or remote candidate is relay (TURN)', () => {
    const relayReport = makeStatsReport([
      { id: 'loc-relay', type: 'local-candidate', candidateType: 'relay' },
      { id: 'rem-host', type: 'remote-candidate', candidateType: 'host' },
      {
        id: 'pair-relay',
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        localCandidateId: 'loc-relay',
        remoteCandidateId: 'rem-host',
        currentRoundTripTime: 0.072,
      },
    ]);

    const parsed = ParseRtcStatsReports([relayReport], undefined, 'good', 5000);
    expect(parsed.Stats.TransportMode).toBe('relay');
    expect(parsed.Stats.LocalCandidateType).toBe('relay');
    expect(parsed.Stats.RttMs).toBe(72);
  });

  it('reads LiveKitRoomController.GetConnectionStats() from Room engine.pcManager stats', async () => {
    const fakeSdk = new FakeLiveKitRoomSdk('stats-room');
    const pubReport = makeStatsReport([
      { id: 'codec-opus', type: 'codec', mimeType: 'audio/opus' },
      { id: 'loc', type: 'local-candidate', candidateType: 'host' },
      { id: 'rem', type: 'remote-candidate', candidateType: 'host' },
      {
        id: 'pair',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        localCandidateId: 'loc',
        remoteCandidateId: 'rem',
        currentRoundTripTime: 0.018,
      },
      { id: 'out-a', type: 'outbound-rtp', kind: 'audio', codecId: 'codec-opus', bytesSent: 12_000, packetsSent: 50 },
    ]);

    Object.defineProperty(fakeSdk, 'engine', {
      value: {
        pcManager: {
          publisher: { getStats: async () => pubReport },
        },
      },
      configurable: true,
    });

    const controller = new LiveKitRoomController({ RoomFactory: () => fakeSdk });
    await controller.Connect('wss://livekit.test', 'token');
    const stats = await controller.GetConnectionStats();

    expect(stats.RttMs).toBe(18);
    expect(stats.CodecSummary).toBe('opus');
    expect(stats.TransportMode).toBe('direct');
  });
});
