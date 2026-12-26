/**
 * Pure L0 2.0-second debounced batch-save engine (`ConnectedAccountBindingsBatcher`).
 *
 * Key guarantees:
 * - Immediate optimistic draft updates in memory with zero per-click network spam.
 * - Any edit resets the 2,000ms debounce timer and emits 100ms countdown ticks for the sticky footer pill.
 * - `FlushNow()` serializes concurrent callers cleanly (zero duplicate commits!).
 * - `FlushAllPending()` drains follow-up edits made mid-save before closing a drawer.
 * - Baseline epoch guard ensures a forced `SyncBaseline` (switching account/agent) discards any stale
 *   in-flight commit result so it can NEVER overwrite or delete another account/agent's bindings.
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
/** Safety ceiling on sequential drain iterations in `FlushAllPending` to prevent unbounded loops. */
const MAX_FLUSH_DRAIN_ROUNDS = 10; // Caps sequential mid-save edit drain loops during close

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
  HasInvalidScopes?: boolean;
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
    HasInvalidScopes: Boolean(entry.HasInvalidScopes),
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
 * `committed` into `draft`, along with exact granular `DeltaCount` and `ScopesChanged` per record.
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
          ScopesChanged: true,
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
        ScopesChanged: true,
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
        ScopesChanged: false,
        DeltaCount: 1,
      });
      continue;
    }

    if (prev.IsBound && next.IsBound) {
      const enabledChanged = prev.IsEnabled !== next.IsEnabled ? 1 : 0;
      const invalidRepaired = Boolean(prev.HasInvalidScopes) && !next.HasInvalidScopes;
      const scopeDelta = invalidRepaired
        ? Math.max(1, CountScopeDelta(prev.AllowedScopes, next.AllowedScopes, next.AvailableScopes))
        : Boolean(prev.HasInvalidScopes) && Boolean(next.HasInvalidScopes)
          ? 0
          : CountScopeDelta(prev.AllowedScopes, next.AllowedScopes, next.AvailableScopes);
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
          ScopesChanged: scopeDelta > 0 || invalidRepaired,
          DeltaCount: totalDelta,
        });
      }
    }
  }

  return operations;
}

/** Error payload emitted when background edits from a previous account/agent fail to commit after switching. */
export interface OrphanedCommitErrorInfo {
  ErrorMessage: string;
  Operations: readonly BindingChangeOperation[];
}

/**
 * Safely flushes pending operations belonging to a previous account/agent after a host-driven switch.
 * - Never chains `extraOps` onto a failed in-flight commit.
 * - Catches all async rejections (zero unhandled promise rejections).
 * - Reports any failure via `onError` with the affected operations.
 */
export function DispatchOrphanedBatchCommit(params: {
  CommitFn: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  InFlightPromise: Promise<boolean> | null;
  AllPendingOperations: readonly BindingChangeOperation[];
  ExtraOperations: readonly BindingChangeOperation[];
  OnError?: (info: OrphanedCommitErrorInfo) => void;
}): Promise<void> {
  const { CommitFn, InFlightPromise, AllPendingOperations, ExtraOperations, OnError } = params;
  const runFollowUp = async (ops: readonly BindingChangeOperation[]): Promise<void> => {
    if (ops.length === 0) {
      return;
    }
    try {
      const raw = await CommitFn(ops);
      const res: BatchCommitResult = raw ?? { Success: true };
      if (!res.Success) {
        OnError?.({
          ErrorMessage: res.ErrorMessage?.trim() || 'Failed to save previous binding changes.',
          Operations: ops,
        });
      }
    } catch (error) {
      OnError?.({
        ErrorMessage: error instanceof Error ? error.message : String(error),
        Operations: ops,
      });
    }
  };

  if (InFlightPromise) {
    return InFlightPromise.then(
      async (priorOk) => {
        if (!priorOk) {
          OnError?.({
            ErrorMessage: 'Previous binding changes could not be saved before switching.',
            Operations: AllPendingOperations,
          });
          return;
        }
        await runFollowUp(ExtraOperations);
      },
      (error) => {
        OnError?.({
          ErrorMessage: error instanceof Error ? error.message : String(error),
          Operations: AllPendingOperations,
        });
      },
    );
  }

  return runFollowUp(ExtraOperations);
}

/**
 * Framework-agnostic 2.0s debounced batch-save state machine shared by the
 * Access & Bindings drawer and the Agent Connected Accounts panel.
 */
export class ConnectedAccountBindingsBatcher {
  private debounceMs: number;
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
  private baselineEpoch = 0;
  private inFlightKeys = new Set<string>();
  private inFlightDraftSnapshot: Map<string, BatchableBindingEntry> | null = null;
  private debounceHandle: ReturnType<typeof setTimeout> | null = null;
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private activeFlushPromise: Promise<boolean> | null = null;
  private activeFlushEpoch: number | null = null;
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

  /** Updates the debounce window (ms) for subsequent edits. */
  public SetDebounceMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.debounceMs = ms;
    }
  }

  /** Returns the current committed baseline entry for `key`, if registered. */
  public GetCommittedEntry(key: string): BatchableBindingEntry | undefined {
    return this.committed.get(key);
  }

  /** Returns the current draft entry for `key`, if registered. */
  public GetDraftEntry(key: string): BatchableBindingEntry | undefined {
    return this.draft.get(key);
  }

  /** Returns a read-only view of all current draft entries. */
  public GetDraftMap(): ReadonlyMap<string, BatchableBindingEntry> {
    return this.draft;
  }

  /** Returns `true` while a commit for the CURRENT baseline epoch is actively in flight. */
  public IsSaving(): boolean {
    return (
      (this.activeFlushPromise !== null || this.status === 'saving') &&
      this.activeFlushEpoch === this.baselineEpoch
    );
  }

  /** Returns `true` when `UndoPending()` can safely revert unsaved edits for the current epoch. */
  public CanUndo(): boolean {
    return !this.IsSaving();
  }

  /**
   * Returns the active commit promise ONLY when it belongs to the CURRENT baseline epoch,
   * so switching accounts/agents never couples a new entity to an older entity's failing save.
   */
  public GetActiveFlushPromise(): Promise<boolean> | null {
    return this.IsSaving() ? this.activeFlushPromise : null;
  }

  /**
   * Returns only the pending operations beyond any commit currently in flight.
   * When no commit is in flight, equivalent to {@link GetPendingOperations}.
   */
  public GetPendingOperationsBeyondInFlight(): BindingChangeOperation[] {
    return ComputeBindingDiffOperations(this.inFlightDraftSnapshot ?? this.committed, this.draft);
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
   * Concurrent callers serialize through `while (this.activeFlushPromise)` so the same diff
   * is NEVER submitted twice.
   */
  public async FlushNow(): Promise<boolean> {
    while (this.activeFlushPromise) {
      const waitedEpoch = this.activeFlushEpoch;
      const priorOk = await this.activeFlushPromise;
      // Only abort early if the failed commit belongs to the CURRENT epoch; a stale-epoch
      // failure/rejection from a previous account/agent must never block the new entity's flush.
      if (!priorOk && waitedEpoch === this.baselineEpoch) {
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

    const commitEpoch = this.baselineEpoch;
    this.activeFlushEpoch = commitEpoch;
    const commitPromise = this.executeCommit(opsToCommit, commitEpoch);
    this.activeFlushPromise = commitPromise;
    try {
      return await commitPromise;
    } finally {
      if (this.activeFlushPromise === commitPromise) {
        this.activeFlushPromise = null;
        this.activeFlushEpoch = null;
      }
    }
  }

  /**
   * Drains both any in-flight save AND any follow-up edits made while that save was running.
   * Used by drawer close / account switch so mid-save edits are never dropped.
   */
  public async FlushAllPending(): Promise<boolean> {
    for (let round = 0; round < MAX_FLUSH_DRAIN_ROUNDS; round += 1) {
      if (!this.IsSaving() && this.GetPendingOperations().length === 0) {
        return true;
      }
      const ok = await this.FlushNow();
      if (!ok) {
        return false;
      }
    }
    if (this.GetPendingOperations().length > 0 || this.IsSaving()) {
      this.status = 'error';
      this.remainingMs = 0;
      this.errorMessage = 'Could not finish saving all pending changes. Please retry.';
      this.emitStatus();
      return false;
    }
    return true;
  }

  /**
   * Reverts all unsaved draft changes back to the last committed snapshot and clears errors.
   * No-op only when a commit for the CURRENT epoch is actively in flight.
   */
  public UndoPending(): BatcherStatusSnapshot {
    if (!this.CanUndo()) {
      return this.GetSnapshot();
    }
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
   * - When `forceResetDraft` is `true` (account/agent switch), increments `baselineEpoch` so any
   *   in-flight commit for the previous entity discards its completion without touching new state.
   * - When `forceResetDraft` is `false` and edits are pending or saving, refreshes untouched entries
   *   and prunes removed untouched keys without clobbering dirty or in-flight entries.
   */
  public SyncBaseline(entries: readonly BatchableBindingEntry[], forceResetDraft = false): void {
    const nextCommitted = entriesToMap(entries);
    if (forceResetDraft) {
      this.baselineEpoch += 1;
      this.inFlightKeys.clear();
      this.inFlightDraftSnapshot = null;
      this.clearTimers();
      this.committed = nextCommitted;
      this.draft = cloneEntryMap(nextCommitted);
      this.status = 'saved';
      this.remainingMs = 0;
      this.errorMessage = null;
      this.emitStatus();
      return;
    }

    if (
      this.status === 'saved' &&
      !this.IsSaving() &&
      this.GetPendingOperations().length === 0
    ) {
      const hadError = this.errorMessage !== null;
      this.clearTimers();
      this.committed = nextCommitted;
      this.draft = cloneEntryMap(nextCommitted);
      this.status = 'saved';
      this.remainingMs = 0;
      this.errorMessage = null;
      if (hadError) {
        this.emitStatus();
      }
      return;
    }

    const previousCommitted = this.committed;
    const pendingOpsBeforeSync = this.GetPendingOperations();
    const dirtyKeys = new Set(pendingOpsBeforeSync.map((op) => op.Key));
    const pendingUnbindKeys = new Set(
      pendingOpsBeforeSync.filter((op) => op.Action === 'unbind').map((op) => op.Key),
    );
    const protectedKeys = new Set<string>([...dirtyKeys, ...this.inFlightKeys]);

    this.committed = nextCommitted;
    // Preserve committed entries for pending unbinds if a refreshed target list omits them transiently.
    for (const unbindKey of pendingUnbindKeys) {
      if (!this.committed.has(unbindKey)) {
        const prevEntry = previousCommitted.get(unbindKey);
        if (prevEntry) {
          this.committed.set(unbindKey, cloneEntry(prevEntry));
        }
      }
    }

    for (const [key, entry] of nextCommitted) {
      if (!protectedKeys.has(key)) {
        this.draft.set(key, cloneEntry(entry));
      } else {
        const currentDraft = this.draft.get(key);
        if (currentDraft) {
          currentDraft.AvailableScopes = entry.AvailableScopes;
          // Propagate newly discovered server BindingId into protected draft entries.
          if (currentDraft.BindingId === null && entry.BindingId !== null) {
            currentDraft.BindingId = entry.BindingId;
          }
        }
      }
    }

    // Prune non-dirty keys that were removed from baseline so they never turn into phantom binds.
    for (const existingKey of Array.from(this.draft.keys())) {
      if (!this.committed.has(existingKey) && !protectedKeys.has(existingKey)) {
        this.draft.delete(existingKey);
      }
    }

    // Recalculate status when refreshed baseline resolves all remaining pending edits,
    // without restarting an already-running debounce countdown or emitting redundant events on host re-renders.
    const prevPendingChanges = pendingOpsBeforeSync.reduce((s, o) => s + o.DeltaCount, 0);
    if (!this.IsSaving()) {
      const remaining = this.GetPendingOperations();
      if (remaining.length === 0) {
        this.clearTimers();
        this.status = 'saved';
        this.remainingMs = 0;
        this.errorMessage = null;
        this.emitStatus();
        return;
      }
      if (this.status !== 'error' && (this.status === 'saved' || this.debounceHandle === null)) {
        this.reconcilePendingTimer();
        return;
      }
      const nextPendingChanges = remaining.reduce((s, o) => s + o.DeltaCount, 0);
      if (
        remaining.length !== pendingOpsBeforeSync.length ||
        nextPendingChanges !== prevPendingChanges
      ) {
        this.emitStatus();
      }
      return;
    }

    const remainingWhileSaving = this.GetPendingOperations();
    const nextWhileSavingChanges = remainingWhileSaving.reduce((s, o) => s + o.DeltaCount, 0);
    if (
      remainingWhileSaving.length !== pendingOpsBeforeSync.length ||
      nextWhileSavingChanges !== prevPendingChanges
    ) {
      this.emitStatus();
    }
  }

  /** Cancels active timers and stops emitting further status events. */
  public Destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  private async executeCommit(
    opsToCommit: readonly BindingChangeOperation[],
    commitEpoch: number,
  ): Promise<boolean> {
    const draftSnapshotAtCommit = cloneEntryMap(this.draft);
    const totalChangeCount = opsToCommit.reduce((sum, op) => sum + op.DeltaCount, 0);
    this.inFlightKeys = new Set(opsToCommit.map((op) => op.Key));
    this.inFlightDraftSnapshot = draftSnapshotAtCommit;

    this.status = 'saving';
    this.remainingMs = 0;
    this.errorMessage = null;
    this.emitStatus();

    try {
      const rawResult = await this.onCommit(opsToCommit);
      const result: BatchCommitResult = rawResult ?? { Success: true };
      if (commitEpoch !== this.baselineEpoch) {
        // Account or agent switched while this commit was in flight; do not mutate the new
        // baseline, and return the real success flag so chained callers never treat failures as ok.
        return Boolean(result.Success);
      }

      if (result.Success) {
        this.applyCommittedKeys(
          opsToCommit.map((op) => op.Key),
          draftSnapshotAtCommit,
          result.UpdatedBindingIds,
        );
        this.lastSavedChangeCount = totalChangeCount;
        this.batchesSavedCount += 1;
        this.errorMessage = null;
        this.inFlightKeys.clear();
        this.inFlightDraftSnapshot = null;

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

      if (result.CommittedOperationKeys && result.CommittedOperationKeys.length > 0) {
        this.applyCommittedKeys(
          result.CommittedOperationKeys,
          draftSnapshotAtCommit,
          result.UpdatedBindingIds,
        );
      }
      this.inFlightKeys.clear();
      this.inFlightDraftSnapshot = null;
      this.status = 'error';
      this.remainingMs = 0;
      this.errorMessage = result.ErrorMessage?.trim() || 'Failed to save binding changes.';
      this.emitStatus();
      return false;
    } catch (error) {
      if (commitEpoch !== this.baselineEpoch) {
        return false;
      }
      this.inFlightKeys.clear();
      this.inFlightDraftSnapshot = null;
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
      if (this.status !== 'saving') {
        this.status = 'saved';
        this.remainingMs = 0;
      }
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

    // Emit after timers are armed so re-entrant SyncBaseline calls inside OnStatusChange see active handles.
    this.emitStatus();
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
