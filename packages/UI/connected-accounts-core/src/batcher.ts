/**
 * Pure L0 2.0-second debounced batch-save engine (`ConnectedAccountBindingsBatcher`).
 *
 * Key guarantees:
 * - Immediate optimistic draft updates in memory with zero per-click network spam.
 * - Any edit resets the 2,000ms debounce timer and emits 100ms countdown ticks for the sticky footer pill.
 * - `FlushNow()` / timer expiry / drawer close commits ALL pending diffs in ONE batched async call.
 * - Edits arriving while an in-flight batch is saving are preserved and scheduled into a follow-up batch.
 * - Failed or partially failed saves keep unsaved edits intact, reconcile any succeeded subset cleanly,
 *   surface the error message, and allow `FlushNow()` (retry) or `UndoPending()` without data loss.
 */

import { CountScopeDelta } from './scopes.js';
import type {
  BatchCommitResult,
  BatchCommitStatus,
  BatcherStatusSnapshot,
  BindingChangeOperation,
  BindingTargetKind,
  ConnectedAccountScopeItem,
} from './types.js';

/** Default debounce window (ms) before automatically committing pending edits in one batch. */
export const DEFAULT_BINDINGS_DEBOUNCE_MS = 2000; // Matches approved 2.0s auto-save UX cadence
/** Default interval (ms) between live countdown UI ticks while edits are pending. */
export const DEFAULT_BINDINGS_TICK_INTERVAL_MS = 100; // Smooth 0.1s countdown display without excess churn

/** Single mutable binding record tracked inside {@link ConnectedAccountBindingsBatcher}. */
export interface BatchableBindingEntry {
  Key: string;
  Kind: BindingTargetKind;
  AccountId: string;
  TargetId: string;
  BindingId: string | null;
  IsBound: boolean;
  IsEnabled: boolean;
  AllowedScopes: readonly string[] | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
}

/** Injectable clock/timer hooks enabling deterministic fake-clock unit tests. */
export interface BatcherTimerAdapter {
  Now: () => number;
  SetTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  ClearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  SetInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  ClearInterval: (handle: ReturnType<typeof setInterval>) => void;
}

/** Configuration for {@link ConnectedAccountBindingsBatcher}. */
export interface ConnectedAccountBindingsBatcherOptions {
  InitialEntries: readonly BatchableBindingEntry[];
  DebounceMs?: number;
  TickIntervalMs?: number;
  Timers?: Partial<BatcherTimerAdapter>;
  OnCommit: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  OnStatusChange?: (snapshot: BatcherStatusSnapshot) => void;
  OnAfterCommit?: (info: {
    SavedChangeCount: number;
    OperationCount: number;
    Operations: readonly BindingChangeOperation[];
  }) => void;
}

const DEFAULT_TIMERS: BatcherTimerAdapter = {
  Now: () => Date.now(),
  SetTimeout: (fn, ms) => setTimeout(fn, ms),
  ClearTimeout: (handle) => clearTimeout(handle),
  SetInterval: (fn, ms) => setInterval(fn, ms),
  ClearInterval: (handle) => clearInterval(handle),
};

function cloneEntry(entry: BatchableBindingEntry): BatchableBindingEntry {
  return {
    Key: entry.Key,
    Kind: entry.Kind,
    AccountId: entry.AccountId,
    TargetId: entry.TargetId,
    BindingId: entry.BindingId,
    IsBound: entry.IsBound,
    IsEnabled: entry.IsEnabled,
    AllowedScopes: entry.AllowedScopes === null ? null : [...entry.AllowedScopes],
    AvailableScopes: entry.AvailableScopes,
  };
}

function cloneEntryMap(
  source: ReadonlyMap<string, BatchableBindingEntry>,
): Map<string, BatchableBindingEntry> {
  const copy = new Map<string, BatchableBindingEntry>();
  for (const [k, v] of source) {
    copy.set(k, cloneEntry(v));
  }
  return copy;
}

function entriesToMap(
  entries: readonly BatchableBindingEntry[],
): Map<string, BatchableBindingEntry> {
  const map = new Map<string, BatchableBindingEntry>();
  for (const entry of entries) {
    map.set(entry.Key, cloneEntry(entry));
  }
  return map;
}

/**
 * Computes the minimal list of {@link BindingChangeOperation}s required to transform
 * `committed` into `draft`, along with exact granular `DeltaCount` per record.
 */
export function ComputeBindingDiffOperations(
  committed: ReadonlyMap<string, BatchableBindingEntry>,
  draft: ReadonlyMap<string, BatchableBindingEntry>,
): BindingChangeOperation[] {
  const operations: BindingChangeOperation[] = [];

  for (const [key, next] of draft) {
    const prev = committed.get(key);
    if (!prev) {
      if (next.IsBound) {
        operations.push({
          Key: key,
          Action: 'bind',
          Kind: next.Kind,
          AccountId: next.AccountId,
          TargetId: next.TargetId,
          BindingId: next.BindingId,
          IsEnabled: next.IsEnabled,
          AllowedScopes: next.AllowedScopes === null ? null : [...next.AllowedScopes],
          DeltaCount: 1,
        });
      }
      continue;
    }

    if (!prev.IsBound && next.IsBound) {
      const scopeDelta =
        next.AllowedScopes === null
          ? 0
          : CountScopeDelta(null, next.AllowedScopes, next.AvailableScopes);
      operations.push({
        Key: key,
        Action: 'bind',
        Kind: next.Kind,
        AccountId: next.AccountId,
        TargetId: next.TargetId,
        BindingId: prev.BindingId ?? next.BindingId,
        IsEnabled: next.IsEnabled,
        AllowedScopes: next.AllowedScopes === null ? null : [...next.AllowedScopes],
        DeltaCount: 1 + scopeDelta,
      });
      continue;
    }

    if (prev.IsBound && !next.IsBound) {
      operations.push({
        Key: key,
        Action: 'unbind',
        Kind: next.Kind,
        AccountId: next.AccountId,
        TargetId: next.TargetId,
        BindingId: prev.BindingId,
        IsEnabled: false,
        AllowedScopes: null,
        DeltaCount: 1,
      });
      continue;
    }

    if (prev.IsBound && next.IsBound) {
      const enabledChanged = prev.IsEnabled !== next.IsEnabled ? 1 : 0;
      const scopeDelta = CountScopeDelta(
        prev.AllowedScopes,
        next.AllowedScopes,
        next.AvailableScopes,
      );
      const totalDelta = enabledChanged + scopeDelta;
      if (totalDelta > 0) {
        operations.push({
          Key: key,
          Action: 'update',
          Kind: next.Kind,
          AccountId: next.AccountId,
          TargetId: next.TargetId,
          BindingId: prev.BindingId ?? next.BindingId,
          IsEnabled: next.IsEnabled,
          AllowedScopes: next.AllowedScopes === null ? null : [...next.AllowedScopes],
          DeltaCount: totalDelta,
        });
      }
    }
  }

  return operations;
}

/**
 * Framework-agnostic 2.0s debounced batch-save state machine shared by the
 * Access & Bindings drawer and the Agent Connected Accounts panel.
 */
export class ConnectedAccountBindingsBatcher {
  private readonly debounceMs: number;
  private readonly tickIntervalMs: number;
  private readonly timers: BatcherTimerAdapter;
  private readonly onCommit: ConnectedAccountBindingsBatcherOptions['OnCommit'];
  private readonly onStatusChange?: ConnectedAccountBindingsBatcherOptions['OnStatusChange'];
  private readonly onAfterCommit?: ConnectedAccountBindingsBatcherOptions['OnAfterCommit'];

  private committed: Map<string, BatchableBindingEntry>;
  private draft: Map<string, BatchableBindingEntry>;
  private status: BatchCommitStatus = 'saved';
  private remainingMs = 0;
  private errorMessage: string | null = null;
  private lastSavedChangeCount = 0;
  private batchesSavedCount = 0;
  private debounceHandle: ReturnType<typeof setTimeout> | null = null;
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private activeFlushPromise: Promise<boolean> | null = null;
  private destroyed = false;

  constructor(options: ConnectedAccountBindingsBatcherOptions) {
    this.debounceMs = options.DebounceMs ?? DEFAULT_BINDINGS_DEBOUNCE_MS;
    this.tickIntervalMs = options.TickIntervalMs ?? DEFAULT_BINDINGS_TICK_INTERVAL_MS;
    this.timers = { ...DEFAULT_TIMERS, ...(options.Timers ?? {}) };
    this.onCommit = options.OnCommit;
    this.onStatusChange = options.OnStatusChange;
    this.onAfterCommit = options.OnAfterCommit;
    this.committed = entriesToMap(options.InitialEntries);
    this.draft = cloneEntryMap(this.committed);
  }

  /** Returns the current draft entry for `key`, if registered. */
  public GetDraftEntry(key: string): BatchableBindingEntry | undefined {
    return this.draft.get(key);
  }

  /** Returns a read-only view of all current draft entries. */
  public GetDraftMap(): ReadonlyMap<string, BatchableBindingEntry> {
    return this.draft;
  }

  /** Computes all pending record-level diff operations between committed baseline and draft. */
  public GetPendingOperations(): BindingChangeOperation[] {
    return ComputeBindingDiffOperations(this.committed, this.draft);
  }

  /** Returns the current observable status snapshot for footer/pill rendering. */
  public GetSnapshot(): BatcherStatusSnapshot {
    const ops = this.GetPendingOperations();
    const pendingChanges = ops.reduce((sum, op) => sum + op.DeltaCount, 0);
    return {
      Status: this.status,
      PendingChangeCount: pendingChanges,
      PendingOperationCount: ops.length,
      RemainingMs: this.remainingMs,
      DebounceMs: this.debounceMs,
      ErrorMessage: this.errorMessage,
      LastSavedChangeCount: this.lastSavedChangeCount,
      BatchesSavedCount: this.batchesSavedCount,
    };
  }

  /**
   * Applies an immediate in-memory draft mutation and starts/resets the 2.0s debounce countdown.
   * If the mutation reverts draft back to the committed baseline, clears timers and returns to `'saved'`.
   */
  public Mutate(mutator: (draft: Map<string, BatchableBindingEntry>) => void): BatcherStatusSnapshot {
    if (this.destroyed) {
      return this.GetSnapshot();
    }
    mutator(this.draft);
    this.errorMessage = null;
    this.reconcilePendingTimer();
    return this.GetSnapshot();
  }

  /**
   * Commits all pending changes immediately in one batched async call.
   * Safe to invoke from the debounce timer, "Save now", "Retry", drawer close, or unmount.
   */
  public async FlushNow(): Promise<boolean> {
    if (this.activeFlushPromise) {
      const priorOk = await this.activeFlushPromise;
      const remaining = this.GetPendingOperations();
      if (remaining.length === 0) {
        return priorOk;
      }
      if (!priorOk) {
        return false;
      }
    }

    this.clearTimers();
    const opsToCommit = this.GetPendingOperations();
    if (opsToCommit.length === 0) {
      this.status = 'saved';
      this.remainingMs = 0;
      this.errorMessage = null;
      this.emitStatus();
      return true;
    }

    const commitPromise = this.executeCommit(opsToCommit);
    this.activeFlushPromise = commitPromise;
    try {
      return await commitPromise;
    } finally {
      if (this.activeFlushPromise === commitPromise) {
        this.activeFlushPromise = null;
      }
    }
  }

  /** Reverts all unsaved draft changes back to the last committed snapshot and clears errors. */
  public UndoPending(): BatcherStatusSnapshot {
    this.clearTimers();
    this.draft = cloneEntryMap(this.committed);
    this.status = 'saved';
    this.remainingMs = 0;
    this.errorMessage = null;
    this.emitStatus();
    return this.GetSnapshot();
  }

  /**
   * Replaces the committed baseline from refreshed host data.
   * When there are no pending edits and no in-flight save, also updates the live draft cleanly.
   * When edits are pending, refreshes untouched entries without clobbering dirty entries.
   */
  public SyncBaseline(entries: readonly BatchableBindingEntry[], forceResetDraft = false): void {
    const nextCommitted = entriesToMap(entries);
    if (forceResetDraft || (this.status === 'saved' && this.GetPendingOperations().length === 0)) {
      this.clearTimers();
      this.committed = nextCommitted;
      this.draft = cloneEntryMap(nextCommitted);
      this.status = 'saved';
      this.remainingMs = 0;
      this.errorMessage = null;
      this.emitStatus();
      return;
    }

    const dirtyKeys = new Set(this.GetPendingOperations().map((op) => op.Key));
    this.committed = nextCommitted;
    for (const [key, entry] of nextCommitted) {
      if (!dirtyKeys.has(key)) {
        this.draft.set(key, cloneEntry(entry));
      } else {
        const currentDraft = this.draft.get(key);
        if (currentDraft) {
          currentDraft.AvailableScopes = entry.AvailableScopes;
        }
      }
    }
    this.emitStatus();
  }

  /** Cancels active timers and stops emitting further status events. */
  public Destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  private async executeCommit(opsToCommit: readonly BindingChangeOperation[]): Promise<boolean> {
    const draftSnapshotAtCommit = cloneEntryMap(this.draft);
    const totalChangeCount = opsToCommit.reduce((sum, op) => sum + op.DeltaCount, 0);

    this.status = 'saving';
    this.remainingMs = 0;
    this.errorMessage = null;
    this.emitStatus();

    try {
      const rawResult = await this.onCommit(opsToCommit);
      const result: BatchCommitResult = rawResult ?? { Success: true };

      if (result.Success) {
        this.applyCommittedKeys(
          opsToCommit.map((op) => op.Key),
          draftSnapshotAtCommit,
          result.UpdatedBindingIds,
        );
        this.lastSavedChangeCount = totalChangeCount;
        this.batchesSavedCount += 1;
        this.errorMessage = null;

        this.onAfterCommit?.({
          SavedChangeCount: totalChangeCount,
          OperationCount: opsToCommit.length,
          Operations: opsToCommit,
        });

        // Clear 'saving' before reconciling so any edits made mid-save transition cleanly to 'pending'.
        this.status = 'saved';
        if (!this.destroyed) {
          this.reconcilePendingTimer();
        }
        return true;
      }

      // Partial failure: advance ONLY the operations that actually succeeded so retry is idempotent.
      if (result.CommittedOperationKeys && result.CommittedOperationKeys.length > 0) {
        this.applyCommittedKeys(
          result.CommittedOperationKeys,
          draftSnapshotAtCommit,
          result.UpdatedBindingIds,
        );
      }
      this.status = 'error';
      this.remainingMs = 0;
      this.errorMessage = result.ErrorMessage?.trim() || 'Failed to save binding changes.';
      this.emitStatus();
      return false;
    } catch (error) {
      this.status = 'error';
      this.remainingMs = 0;
      this.errorMessage = error instanceof Error ? error.message : String(error);
      this.emitStatus();
      return false;
    }
  }

  private applyCommittedKeys(
    keys: readonly string[],
    draftSnapshot: ReadonlyMap<string, BatchableBindingEntry>,
    updatedBindingIds?: ReadonlyMap<string, string | null>,
  ): void {
    for (const key of keys) {
      const committedDraft = draftSnapshot.get(key);
      if (!committedDraft) {
        continue;
      }
      const nextBaseline = cloneEntry(committedDraft);
      if (updatedBindingIds && updatedBindingIds.has(key)) {
        nextBaseline.BindingId = updatedBindingIds.get(key) ?? null;
      } else if (!nextBaseline.IsBound) {
        nextBaseline.BindingId = null;
      }
      this.committed.set(key, nextBaseline);

      // Propagate newly persisted BindingId into live draft too (even if user edited mid-save).
      const liveDraft = this.draft.get(key);
      if (liveDraft && updatedBindingIds && updatedBindingIds.has(key)) {
        liveDraft.BindingId = updatedBindingIds.get(key) ?? null;
      } else if (liveDraft && !liveDraft.IsBound) {
        liveDraft.BindingId = null;
      }
    }
  }

  private reconcilePendingTimer(): void {
    this.clearTimers();
    const ops = this.GetPendingOperations();
    if (ops.length === 0) {
      this.status = 'saved';
      this.remainingMs = 0;
      this.emitStatus();
      return;
    }

    if (this.status === 'saving') {
      this.emitStatus();
      return;
    }

    this.status = 'pending';
    this.remainingMs = this.debounceMs;
    const deadline = this.timers.Now() + this.debounceMs;
    this.emitStatus();

    this.tickHandle = this.timers.SetInterval(() => {
      if (this.destroyed || this.status !== 'pending') {
        return;
      }
      this.remainingMs = Math.max(0, deadline - this.timers.Now());
      this.emitStatus();
    }, this.tickIntervalMs);

    this.debounceHandle = this.timers.SetTimeout(() => {
      if (!this.destroyed) {
        void this.FlushNow();
      }
    }, this.debounceMs);
  }

  private clearTimers(): void {
    if (this.debounceHandle !== null) {
      this.timers.ClearTimeout(this.debounceHandle);
      this.debounceHandle = null;
    }
    if (this.tickHandle !== null) {
      this.timers.ClearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private emitStatus(): void {
    if (!this.destroyed) {
      this.onStatusChange?.(this.GetSnapshot());
    }
  }
}
