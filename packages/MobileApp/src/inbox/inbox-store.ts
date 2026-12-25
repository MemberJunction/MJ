/**
 * @fileoverview Shared reactive Unified Inbox store synchronizing `MobileInboxScreen`,
 * `MJInboxMobilePlugin`'s `UseInboxUnreadCount` tab badge, and `HomeScreen`'s KPI pulse strip.
 *
 * Manages the 10-second Undo grace timer inside the store so navigating away from Inbox does
 * not drop a pending Archive/Snooze commit, persists finalized triage actions via
 * {@link CommitInboxTriageActionToMJ}, and rolls back cleanly on persistence errors.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CommitInboxTriageActionToMJ,
    LoadInboxThreadByIdFromMJ,
    LoadInboxThreadsFromMJ,
} from '@/data/services/inbox';
import {
    ApplyInboxTriageAction,
    CommitPendingInboxUndo,
    ComputeInboxUnreadCount,
    CreateInitialInboxState,
    FilterInboxThreads,
    INBOX_UNDO_WINDOW_MS,
    RollbackInboxTriageAction,
    SetInboxFilter,
    UndoInboxAction,
    type InboxFilter,
    type InboxThreadItem,
    type InboxTriageState,
    type InboxUndoAction,
} from '@/inbox/inbox-triage-state';

/** Signature for persisting a finalized inbox triage action. */
export type InboxTriageCommitHandler = (
    threadKey: string,
    kind: 'archive' | 'snooze',
) => Promise<void>;

/** User-facing notice shown when a deep-linked inbox thread is archived, snoozed, or deleted. */
export interface InboxMissingThreadNotice {
    readonly ThreadKey: string;
    readonly Reason: 'archived' | 'snoozed' | 'not_found';
    readonly Message: string;
}

/** Resolution status returned by {@link MobileInboxStore.EnsureThreadVisible}. */
export type EnsureInboxThreadResult = 'found' | 'archived' | 'snoozed' | 'not_found' | 'unavailable';

/** Immutable snapshot published by {@link MobileInboxStore}. */
export interface MobileInboxStoreSnapshot {
    readonly State: InboxTriageState;
    readonly Loading: boolean;
    readonly Loaded: boolean;
    readonly Available: boolean;
    readonly Error: string | null;
    readonly MissingThreadNotice: InboxMissingThreadNotice | null;
}

type StoreListener = () => void;

function createInitialSnapshot(): MobileInboxStoreSnapshot {
    return {
        State: CreateInitialInboxState(),
        Loading: false,
        Loaded: false,
        Available: false,
        Error: null,
        MissingThreadNotice: null,
    };
}

function findThreadByKey(
    threads: readonly InboxThreadItem[],
    threadKey: string,
): InboxThreadItem | undefined {
    return threads.find((t) => UUIDsEqual(t.ThreadKey, threadKey));
}

/**
 * Process-wide reactive Unified Inbox store backed by `BaseSingleton`.
 */
export class MobileInboxStore extends BaseSingleton<MobileInboxStore> {
    private snapshot: MobileInboxStoreSnapshot = createInitialSnapshot();
    private readonly listeners = new Set<StoreListener>();
    private refreshSeq = 0;
    private ensureSeq = 0;
    private storeGen = 0;
    private commitTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly inFlightCommits = new Set<Promise<boolean>>();
    private readonly inFlightTriagedKeys = new Map<string, 'archive' | 'snooze'>();
    private readonly settledTriagedKeys = new Map<
        string,
        { readonly Kind: 'archive' | 'snooze'; readonly SettledAtRefreshSeq: number }
    >();
    private deepLinkedThread: InboxThreadItem | null = null;
    private pendingTriagedDeepLink: {
        readonly Thread: InboxThreadItem;
        readonly RestoreSelectedKey: boolean;
    } | null = null;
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

    /**
     * Loads live notifications from `'MJ: User Notifications'`, flushing any pending
     * 10-second Undo commit BEFORE reloading so an Archive/Snooze in the undo window is
     * never silently discarded, and preserving any new undo armed while the refresh is in flight.
     */
    public async Refresh(provider?: IMetadataProvider, contextUser?: UserInfo): Promise<void> {
        const seq = ++this.refreshSeq;
        const commitOk = await this.FlushPendingCommit();
        if (seq !== this.refreshSeq) return;
        const commitError = commitOk ? null : this.snapshot.State.LastError;

        this.setSnapshot({ ...this.snapshot, Loading: true, Error: null });
        try {
            const loaded = await LoadInboxThreadsFromMJ(provider, contextUser);
            if (seq !== this.refreshSeq) return;

            const resolvedDeepLink = await this.resolveDeepLinkedThreadForRefresh(
                seq,
                loaded.Available,
                loaded.Threads,
                provider,
                contextUser,
            );
            if (seq !== this.refreshSeq) return;

            const triageOverlay = this.collectTriageOverlay(seq);
            const filteredThreads = this.mergeThreadsWithDeepLink(
                loaded.Threads,
                resolvedDeepLink,
                triageOverlay.ExcludedKeys,
            );
            const baseState = CreateInitialInboxState({
                Threads: filteredThreads,
                AiExtensionEnabled: this.snapshot.State.AiExtensionEnabled,
                SelectedThreadKey: this.snapshot.State.SelectedThreadKey,
            });
            this.setSnapshot({
                State: {
                    ...baseState,
                    ActiveFilter: this.snapshot.State.ActiveFilter,
                    PendingUndo: triageOverlay.InFlightUndo,
                    ArchivedThreadKeys: triageOverlay.ArchivedKeys,
                    SnoozedThreadKeys: triageOverlay.SnoozedKeys,
                    LastError: commitError ?? this.snapshot.State.LastError,
                },
                Loading: false,
                Loaded: true,
                Available: loaded.Available,
                Error: loaded.Error,
                MissingThreadNotice:
                    this.snapshot.MissingThreadNotice &&
                    findThreadByKey(filteredThreads, this.snapshot.MissingThreadNotice.ThreadKey)
                        ? null
                        : this.snapshot.MissingThreadNotice,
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
        if (
            this.deepLinkedThread &&
            (!threadKey || !UUIDsEqual(threadKey, this.deepLinkedThread.ThreadKey))
        ) {
            this.deepLinkedThread = null;
        }
        if (
            this.pendingTriagedDeepLink &&
            threadKey &&
            !UUIDsEqual(threadKey, this.pendingTriagedDeepLink.Thread.ThreadKey)
        ) {
            this.pendingTriagedDeepLink = null;
        }
        if (this.snapshot.State.SelectedThreadKey === threadKey) return;
        this.setSnapshot({
            ...this.snapshot,
            State: { ...this.snapshot.State, SelectedThreadKey: threadKey },
        });
    }

    /** Dismisses any active missing-thread deep-link notice. */
    public DismissMissingThreadNotice(): void {
        if (!this.snapshot.MissingThreadNotice) return;
        this.setSnapshot({ ...this.snapshot, MissingThreadNotice: null });
    }

    /**
     * Ensures a deep-linked thread key (`inbox/:threadKey`) is visible and highlighted:
     * 1. If already present in `State.Threads`, highlights it immediately (switching filter
     *    to `'all'` if the current filter would hide it).
     * 2. If absent from `State.Threads`, refreshes live inbox threads from MJ so warm deep
     *    links pick up newly arrived notifications and keep badges/KPIs synchronized.
     * 3. If still absent after refresh (beyond the 50-row window, archived, snoozed, or
     *    deleted), loads the row directly by ID via {@link LoadInboxThreadByIdFromMJ} and
     *    either injects it into `State.Threads` or publishes a clear `MissingThreadNotice`.
     */
    public async EnsureThreadVisible(
        threadKey: string,
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<EnsureInboxThreadResult> {
        const cleanKey = threadKey.trim();
        if (!cleanKey) {
            return 'not_found';
        }
        const seq = ++this.ensureSeq;
        this.SetSelectedThreadKey(cleanKey);

        const existing = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        if (existing) {
            this.revealThreadInSnapshot(existing);
            return 'found';
        }

        if (this.snapshot.MissingThreadNotice) {
            this.setSnapshot({ ...this.snapshot, MissingThreadNotice: null });
        }

        await this.Refresh(provider, contextUser);
        if (seq !== this.ensureSeq) {
            return 'not_found';
        }

        const refreshedMatch = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        if (refreshedMatch) {
            this.revealThreadInSnapshot(refreshedMatch);
            return 'found';
        }

        if (this.snapshot.Loaded && !this.snapshot.Available) {
            return 'unavailable';
        }

        const lookup = await LoadInboxThreadByIdFromMJ(cleanKey, provider, contextUser);
        if (seq !== this.ensureSeq) {
            return 'not_found';
        }

        return this.applyThreadLookupResult(cleanKey, lookup);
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
        const matchedDeepLink =
            this.deepLinkedThread && UUIDsEqual(this.deepLinkedThread.ThreadKey, threadKey)
                ? this.deepLinkedThread
                : null;
        const wasSelected = Boolean(
            this.snapshot.State.SelectedThreadKey &&
                UUIDsEqual(this.snapshot.State.SelectedThreadKey, threadKey),
        );
        const nextState = ApplyInboxTriageAction(this.snapshot.State, threadKey, kind, nowMs);
        if (nextState === this.snapshot.State) return;
        if (matchedDeepLink) {
            this.deepLinkedThread = null;
            this.pendingTriagedDeepLink = {
                Thread: matchedDeepLink,
                RestoreSelectedKey: wasSelected,
            };
        } else {
            this.pendingTriagedDeepLink = null;
        }
        this.setSnapshot({ ...this.snapshot, State: nextState });
        this.armCommitTimer(INBOX_UNDO_WINDOW_MS);
    }

    /**
     * Undoes the active pending triage action if still within the 10-second Undo window.
     * If a late tap arrives after `ExpiresAtMs` (for example, before an overdue commit timer
     * callback runs on a busy JS thread), commits the expired action immediately instead of
     * discarding it without saving to MJ.
     */
    public UndoPending(nowMs: number = Date.now()): void {
        const pending = this.snapshot.State.PendingUndo;
        if (!pending) {
            this.clearCommitTimer();
            return;
        }
        if (nowMs > pending.ExpiresAtMs) {
            void this.CommitPendingNow();
            return;
        }
        this.clearCommitTimer();
        const nextState = UndoInboxAction(this.snapshot.State, nowMs);
        if (nextState !== this.snapshot.State) {
            const restoredState = this.restoreDeepLinkIfMatching(
                nextState,
                pending.Thread.ThreadKey,
                this.consumePendingTriagedDeepLink(pending.Thread.ThreadKey),
            );
            this.setSnapshot({ ...this.snapshot, State: restoredState });
        }
    }

    /**
     * Immediately flushes any armed 10-second Undo triage action AND awaits every earlier
     * in-flight persistence call so no background commit can be orphaned across pull-to-refresh,
     * sign-out, or app backgrounding.
     */
    public async FlushPendingCommit(): Promise<boolean> {
        const earlierCommits = Array.from(this.inFlightCommits);
        const pendingPromise = this.snapshot.State.PendingUndo
            ? this.CommitPendingNow()
            : null;

        const initialBatch: Promise<boolean>[] = pendingPromise
            ? [...earlierCommits, pendingPromise]
            : earlierCommits;

        let allOk = true;
        if (initialBatch.length > 0) {
            const results = await Promise.all(initialBatch);
            if (results.some((ok) => !ok)) {
                allOk = false;
            }
        }

        while (this.inFlightCommits.size > 0) {
            const remaining = Array.from(this.inFlightCommits);
            const results = await Promise.all(remaining);
            if (results.some((ok) => !ok)) {
                allOk = false;
            }
        }
        return allOk;
    }

    /**
     * Finalizes the active pending undo action and persists it through the configured
     * commit handler (`CommitInboxTriageActionToMJ` by default). Rolls back the thread
     * into `State.Threads` with an error message if persistence fails.
     */
    public async CommitPendingNow(): Promise<boolean> {
        this.clearCommitTimer();
        const pending: InboxUndoAction | null = this.snapshot.State.PendingUndo;
        if (!pending) {
            if (this.inFlightCommits.size === 0) {
                return true;
            }
            const results = await Promise.all(Array.from(this.inFlightCommits));
            return results.every(Boolean);
        }

        const savedDeepLink = this.consumePendingTriagedDeepLink(pending.Thread.ThreadKey);

        this.setSnapshot({
            ...this.snapshot,
            State: CommitPendingInboxUndo(this.snapshot.State),
        });

        const normalizedKey = NormalizeUUID(pending.Thread.ThreadKey);
        const gen = this.storeGen;
        this.inFlightTriagedKeys.set(normalizedKey, pending.Kind);

        const work = (async (): Promise<boolean> => {
            try {
                await this.commitHandler(pending.Thread.ThreadKey, pending.Kind);
                if (this.storeGen === gen) {
                    this.inFlightTriagedKeys.delete(normalizedKey);
                    this.settledTriagedKeys.set(normalizedKey, {
                        Kind: pending.Kind,
                        SettledAtRefreshSeq: this.refreshSeq,
                    });
                }
                return true;
            } catch (err) {
                if (this.storeGen === gen) {
                    this.inFlightTriagedKeys.delete(normalizedKey);
                    const message =
                        err instanceof Error && err.message.trim()
                            ? err.message.trim()
                            : 'Could not save inbox triage change.';
                    const rolledBack = RollbackInboxTriageAction(
                        this.snapshot.State,
                        pending,
                        message,
                    );
                    this.setSnapshot({
                        ...this.snapshot,
                        State: this.restoreDeepLinkIfMatching(
                            rolledBack,
                            pending.Thread.ThreadKey,
                            savedDeepLink,
                        ),
                    });
                }
                return false;
            }
        })();

        this.inFlightCommits.add(work);
        try {
            return await work;
        } finally {
            this.inFlightCommits.delete(work);
        }
    }

    /** Replaces the store snapshot directly (for deterministic tests). */
    public SetSnapshotForTesting(next: Partial<MobileInboxStoreSnapshot>): void {
        this.storeGen += 1;
        this.refreshSeq += 1;
        this.ensureSeq += 1;
        this.clearCommitTimer();
        this.inFlightCommits.clear();
        this.inFlightTriagedKeys.clear();
        this.settledTriagedKeys.clear();
        this.deepLinkedThread = null;
        this.pendingTriagedDeepLink = null;
        this.setSnapshot({ ...this.snapshot, ...next });
    }

    /** Clears all inbox state and cancels pending timers on sign-out / workspace switch. */
    public Reset(): void {
        this.storeGen += 1;
        this.refreshSeq += 1;
        this.ensureSeq += 1;
        this.clearCommitTimer();
        this.inFlightCommits.clear();
        this.inFlightTriagedKeys.clear();
        this.settledTriagedKeys.clear();
        this.deepLinkedThread = null;
        this.pendingTriagedDeepLink = null;
        this.commitHandler = (threadKey, kind) => CommitInboxTriageActionToMJ(threadKey, kind);
        this.setSnapshot(createInitialSnapshot());
    }

    private collectTriageOverlay(seq: number): {
        readonly InFlightUndo: InboxUndoAction | null;
        readonly ExcludedKeys: Set<string>;
        readonly ArchivedKeys: string[];
        readonly SnoozedKeys: string[];
    } {
        const inFlightUndo = this.snapshot.State.PendingUndo;
        const excludedKeys = new Set<string>();
        const archivedKeys: string[] = [];
        const snoozedKeys: string[] = [];

        if (inFlightUndo) {
            excludedKeys.add(NormalizeUUID(inFlightUndo.Thread.ThreadKey));
            if (inFlightUndo.Kind === 'archive') {
                archivedKeys.push(inFlightUndo.Thread.ThreadKey);
            } else {
                snoozedKeys.push(inFlightUndo.Thread.ThreadKey);
            }
        }
        for (const [normKey, kind] of this.inFlightTriagedKeys.entries()) {
            excludedKeys.add(normKey);
            if (kind === 'archive') {
                archivedKeys.push(normKey);
            } else {
                snoozedKeys.push(normKey);
            }
        }
        for (const [normKey, entry] of this.settledTriagedKeys.entries()) {
            if (entry.SettledAtRefreshSeq >= seq) {
                excludedKeys.add(normKey);
                if (entry.Kind === 'archive') {
                    archivedKeys.push(normKey);
                } else {
                    snoozedKeys.push(normKey);
                }
            } else {
                // This refresh started strictly after the commit settled, so server results reflect it.
                this.settledTriagedKeys.delete(normKey);
            }
        }
        return {
            InFlightUndo: inFlightUndo,
            ExcludedKeys: excludedKeys,
            ArchivedKeys: archivedKeys,
            SnoozedKeys: snoozedKeys,
        };
    }

    private isKeyExcludedForRefresh(threadKey: string, seq: number): boolean {
        const normKey = NormalizeUUID(threadKey);
        const pendingUndo = this.snapshot.State.PendingUndo;
        if (pendingUndo && UUIDsEqual(pendingUndo.Thread.ThreadKey, threadKey)) {
            return true;
        }
        if (this.inFlightTriagedKeys.has(normKey)) {
            return true;
        }
        const settled = this.settledTriagedKeys.get(normKey);
        return settled !== undefined && settled.SettledAtRefreshSeq >= seq;
    }

    private async resolveDeepLinkedThreadForRefresh(
        seq: number,
        available: boolean,
        loadedThreads: readonly InboxThreadItem[],
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<InboxThreadItem | null> {
        const candidate = this.deepLinkedThread;
        const selectedKey = this.snapshot.State.SelectedThreadKey;
        if (
            !available ||
            !candidate ||
            !selectedKey ||
            !UUIDsEqual(selectedKey, candidate.ThreadKey)
        ) {
            return null;
        }
        if (this.isKeyExcludedForRefresh(candidate.ThreadKey, seq)) {
            this.deepLinkedThread = null;
            return null;
        }
        const refreshedMatch = findThreadByKey(loadedThreads, candidate.ThreadKey);
        if (refreshedMatch) {
            this.deepLinkedThread = refreshedMatch;
            return null;
        }

        let lookup: Awaited<ReturnType<typeof LoadInboxThreadByIdFromMJ>>;
        try {
            lookup = await LoadInboxThreadByIdFromMJ(candidate.ThreadKey, provider, contextUser);
        } catch {
            lookup = { Status: 'unavailable', Error: null };
        }
        if (seq !== this.refreshSeq) {
            return null;
        }
        if (
            !this.deepLinkedThread ||
            !UUIDsEqual(this.deepLinkedThread.ThreadKey, candidate.ThreadKey) ||
            !this.snapshot.State.SelectedThreadKey ||
            !UUIDsEqual(this.snapshot.State.SelectedThreadKey, candidate.ThreadKey)
        ) {
            return null;
        }
        if (this.isKeyExcludedForRefresh(candidate.ThreadKey, seq)) {
            this.deepLinkedThread = null;
            return null;
        }

        if (lookup.Status === 'found') {
            this.deepLinkedThread = lookup.Thread;
            return lookup.Thread;
        }
        if (lookup.Status === 'unavailable') {
            return candidate;
        }
        // 'archived', 'snoozed', or 'not_found' — drop stale cached deep link.
        this.deepLinkedThread = null;
        return null;
    }

    private mergeThreadsWithDeepLink(
        loadedThreads: readonly InboxThreadItem[],
        resolvedDeepLink: InboxThreadItem | null,
        excludedKeys: ReadonlySet<string>,
    ): InboxThreadItem[] {
        const filtered =
            excludedKeys.size > 0
                ? loadedThreads.filter((t) => !excludedKeys.has(NormalizeUUID(t.ThreadKey)))
                : [...loadedThreads];
        if (!resolvedDeepLink) {
            return filtered;
        }
        if (excludedKeys.has(NormalizeUUID(resolvedDeepLink.ThreadKey))) {
            this.deepLinkedThread = null;
            return filtered;
        }
        if (findThreadByKey(filtered, resolvedDeepLink.ThreadKey)) {
            return filtered;
        }
        return [resolvedDeepLink, ...filtered];
    }

    private consumePendingTriagedDeepLink(threadKey: string): {
        readonly Thread: InboxThreadItem;
        readonly RestoreSelectedKey: boolean;
    } | null {
        if (
            this.pendingTriagedDeepLink &&
            UUIDsEqual(this.pendingTriagedDeepLink.Thread.ThreadKey, threadKey)
        ) {
            const saved = this.pendingTriagedDeepLink;
            this.pendingTriagedDeepLink = null;
            return saved;
        }
        return null;
    }

    private restoreDeepLinkIfMatching(
        state: InboxTriageState,
        threadKey: string,
        saved: { readonly Thread: InboxThreadItem; readonly RestoreSelectedKey: boolean } | null,
    ): InboxTriageState {
        if (!saved || !UUIDsEqual(saved.Thread.ThreadKey, threadKey)) {
            return state;
        }
        const currentSelected = state.SelectedThreadKey;
        const canRestore =
            !currentSelected || UUIDsEqual(currentSelected, saved.Thread.ThreadKey);
        if (!canRestore) {
            return state;
        }
        this.deepLinkedThread = saved.Thread;
        if (saved.RestoreSelectedKey && !currentSelected) {
            return { ...state, SelectedThreadKey: saved.Thread.ThreadKey };
        }
        return state;
    }

    private revealThreadInSnapshot(thread: InboxThreadItem): void {
        this.deepLinkedThread = thread;
        const hiddenByFilter =
            FilterInboxThreads([thread], this.snapshot.State.ActiveFilter).length === 0;
        const alreadyPresent = findThreadByKey(this.snapshot.State.Threads, thread.ThreadKey) !== undefined;
        const nextThreads = alreadyPresent
            ? this.snapshot.State.Threads
            : [thread, ...this.snapshot.State.Threads];
        this.setSnapshot({
            ...this.snapshot,
            State: {
                ...this.snapshot.State,
                Threads: nextThreads,
                SelectedThreadKey: thread.ThreadKey,
                ActiveFilter: hiddenByFilter ? 'all' : this.snapshot.State.ActiveFilter,
            },
            MissingThreadNotice: null,
        });
    }

    private applyThreadLookupResult(
        cleanKey: string,
        lookup: Awaited<ReturnType<typeof LoadInboxThreadByIdFromMJ>>,
    ): EnsureInboxThreadResult {
        if (lookup.Status === 'found') {
            this.revealThreadInSnapshot(lookup.Thread);
            return 'found';
        }
        if (lookup.Status === 'archived') {
            this.setSnapshot({
                ...this.snapshot,
                MissingThreadNotice: {
                    ThreadKey: cleanKey,
                    Reason: 'archived',
                    Message: 'This item was archived and is no longer in your inbox.',
                },
            });
            return 'archived';
        }
        if (lookup.Status === 'snoozed') {
            this.setSnapshot({
                ...this.snapshot,
                MissingThreadNotice: {
                    ThreadKey: cleanKey,
                    Reason: 'snoozed',
                    Message: 'This item is snoozed and is no longer in your inbox right now.',
                },
            });
            return 'snoozed';
        }
        if (lookup.Status === 'unavailable') {
            this.setSnapshot({
                ...this.snapshot,
                MissingThreadNotice: {
                    ThreadKey: cleanKey,
                    Reason: 'not_found',
                    Message: lookup.Error || 'This item is no longer in your inbox.',
                },
            });
            return 'unavailable';
        }
        this.setSnapshot({
            ...this.snapshot,
            MissingThreadNotice: {
                ThreadKey: cleanKey,
                Reason: 'not_found',
                Message: 'This item is no longer in your inbox.',
            },
        });
        return 'not_found';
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

/** Optional lifecycle hooks for {@link SubscribeInboxBackgroundFlush}. */
export interface InboxAppStateLifecycleOptions {
    /** Invoked when the app returns to `'active'` from `'background'` or `'inactive'`. */
    readonly OnForeground?: () => void;
}

/**
 * Registers an `AppState` listener that flushes any armed 10-second Inbox Undo triage
 * commit when the app moves to `background` or `inactive` (preventing lost edits on app
 * close) and optionally invokes `OnForeground` when returning to `active`.
 */
export function SubscribeInboxBackgroundFlush(
    options?: InboxAppStateLifecycleOptions,
): () => void {
    if (typeof AppState?.addEventListener !== 'function') {
        return () => undefined;
    }
    let lastState: AppStateStatus = AppState.currentState ?? 'active';
    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
        const wasBackground = lastState === 'background' || lastState === 'inactive';
        lastState = nextState;
        if (nextState === 'background' || nextState === 'inactive') {
            void MobileInboxStore.Instance.FlushPendingCommit();
        } else if (nextState === 'active' && wasBackground) {
            options?.OnForeground?.();
        }
    });
    return () => {
        sub?.remove?.();
    };
}

/** Zero-render boot component flushing pending inbox triage commits when app backgrounds. */
export function InboxLifecycleBoot(): null {
    useEffect(() => SubscribeInboxBackgroundFlush(), []);
    return null;
}
