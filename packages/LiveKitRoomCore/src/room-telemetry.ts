/**
 * Room-level protocol telemetry for `@memberjunction/livekit-room-core`.
 * Tracks per-topic data/stream/error counters and per-method RPC latency & outcome metrics.
 */

/** Default bucket key when a data packet or text/byte stream is sent or received without a topic. */
export const DEFAULT_TELEMETRY_TOPIC = '(default)';

/** Counters accumulated for a single LiveKit topic (`mj.chat`, `mj.whiteboard`, `(default)`, etc.). */
export interface LiveKitTopicTelemetryCounts {
  /** Number of outbound `SendData` packets sent on this topic. */
  DataSentCount: number;
  /** Number of inbound `DataReceived` packets processed on this topic. */
  DataReceivedCount: number;
  /** Number of outbound `SendText` / `StreamText` sends completed on this topic. */
  TextSentCount: number;
  /** Number of inbound text streams completed on this topic. */
  TextStreamReceivedCount: number;
  /** Number of outbound `SendFile` uploads completed on this topic. */
  FileSentCount: number;
  /** Number of inbound byte streams completed on this topic. */
  ByteStreamReceivedCount: number;
  /** Cumulative payload bytes transmitted across data, text, and file channels on this topic. */
  BytesSent: number;
  /** Cumulative payload bytes received across data, text, and byte streams on this topic. */
  BytesReceived: number;
  /** Number of failed outbound sends on this topic. */
  SendErrorCount: number;
}

/** Counters accumulated for a single LiveKit RPC method name. */
export interface LiveKitRpcMethodTelemetryCounts {
  /** Total completed or failed RPC invocations observed for this method. */
  CallCount: number;
  /** Invocations that resolved normally. */
  SuccessCount: number;
  /** Invocations that rejected with a non-timeout error. */
  ErrorCount: number;
  /** Invocations that timed out waiting for a response. */
  TimeoutCount: number;
  /** Cumulative elapsed duration in milliseconds across all invocations. */
  TotalDurationMs: number;
  /** Maximum observed invocation duration in milliseconds. */
  MaxDurationMs: number;
}

/** Point-in-time cloned telemetry snapshot for a room controller session. */
export interface LiveKitRoomTelemetrySnapshot {
  /** Epoch timestamp when the snapshot was captured. */
  CapturedAt: number;
  /** Successful room connections counted by the tracker. */
  ConnectedCount: number;
  /** Disconnections counted by the tracker. */
  DisconnectedCount: number;
  /** Reconnecting transitions counted by the tracker. */
  ReconnectCount: number;
  /** Per-topic send/receive/byte/error counters keyed by topic string. */
  Topics: Record<string, LiveKitTopicTelemetryCounts>;
  /** Per-method RPC outcome and duration counters keyed by RPC method name. */
  RpcMethods: Record<string, LiveKitRpcMethodTelemetryCounts>;
}

function emptyTopicCounts(): LiveKitTopicTelemetryCounts {
  return {
    DataSentCount: 0,
    DataReceivedCount: 0,
    TextSentCount: 0,
    TextStreamReceivedCount: 0,
    FileSentCount: 0,
    ByteStreamReceivedCount: 0,
    BytesSent: 0,
    BytesReceived: 0,
    SendErrorCount: 0,
  };
}

function emptyRpcCounts(): LiveKitRpcMethodTelemetryCounts {
  return {
    CallCount: 0,
    SuccessCount: 0,
    ErrorCount: 0,
    TimeoutCount: 0,
    TotalDurationMs: 0,
    MaxDurationMs: 0,
  };
}

function normalizeTopicKey(topic: string | undefined): string {
  const trimmed = topic?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_TELEMETRY_TOPIC;
}

/**
 * In-memory, synchronous telemetry tracker owned by LiveKit room controllers.
 * Callers inspect counters via {@link GetSnapshot}, which returns an immutable deep copy.
 */
export class LiveKitRoomTelemetryTracker {
  private connectedCount = 0;
  private disconnectedCount = 0;
  private reconnectCount = 0;
  private readonly topics = new Map<string, LiveKitTopicTelemetryCounts>();
  private readonly rpcMethods = new Map<string, LiveKitRpcMethodTelemetryCounts>();

  /** Increments the connection counter. */
  public RecordConnected(): void {
    this.connectedCount += 1;
  }

  /** Increments the disconnection counter. */
  public RecordDisconnected(): void {
    this.disconnectedCount += 1;
  }

  /** Increments the reconnect counter. */
  public RecordReconnecting(): void {
    this.reconnectCount += 1;
  }

  /** Records an outbound `SendData` transmission. */
  public RecordDataSent(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.DataSentCount += 1;
    entry.BytesSent += Math.max(0, byteLength);
  }

  /** Records an inbound `DataReceived` packet. */
  public RecordDataReceived(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.DataReceivedCount += 1;
    entry.BytesReceived += Math.max(0, byteLength);
  }

  /** Records an outbound text transmission (`SendText` or `StreamText`). */
  public RecordTextSent(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.TextSentCount += 1;
    entry.BytesSent += Math.max(0, byteLength);
  }

  /** Records a completed inbound text stream. */
  public RecordTextStreamReceived(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.TextStreamReceivedCount += 1;
    entry.BytesReceived += Math.max(0, byteLength);
  }

  /** Records an outbound file upload via `SendFile`. */
  public RecordFileSent(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.FileSentCount += 1;
    entry.BytesSent += Math.max(0, byteLength);
  }

  /** Records a completed inbound byte stream. */
  public RecordByteStreamReceived(topic: string | undefined, byteLength: number): void {
    const entry = this.getOrCreateTopic(topic);
    entry.ByteStreamReceivedCount += 1;
    entry.BytesReceived += Math.max(0, byteLength);
  }

  /** Records a send error across data, text, or file operations for a topic. */
  public RecordSendError(topic: string | undefined): void {
    const entry = this.getOrCreateTopic(topic);
    entry.SendErrorCount += 1;
  }

  /** Records an RPC call outcome and elapsed latency for telemetry inspection. */
  public RecordRpcCall(method: string, outcome: 'success' | 'error' | 'timeout', durationMs: number): void {
    const key = method.trim() || '(unknown)';
    let entry = this.rpcMethods.get(key);
    if (!entry) {
      entry = emptyRpcCounts();
      this.rpcMethods.set(key, entry);
    }
    const clampedDuration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    entry.CallCount += 1;
    entry.TotalDurationMs += clampedDuration;
    if (clampedDuration > entry.MaxDurationMs) {
      entry.MaxDurationMs = clampedDuration;
    }
    if (outcome === 'success') {
      entry.SuccessCount += 1;
    } else if (outcome === 'timeout') {
      entry.TimeoutCount += 1;
    } else {
      entry.ErrorCount += 1;
    }
  }

  /** Returns a deep-cloned telemetry snapshot safe against external mutation. */
  public GetSnapshot(): LiveKitRoomTelemetrySnapshot {
    const topics: Record<string, LiveKitTopicTelemetryCounts> = {};
    for (const [key, value] of this.topics) {
      topics[key] = { ...value };
    }
    const rpcMethods: Record<string, LiveKitRpcMethodTelemetryCounts> = {};
    for (const [key, value] of this.rpcMethods) {
      rpcMethods[key] = { ...value };
    }
    return {
      CapturedAt: Date.now(),
      ConnectedCount: this.connectedCount,
      DisconnectedCount: this.disconnectedCount,
      ReconnectCount: this.reconnectCount,
      Topics: topics,
      RpcMethods: rpcMethods,
    };
  }

  /** Clears all connection, topic, and RPC counters. */
  public Reset(): void {
    this.connectedCount = 0;
    this.disconnectedCount = 0;
    this.reconnectCount = 0;
    this.topics.clear();
    this.rpcMethods.clear();
  }

  private getOrCreateTopic(topic: string | undefined): LiveKitTopicTelemetryCounts {
    const key = normalizeTopicKey(topic);
    let entry = this.topics.get(key);
    if (!entry) {
      entry = emptyTopicCounts();
      this.topics.set(key, entry);
    }
    return entry;
  }
}
