import type { Subscribable, Unsubscribable } from 'rxjs';

/**
 * The minimal board surface {@link WhiteboardSyncCoordinator} needs — satisfied by `WhiteboardState` from
 * `@memberjunction/ng-whiteboard`, but declared structurally here so the coordinator stays pure (no
 * Angular / whiteboard import) and unit-testable with a fake board.
 */
export interface SyncableBoard {
  /** Serializes the board to a JSON snapshot. */
  ToJSON(): string;
  /** Rehydrates the board from a JSON snapshot in place. */
  LoadFromJSON(json: string): boolean;
  /** Emits whenever the board changes (the trigger to broadcast). */
  readonly Changed$: Subscribable<unknown>;
}

/**
 * Coordinates collaborative whiteboard sync over a transport (the LiveKit data channel): debounces local
 * change bursts into one outbound snapshot, and applies inbound snapshots while **suppressing the echo**
 * that the load itself would otherwise trigger. Pure and transport-agnostic — the surface component owns
 * the actual `SendData`/`dataReceived` wiring.
 */
export class WhiteboardSyncCoordinator {
  private sub: Unsubscribable | null = null;
  private applyingRemote = false;
  /** The debounce timer for the next outbound snapshot, while local changes are pending. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether local changes happened that no snapshot has carried yet. */
  private pending = false;

  /**
   * @param board The board to sync (e.g. a `WhiteboardState`).
   * @param debounceMs Debounce before broadcasting after local changes.
   * @param onSnapshot Invoked with a JSON snapshot to broadcast.
   */
  constructor(
    private readonly board: SyncableBoard,
    private readonly debounceMs: number,
    private readonly onSnapshot: (json: string) => void,
  ) {}

  /** Whether local edits are waiting for the debounce (not yet carried by a snapshot). */
  public get HasPendingChanges(): boolean {
    return this.pending;
  }

  /** Starts listening for local board changes and emitting debounced snapshots. */
  public Start(): void {
    if (this.sub) {
      return;
    }
    this.sub = this.board.Changed$.subscribe({
      next: () => {
        if (!this.applyingRemote) {
          this.schedule();
        }
      },
    });
  }

  /**
   * Emits the pending snapshot NOW (skipping the rest of the debounce) and returns it, or `null` when nothing is
   * pending. Call before leaving or tearing down so edits made inside the debounce window are never dropped.
   */
  public FlushPendingChanges(): string | null {
    if (!this.pending) {
      return null;
    }
    return this.emitNow();
  }

  /**
   * Applies a remote board snapshot, suppressing the echo the load triggers on {@link SyncableBoard.Changed$}.
   *
   * @param json The JSON snapshot from another participant.
   */
  public ApplyRemote(json: string): void {
    if (!json) {
      return;
    }
    this.applyingRemote = true;
    try {
      this.board.LoadFromJSON(json);
    } finally {
      // Release on the next microtask so the synchronous Changed$ emissions from the load are ignored.
      queueMicrotask(() => {
        this.applyingRemote = false;
      });
    }
  }

  /** Flushes any pending snapshot FIRST (so the last edits survive), then tears down subscriptions. */
  public Dispose(): void {
    this.FlushPendingChanges();
    this.clearTimer();
    this.sub?.unsubscribe();
    this.sub = null;
  }

  private schedule(): void {
    this.pending = true;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.emitNow();
    }, this.debounceMs);
  }

  private emitNow(): string {
    this.clearTimer();
    this.pending = false;
    const json = this.board.ToJSON();
    this.onSnapshot(json);
    return json;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
