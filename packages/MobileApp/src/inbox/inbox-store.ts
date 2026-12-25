/**
 * @fileoverview Shared reactive Unified Inbox store synchronizing `MobileInboxScreen`,
 * `MJInboxMobilePlugin`'s `UseInboxUnreadCount` tab badge, and `HomeScreen`'s KPI pulse strip.
 *
 * Manages the 10-second Undo grace timer inside the store so navigating away from Inbox does
 * not drop a pending Archive/Snooze commit, persists finalized triage actions via
 * {@link CommitInboxTriageActionToMJ}, and rolls back cleanly on persistence errors.
 */

import { useSyncExternalStore } from 'react';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import {
    CommitInboxTriageActionToMJ,
    LoadInboxThreadsFromMJ,
} from '@/data/services/inbox';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxUnreadCount,
    CreateInitialInboxState,
    INBOX_UNDO_WINDOW_MS,
    RollbackInboxTriageAction,
    SetInboxFilter,
    UndoInboxAction,
    type InboxFilter,
    type InboxTriageState,
    type InboxUndoAction,
} from '@/inbox/inbox-triage-state';

/** Signature for persisting a finalized inbox triage action. */
export type InboxTriageCommitHandler = (
    threadKey: string,
    kind: 'archive' | 'snooze',
) => Promise<void>;

/** Immutable snapshot published by {@link MobileInboxStore}. */
export interface MobileInboxStoreSnapshot {
    readonly State: InboxTriageState;
    readonly Loading: boolean;
    readonly Loaded: boolean;
    readonly Available: boolean;
    readonly Error: string | null;
}

type StoreListener = () => void;

function createInitialSnapshot(): MobileInboxStoreSnapshot {
    return {
        State: CreateInitialInboxState(),
        Loading: false,
        Loaded: false,
        Available: false,
        Error: null,
    };
}

/**
 * Process-wide reactive Unified Inbox store backed by `BaseSingleton`.
 */
export class MobileInboxStore extends BaseSingleton<MobileInboxStore> {
    private snapshot: MobileInboxStoreSnapshot = createInitialSnapshot();
    private readonly listeners = new Set<StoreListener>();
    private refreshSeq = 0;
    private commitTimer: ReturnType<typeof setTimeout> | null = null;
    private commitHandler: InboxTriageCommitHandler = (threadKey, kind) =>
        CommitInboxTriageActionToMJ(threadKey, kind);

    public constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): MobileInboxStore {
        return MobileInboxStore.getInstance<MobileInboxStore>();
    }

    /** Returns the current immutable store snapshot. */
    public GetSnapshot(): MobileInboxStoreSnapshot {
        return this.snapshot;
    }

    /** Returns the live unread thread count shared across Inbox screen, tab badge, and Home KPI. */
    public GetUnreadCount(): number {
        return ComputeInboxUnreadCount(this.snapshot.State.Threads);
    }

    /** Subscribes to store changes. */
    public Subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Overrides the triage commit persistence handler (used for deterministic tests). */
    public SetCommitHandler(handler: InboxTriageCommitHandler | null): void {
        this.commitHandler =
            handler ?? ((threadKey, kind) => CommitInboxTriageActionToMJ(threadKey, kind));
    }

    /** Loads live notifications from `'MJ: User Notifications'`, discarding stale responses. */
    public async Refresh(provider?: IMetadataProvider, contextUser?: UserInfo): Promise<void> {
        const seq = ++this.refreshSeq;
        this.setSnapshot({ ...this.snapshot, Loading: true, Error: null });
        try {
            const loaded = await LoadInboxThreadsFromMJ(provider, contextUser);
            if (seq !== this.refreshSeq) return;
            this.clearCommitTimer();
            this.setSnapshot({
                State: CreateInitialInboxState({
                    Threads: loaded.Threads,
                    AiExtensionEnabled: this.snapshot.State.AiExtensionEnabled,
                    SelectedThreadKey: this.snapshot.State.SelectedThreadKey,
                }),
                Loading: false,
                Loaded: true,
                Available: loaded.Available,
                Error: loaded.Error,
            });
        } catch (err) {
            if (seq !== this.refreshSeq) return;
            const message = err instanceof Error ? err.message : String(err);
            this.setSnapshot({
                ...this.snapshot,
                Loading: false,
                Loaded: true,
                Available: false,
                Error: message,
            });
        }
    }

    /** Updates the active filter chip (`all`, `unread`, `shared`, `external`). */
    public SetFilter(filter: InboxFilter): void {
        const nextState = SetInboxFilter(this.snapshot.State, filter);
        if (nextState !== this.snapshot.State) {
            this.setSnapshot({ ...this.snapshot, State: nextState });
        }
    }

    /** Highlights a deep-linked thread key without discarding loaded threads. */
    public SetSelectedThreadKey(threadKey: string | null): void {
        if (this.snapshot.State.SelectedThreadKey === threadKey) return;
        this.setSnapshot({
            ...this.snapshot,
            State: { ...this.snapshot.State, SelectedThreadKey: threadKey },
        });
    }

    /**
     * Applies a 1-tap Archive/Snooze action optimistically and arms the 10-second Undo commit timer.
     * If a previous pending undo was still armed, it is committed immediately before arming the new one.
     */
    public ApplyTriage(
        threadKey: string,
        kind: 'archive' | 'snooze',
        nowMs: number = Date.now(),
    ): void {
        if (this.snapshot.State.PendingUndo) {
            void this.CommitPendingNow();
        }
        const nextState = ApplyInboxTriageAction(this.snapshot.State, threadKey, kind, nowMs);
        if (nextState === this.snapshot.State) return;
        this.setSnapshot({ ...this.snapshot, State: nextState });
        this.armCommitTimer(INBOX_UNDO_WINDOW_MS);
    }

    /** Undoes the active pending triage action if still within the 10-second Undo window. */
    public UndoPending(nowMs: number = Date.now()): void {
        this.clearCommitTimer();
        const nextState = UndoInboxAction(this.snapshot.State, nowMs);
        if (nextState !== this.snapshot.State) {
            this.setSnapshot({ ...this.snapshot, State: nextState });
        }
    }

    /**
     * Finalizes the active pending undo action and persists it through the configured
     * commit handler (`CommitInboxTriageActionToMJ` by default). Rolls back the thread
     * into `State.Threads` with an error message if persistence fails.
     */
    public async CommitPendingNow(): Promise<boolean> {
        this.clearCommitTimer();
        const pending: InboxUndoAction | null = this.snapshot.State.PendingUndo;
        if (!pending) return true;

        this.setSnapshot({
            ...this.snapshot,
            State: CommitPendingInboxUndo(this.snapshot.State),
        });

        try {
            await this.commitHandler(pending.Thread.ThreadKey, pending.Kind);
            return true;
        } catch (err) {
            const message =
                err instanceof Error && err.message.trim()
                    ? err.message.trim()
                    : 'Could not save inbox triage change.';
            this.setSnapshot({
                ...this.snapshot,
                State: RollbackInboxTriageAction(this.snapshot.State, pending, message),
            });
            return false;
        }
    }

    /** Replaces the store snapshot directly (for deterministic tests). */
    public SetSnapshotForTesting(next: Partial<MobileInboxStoreSnapshot>): void {
        this.refreshSeq += 1;
        this.clearCommitTimer();
        this.setSnapshot({ ...this.snapshot, ...next });
    }

    /** Clears all inbox state and cancels pending timers on sign-out / workspace switch. */
    public Reset(): void {
        this.refreshSeq += 1;
        this.clearCommitTimer();
        this.commitHandler = (threadKey, kind) => CommitInboxTriageActionToMJ(threadKey, kind);
        this.setSnapshot(createInitialSnapshot());
    }

    private armCommitTimer(delayMs: number): void {
        this.clearCommitTimer();
        this.commitTimer = setTimeout(() => {
            this.commitTimer = null;
            void this.CommitPendingNow();
        }, Math.max(0, delayMs));
    }

    private clearCommitTimer(): void {
        if (this.commitTimer !== null) {
            clearTimeout(this.commitTimer);
            this.commitTimer = null;
        }
    }

    private setSnapshot(next: MobileInboxStoreSnapshot): void {
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener();
        }
    }
}

/** Reactive React hook subscribing to {@link MobileInboxStore}. */
export function UseMobileInboxStore(): MobileInboxStoreSnapshot {
    const store = MobileInboxStore.Instance;
    return useSyncExternalStore(
        (listener) => store.Subscribe(listener),
        () => store.GetSnapshot(),
        () => store.GetSnapshot(),
    );
}

/** Reactive React hook returning live unread inbox thread count from {@link MobileInboxStore}. */
export function UseMobileInboxUnreadCount(): number {
    const snapshot = UseMobileInboxStore();
    return ComputeInboxUnreadCount(snapshot.State.Threads);
}
