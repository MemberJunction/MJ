/**
 * Pure chronological FIFO raise-hand queue helpers for `mj.handRaised`.
 */

/** A participant entry in the chronological FIFO raise-hand queue. */
export interface LiveKitRaisedHandEntry {
  /** Stable LiveKit participant identity. */
  Identity: string;
  /** Optional display name captured at raise time. */
  DisplayName?: string;
  /** Epoch-ms timestamp when the hand was raised (orders the queue strictly FIFO). */
  RaisedAt: number;
}

/** Wire payload exchanged over `mj.handRaised` data packets and text streams. */
export interface LiveKitHandRaiseMessage {
  /** Discriminator fixed to `'mj.handRaised'`. */
  Kind: 'mj.handRaised';
  /** Queue action requested by the sender. */
  Action: 'raise' | 'lower' | 'lower-all';
  /** Target participant identity (defaults to the sender for `'raise'`/`'lower'`). */
  TargetIdentity?: string;
  /** Explicit epoch-ms timestamp emitted when raising a hand. */
  RaisedAt?: number;
  /** Optional display name of the participant raising their hand. */
  DisplayName?: string;
}

/** Parses a JSON `mj.handRaised` wire payload, returning `null` if invalid. */
export function ParseHandRaiseMessage(text: string): LiveKitHandRaiseMessage | null {
  if (!text) {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Partial<LiveKitHandRaiseMessage>;
    if (!parsed || typeof parsed !== 'object' || parsed.Kind !== 'mj.handRaised') {
      return null;
    }
    if (parsed.Action !== 'raise' && parsed.Action !== 'lower' && parsed.Action !== 'lower-all') {
      return null;
    }
    return {
      Kind: 'mj.handRaised',
      Action: parsed.Action,
      TargetIdentity: typeof parsed.TargetIdentity === 'string' && parsed.TargetIdentity.trim().length > 0 ? parsed.TargetIdentity.trim() : undefined,
      RaisedAt: typeof parsed.RaisedAt === 'number' && Number.isFinite(parsed.RaisedAt) ? parsed.RaisedAt : undefined,
      DisplayName: typeof parsed.DisplayName === 'string' && parsed.DisplayName.trim().length > 0 ? parsed.DisplayName.trim() : undefined,
    };
  } catch {
    return null;
  }
}

/** Serializes a {@link LiveKitHandRaiseMessage} to canonical UTF-8 JSON. */
export function SerializeHandRaiseMessage(msg: Omit<LiveKitHandRaiseMessage, 'Kind'>): string {
  const payload: LiveKitHandRaiseMessage = {
    Kind: 'mj.handRaised',
    Action: msg.Action,
    ...(msg.TargetIdentity ? { TargetIdentity: msg.TargetIdentity } : {}),
    ...(typeof msg.RaisedAt === 'number' && Number.isFinite(msg.RaisedAt) ? { RaisedAt: msg.RaisedAt } : {}),
    ...(msg.DisplayName ? { DisplayName: msg.DisplayName } : {}),
  };
  return JSON.stringify(payload);
}

/** Sorts raised hands strictly in chronological FIFO order (earliest `RaisedAt` first, identity tie-break). */
export function SortRaisedHandsFIFO(entries: readonly LiveKitRaisedHandEntry[]): LiveKitRaisedHandEntry[] {
  return [...entries].sort((a, b) => {
    if (a.RaisedAt !== b.RaisedAt) {
      return a.RaisedAt - b.RaisedAt;
    }
    return a.Identity.localeCompare(b.Identity);
  });
}

/**
 * Applies a raise-hand message onto an immutable queue array and returns the sorted FIFO queue.
 *
 * Non-host participants may only raise or lower their own identity; `allowHostModeration` permits
 * lowering any target identity or executing `'lower-all'`.
 */
export function ApplyHandRaiseAction(
  queue: readonly LiveKitRaisedHandEntry[],
  action: LiveKitHandRaiseMessage,
  senderIdentity: string,
  senderDisplayName: string | undefined,
  allowHostModeration: boolean,
  nowMs: number = Date.now(),
): LiveKitRaisedHandEntry[] {
  if (action.Action === 'lower-all') {
    return allowHostModeration ? [] : [...queue];
  }

  const normalizedSender = senderIdentity.trim();
  const target = (action.TargetIdentity ?? normalizedSender).trim();
  if (!target) {
    return [...queue];
  }

  // Only host moderation may target another participant.
  if (target !== normalizedSender && !allowHostModeration) {
    return [...queue];
  }

  if (action.Action === 'lower') {
    return SortRaisedHandsFIFO(queue.filter((entry) => entry.Identity !== target));
  }

  // Action === 'raise': preserve initial RaisedAt if already queued so FIFO order cannot be reset by re-raising.
  const existing = queue.find((entry) => entry.Identity === target);
  if (existing) {
    if (action.DisplayName && action.DisplayName !== existing.DisplayName) {
      return SortRaisedHandsFIFO(
        queue.map((entry) => (entry.Identity === target ? { ...entry, DisplayName: action.DisplayName } : entry)),
      );
    }
    return SortRaisedHandsFIFO(queue);
  }

  const raisedAt = action.RaisedAt ?? nowMs;
  const displayName = action.DisplayName ?? (target === normalizedSender ? senderDisplayName : undefined);
  return SortRaisedHandsFIFO([
    ...queue,
    {
      Identity: target,
      ...(displayName ? { DisplayName: displayName } : {}),
      RaisedAt: raisedAt,
    },
  ]);
}
