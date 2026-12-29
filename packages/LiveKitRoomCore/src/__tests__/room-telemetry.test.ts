import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TELEMETRY_TOPIC, LiveKitRoomTelemetryTracker } from '../room-telemetry';

describe('LiveKitRoomTelemetryTracker', () => {
  it('tracks connection lifecycle transitions and per-topic send/receive/error counters', () => {
    const tracker = new LiveKitRoomTelemetryTracker();
    tracker.RecordConnected();
    tracker.RecordReconnecting();
    tracker.RecordConnected();
    tracker.RecordDisconnected();

    tracker.RecordDataSent('mj.chat', 12);
    tracker.RecordDataReceived('mj.chat', 20);
    tracker.RecordTextSent('mj.chat', 8);
    tracker.RecordTextStreamReceived('mj.chat', 15);
    tracker.RecordFileSent('mj.whiteboard', 512);
    tracker.RecordByteStreamReceived('mj.whiteboard', 256);
    tracker.RecordSendError('mj.whiteboard');
    tracker.RecordDataSent(undefined, 4);

    const snapshot = tracker.GetSnapshot();
    expect(snapshot.ConnectedCount).toBe(2);
    expect(snapshot.ReconnectCount).toBe(1);
    expect(snapshot.DisconnectedCount).toBe(1);
    expect(snapshot.Topics['mj.chat']).toEqual({
      DataSentCount: 1,
      DataReceivedCount: 1,
      TextSentCount: 1,
      TextStreamReceivedCount: 1,
      FileSentCount: 0,
      ByteStreamReceivedCount: 0,
      BytesSent: 20,
      BytesReceived: 35,
      SendErrorCount: 0,
    });
    expect(snapshot.Topics['mj.whiteboard']).toEqual({
      DataSentCount: 0,
      DataReceivedCount: 0,
      TextSentCount: 0,
      TextStreamReceivedCount: 0,
      FileSentCount: 1,
      ByteStreamReceivedCount: 1,
      BytesSent: 512,
      BytesReceived: 256,
      SendErrorCount: 1,
    });
    expect(snapshot.Topics[DEFAULT_TELEMETRY_TOPIC].DataSentCount).toBe(1);
  });

  it('tracks RPC success, error, timeout, max duration, returns cloned snapshots, and resets cleanly', () => {
    const tracker = new LiveKitRoomTelemetryTracker();
    tracker.RecordRpcCall('agent.mute', 'success', 12);
    tracker.RecordRpcCall('agent.mute', 'timeout', 250);
    tracker.RecordRpcCall('agent.mute', 'error', 45);

    const first = tracker.GetSnapshot();
    expect(first.RpcMethods['agent.mute']).toEqual({
      CallCount: 3,
      SuccessCount: 1,
      ErrorCount: 1,
      TimeoutCount: 1,
      TotalDurationMs: 307,
      MaxDurationMs: 250,
    });

    // Mutating the snapshot must not mutate internal state.
    first.RpcMethods['agent.mute'].CallCount = 999;
    expect(tracker.GetSnapshot().RpcMethods['agent.mute'].CallCount).toBe(3);

    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    expect(tracker.GetSnapshot().CapturedAt).toBe(1_700_000_000_000);
    vi.useRealTimers();

    tracker.Reset();
    const afterReset = tracker.GetSnapshot();
    expect(afterReset.ConnectedCount).toBe(0);
    expect(afterReset.Topics).toEqual({});
    expect(afterReset.RpcMethods).toEqual({});
  });
});
