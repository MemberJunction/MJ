/**
 * @fileoverview Shared reactive Unified Inbox store synchronizing `MobileInboxScreen`,
 * `MJInboxMobilePlugin`'s `UseInboxUnreadCount` tab badge, and `HomeScreen`'s KPI pulse strip.
 *
 * Automatically detects whether the connected tenant has `'MJ: Inbox Threads'` installed:
 * - When available, defaults to real Unified Inbox threads (`Status='Open' AND DeletionState='Active'`)
 *   and also loads `'MJ: User Notifications'` when present so the user can switch seamlessly via
 *   an `Inbox | Notifications` segmented toggle.
 * - When Unified Inbox is not installed on the tenant, falls back transparently to
 *   `'MJ: User Notifications'`.
 *
 * Manages the 10-second Undo grace timer inside the store so navigating away from Inbox does
 * not drop a pending Archive/Snooze commit, persists finalized triage actions and Mark Read
 * mutations cleanly, and rolls back on persistence errors.
 */

import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { InboxDensity, InboxViewKey } from '@memberjunction/inbox-core';
import {
    CommitInboxTriageActionToMJ,
    LoadInboxThreadByIdFromMJ,
    LoadInboxThreadsFromMJ,
    MarkNotificationReadInMJ,
    type LoadInboxThreadByIdResult,
    type LoadInboxThreadsResult,
} from '@/data/services/inbox';
import {
    ExtractMobileInboxCalendarPrefs,
    FlushMobileInboxUserSettings,
    LoadMobileInboxUserSettings,
    QueueMobileInboxUserSettingsPatch,
} from '@/data/services/mobile-inbox-user-settings';
import {
    CommitUnifiedInboxTriageActionToMJ,
    DeleteUnifiedInboxThreadInMJ,
    DetectInboxCapabilities,
    LoadUnifiedInboxThreadByIdFromMJ,
    LoadUnifiedInboxThreadsFromMJ,
    MarkUnifiedInboxThreadReadInMJ,
} from '@/data/services/unified-inbox';
import {
    SetUnifiedInboxThreadStarredInMJ,
    SubmitUnifiedInboxLinkFeedbackInMJ,
} from '@/data/services/mobile-inbox-context';
import {
    ApplyInboxTriageAction,
    CanArchiveInboxThread,
    CanDeleteInboxThread,
    CommitPendingInboxUndo,
    ComputeInboxUnreadCount,
    CreateInitialInboxState,
    FilterInboxThreads,
    INBOX_UNDO_WINDOW_MS,
    MarkInboxThreadReadState,
    RollbackInboxTriageAction,
    type InboxTriageActionKind,
    SetInboxFilter,
    ToggleInboxThreadStarred,
    UpdateInboxEntityLinkStatus,
    type InboxLinkedEntity,
    UndoInboxAction,
    type InboxDataSourceMode,
    type InboxFilter,
    type InboxThreadItem,
    type InboxTriageState,
    type InboxUndoAction,
} from '@/inbox/inbox-triage-state';

/** Signature for persisting a finalized inbox triage action. */
export type InboxTriageCommitHandler = (
    threadKey: string,
    kind: InboxTriageActionKind,
) => Promise<void>;

/** Signature for persisting a thread read/unread mutation. */
export type InboxMarkReadHandler = (
    threadKey: string,
    isRead: boolean,
    source: InboxDataSourceMode,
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
    /** Active data source currently rendered (`'inbox'` for `MJ: Inbox Threads`, `'notifications'` for fallback). */
    readonly ActiveSource: InboxDataSourceMode;
    /** True when the connected tenant has `'MJ: Inbox Threads'` entity metadata installed. */
    readonly HasUnifiedInbox: boolean;
    /** True when the connected tenant has `'MJ: User Notifications'` entity metadata installed. */
    readonly HasNotifications: boolean;
    /** Live unread count for Unified Inbox threads (`MJ: Inbox Threads`). */
    readonly UnifiedInboxUnreadCount: number;
    /** Live unread count for Notifications (`MJ: User Notifications`). */
    readonly NotificationsUnreadCount: number;
    /** Persisted unread-only stream filter (`InboxUserSettings.Stream.UnreadOnly`). */
    readonly UnreadOnly: boolean;
    /** Persisted attachments-only stream filter (`InboxUserSettings.Stream.HasAttachmentsOnly`). */
    readonly HasAttachmentsOnly: boolean;
    /** Persisted row density (`InboxUserSettings.Layout.Density`). */
    readonly Density: InboxDensity;
    /** Persisted active navigation view (`InboxUserSettings.Stream.ActiveView`). */
    readonly ActiveView: InboxViewKey;
    /** Persisted scheduling surface state (`InboxUserSettings.Calendar.SchedulingOpen`). */
    readonly SchedulingOpen: boolean;
}

type StoreListener = () => void;

interface SourceSliceCache {
    readonly Available: boolean;
    readonly Threads: readonly InboxThreadItem[];
    readonly Error: string | null;
}

function createEmptySourceSlice(): SourceSliceCache {
    return { Available: false, Threads: [], Error: null };
}

function createInitialSnapshot(): MobileInboxStoreSnapshot {
    return {
        State: CreateInitialInboxState(),
        Loading: false,
        Loaded: false,
        Available: false,
        Error: null,
        MissingThreadNotice: null,
        ActiveSource: 'notifications',
        HasUnifiedInbox: false,
        HasNotifications: false,
        UnifiedInboxUnreadCount: 0,
        NotificationsUnreadCount: 0,
        UnreadOnly: false,
        HasAttachmentsOnly: false,
        Density: 'comfortable',
        ActiveView: 'inbox',
        SchedulingOpen: false,
    };
}

function findThreadByKey(
    threads: readonly InboxThreadItem[],
    threadKey: string,
): InboxThreadItem | undefined {
    return threads.find((t) => UUIDsEqual(t.ThreadKey, threadKey));
}

function resolveThreadSource(
    thread: Pick<InboxThreadItem, 'Source'> | undefined,
    activeSource: InboxDataSourceMode,
): InboxDataSourceMode {
    return thread?.Source ?? activeSource;
}

/**
 * Returns true when `view` is a desktop Explorer folder key (e.g. `sent`, `archive`, `starred`,
 * `needsReply`, `snoozed`, `attachments`) that Mobile does not render as a separate surface tab.
 */
function isDesktopInboxFolderView(view: InboxViewKey): boolean {
    return view !== 'inbox' && view !== 'calendar';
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
    private readonly inFlightTriagedKeys = new Map<string, InboxTriageActionKind>();
    private readonly settledTriagedKeys = new Map<
        string,
        { readonly Kind: InboxTriageActionKind; readonly SettledAtRefreshSeq: number }
    >();
    private deepLinkedThread: InboxThreadItem | null = null;
    private pendingTriagedDeepLink: {
        readonly Thread: InboxThreadItem;
        readonly RestoreSelectedKey: boolean;
    } | null = null;
    private userSelectedSource: InboxDataSourceMode | null = null;
    private unifiedInboxCache: SourceSliceCache = createEmptySourceSlice();
    private notificationsCache: SourceSliceCache = createEmptySourceSlice();
    private customCommitHandler: InboxTriageCommitHandler | null = null;
    private customMarkReadHandler: InboxMarkReadHandler | null = null;
    /** Preserves desktop Explorer folder keys (e.g. `sent`/`archive`) across Mobile surface taps. */
    private lastDesktopInboxView: InboxViewKey | null = null;
    /** Per-field revision counters preventing stale background hydration from overwriting user edits. */
    private filterRev = 0;
    private unreadOnlyRev = 0;
    private hasAttachmentsOnlyRev = 0;
    private densityRev = 0;
    private activeViewRev = 0;
    private schedulingOpenRev = 0;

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

    /**
     * Returns the live unread thread count shared across Inbox screen, tab badge, and Home KPI.
     * When Unified Inbox (`MJ: Inbox Threads`) is installed, reports the live Unified Inbox
     * unread count; otherwise reports the live notifications unread count.
     */
    public GetUnreadCount(): number {
        return this.snapshot.HasUnifiedInbox
            ? this.snapshot.UnifiedInboxUnreadCount
            : ComputeInboxUnreadCount(this.snapshot.State.Threads);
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
        this.customCommitHandler = handler;
    }

    /** Overrides the mark-read persistence handler (used for deterministic tests). */
    public SetMarkReadHandler(handler: InboxMarkReadHandler | null): void {
        this.customMarkReadHandler = handler;
    }

    /**
     * Switches between `'inbox'` (`MJ: Inbox Threads`) and `'notifications'`
     * (`MJ: User Notifications`) when both capabilities exist on the connected tenant.
     * Flushes any armed 10-second Undo commit first so triage actions are never dropped.
     */
    public async SetActiveSource(source: InboxDataSourceMode): Promise<void> {
        if (source === this.snapshot.ActiveSource) return;
        if (source === 'inbox' && !this.snapshot.HasUnifiedInbox) return;
        if (source === 'notifications' && !this.snapshot.HasNotifications) return;

        const gen = this.storeGen;
        const seq = this.refreshSeq;
        await this.FlushPendingCommit();
        if (this.storeGen !== gen || this.refreshSeq !== seq) return;
        if (source === 'inbox' && !this.snapshot.HasUnifiedInbox) return;
        if (source === 'notifications' && !this.snapshot.HasNotifications) return;

        this.userSelectedSource = source;
        const targetSlice = source === 'inbox' ? this.unifiedInboxCache : this.notificationsCache;
        const nextState = CreateInitialInboxState({
            Threads: targetSlice.Threads,
            AiExtensionEnabled: this.snapshot.State.AiExtensionEnabled,
            SelectedThreadKey: null,
        });
        this.publishSnapshot({
            ...this.snapshot,
            ActiveSource: source,
            State: {
                ...nextState,
                ActiveFilter: this.snapshot.State.ActiveFilter,
            },
            Available: targetSlice.Available,
            Error: targetSlice.Error,
            MissingThreadNotice: null,
        });
    }

    /**
     * Loads live Unified Inbox threads (`MJ: Inbox Threads` when installed) and/or
     * notifications (`MJ: User Notifications`), flushing any pending 10-second Undo commit
     * BEFORE reloading so an Archive/Snooze in the undo window is never silently discarded.
     */
    public async Refresh(provider?: IMetadataProvider, contextUser?: UserInfo): Promise<void> {
        const seq = ++this.refreshSeq;
        const commitOk = await this.FlushPendingCommit();
        if (seq !== this.refreshSeq) return;
        const commitError = commitOk ? null : this.snapshot.State.LastError;

        this.publishSnapshot({ ...this.snapshot, Loading: true, Error: null });
        try {
            const caps = DetectInboxCapabilities(provider);
            const [loadResults] = await Promise.all([
                this.fetchSourceSlices(caps, provider, contextUser),
                this.HydrateUserSettings(provider, contextUser).catch(() => undefined),
            ]);
            if (seq !== this.refreshSeq) return;

            this.unifiedInboxCache = loadResults.Unified;
            this.notificationsCache = loadResults.Notifications;

            const hasUnified = caps.HasUnifiedInbox;
            const hasNotifications = caps.HasNotifications || (!hasUnified && loadResults.Notifications.Available);
            const activeSource = this.resolveActiveSource(hasUnified, hasNotifications);
            const activeLoaded =
                activeSource === 'inbox' ? loadResults.Unified : loadResults.Notifications;

            const resolvedDeepLink = await this.resolveDeepLinkedThreadForRefresh(
                seq,
                activeSource,
                activeLoaded.Available,
                activeLoaded.Threads,
                provider,
                contextUser,
            );
            if (seq !== this.refreshSeq) return;

            const triageOverlay = this.collectTriageOverlay(seq);
            const filteredThreads = this.mergeThreadsWithDeepLink(
                activeLoaded.Threads,
                resolvedDeepLink,
                triageOverlay.ExcludedKeys,
            );
            if (activeSource === 'inbox') {
                this.unifiedInboxCache = { ...this.unifiedInboxCache, Threads: filteredThreads };
            } else {
                this.notificationsCache = { ...this.notificationsCache, Threads: filteredThreads };
            }

            const baseState = CreateInitialInboxState({
                Threads: filteredThreads,
                AiExtensionEnabled: this.snapshot.State.AiExtensionEnabled,
                SelectedThreadKey: this.snapshot.State.SelectedThreadKey,
            });
            this.publishSnapshot({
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
                Available: activeLoaded.Available,
                Error: activeLoaded.Error,
                MissingThreadNotice:
                    this.snapshot.MissingThreadNotice &&
                    findThreadByKey(filteredThreads, this.snapshot.MissingThreadNotice.ThreadKey)
                        ? null
                        : this.snapshot.MissingThreadNotice,
                ActiveSource: activeSource,
                HasUnifiedInbox: hasUnified,
                HasNotifications: hasNotifications,
                UnifiedInboxUnreadCount: ComputeInboxUnreadCount(this.unifiedInboxCache.Threads),
                NotificationsUnreadCount: ComputeInboxUnreadCount(this.notificationsCache.Threads),
                UnreadOnly: this.snapshot.UnreadOnly,
                HasAttachmentsOnly: this.snapshot.HasAttachmentsOnly,
                Density: this.snapshot.Density,
                ActiveView: this.snapshot.ActiveView,
                SchedulingOpen: this.snapshot.SchedulingOpen,
            });
        } catch (err) {
            if (seq !== this.refreshSeq) return;
            const message = err instanceof Error ? err.message : String(err);
            this.publishSnapshot({
                ...this.snapshot,
                Loading: false,
                Loaded: true,
                Available: false,
                Error: message,
            });
        }
    }

    /** Hydrates persisted Inbox stream/layout preferences from `UserInfoEngine.Instance`. */
    public async HydrateUserSettings(
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<void> {
        const gen = this.storeGen;
        const capturedFilterRev = this.filterRev;
        const capturedUnreadRev = this.unreadOnlyRev;
        const capturedAttachmentsRev = this.hasAttachmentsOnlyRev;
        const capturedDensityRev = this.densityRev;
        const capturedActiveViewRev = this.activeViewRev;
        const capturedSchedulingOpenRev = this.schedulingOpenRev;

        const settings = await LoadMobileInboxUserSettings(provider, contextUser);
        if (gen !== this.storeGen) return;

        const prefs = ExtractMobileInboxCalendarPrefs(settings);
        const applyFilter = this.filterRev === capturedFilterRev;
        const applyUnread = this.unreadOnlyRev === capturedUnreadRev;
        const applyAttachments = this.hasAttachmentsOnlyRev === capturedAttachmentsRev;
        const applyDensity = this.densityRev === capturedDensityRev;
        const applyActiveView = this.activeViewRev === capturedActiveViewRev;
        const applySchedulingOpen = this.schedulingOpenRev === capturedSchedulingOpenRev;

        if (applyActiveView && isDesktopInboxFolderView(prefs.ActiveView)) {
            this.lastDesktopInboxView = prefs.ActiveView;
        }

        const nextUnreadOnly = applyUnread ? prefs.UnreadOnly : this.snapshot.UnreadOnly;
        const nextActiveFilter: InboxFilter =
            applyFilter && applyUnread
                ? prefs.UnreadOnly && this.snapshot.State.ActiveFilter === 'all'
                    ? 'unread'
                    : !prefs.UnreadOnly && this.snapshot.State.ActiveFilter === 'unread'
                      ? 'all'
                      : this.snapshot.State.ActiveFilter
                : this.snapshot.State.ActiveFilter;
        const nextState = SetInboxFilter(this.snapshot.State, nextActiveFilter);
        this.publishSnapshot({
            ...this.snapshot,
            State: nextState,
            UnreadOnly: nextUnreadOnly,
            HasAttachmentsOnly: applyAttachments
                ? prefs.HasAttachmentsOnly
                : this.snapshot.HasAttachmentsOnly,
            Density: applyDensity ? prefs.Density : this.snapshot.Density,
            ActiveView: applyActiveView ? prefs.ActiveView : this.snapshot.ActiveView,
            SchedulingOpen: applySchedulingOpen
                ? prefs.SchedulingOpen
                : this.snapshot.SchedulingOpen,
        });
    }

    /** Updates the active filter chip (`all`, `unread`, `outlook`, `teams`, `slack`, `shared`, `external`). */
    public SetFilter(filter: InboxFilter): void {
        this.filterRev += 1;
        this.unreadOnlyRev += 1;
        const nextState = SetInboxFilter(this.snapshot.State, filter);
        const nextUnreadOnly = filter === 'unread';
        const unreadChanged = this.snapshot.UnreadOnly !== nextUnreadOnly;
        if (nextState !== this.snapshot.State || unreadChanged) {
            this.publishSnapshot({
                ...this.snapshot,
                State: nextState,
                UnreadOnly: nextUnreadOnly,
            });
            if (unreadChanged) {
                void QueueMobileInboxUserSettingsPatch({ UnreadOnly: nextUnreadOnly });
            }
        }
    }

    /** Toggles `UnreadOnly` and persists via debounced single-writer `UserInfoEngine` persistence. */
    public SetUnreadOnly(enabled: boolean): void {
        this.filterRev += 1;
        this.unreadOnlyRev += 1;
        const nextFilter: InboxFilter = enabled
            ? 'unread'
            : this.snapshot.State.ActiveFilter === 'unread'
              ? 'all'
              : this.snapshot.State.ActiveFilter;
        const nextState = SetInboxFilter(this.snapshot.State, nextFilter);
        if (this.snapshot.UnreadOnly === enabled && nextState === this.snapshot.State) return;
        this.publishSnapshot({
            ...this.snapshot,
            State: nextState,
            UnreadOnly: enabled,
        });
        void QueueMobileInboxUserSettingsPatch({ UnreadOnly: enabled });
    }

    /** Toggles `HasAttachmentsOnly` and persists via debounced single-writer `UserInfoEngine` persistence. */
    public SetHasAttachmentsOnly(enabled: boolean): void {
        this.hasAttachmentsOnlyRev += 1;
        if (this.snapshot.HasAttachmentsOnly === enabled) return;
        this.publishSnapshot({
            ...this.snapshot,
            HasAttachmentsOnly: enabled,
        });
        void QueueMobileInboxUserSettingsPatch({ HasAttachmentsOnly: enabled });
    }

    /** Updates list row density (`comfortable` | `compact`) and persists via debounced single-writer `UserInfoEngine` persistence. */
    public SetDensity(density: InboxDensity): void {
        this.densityRev += 1;
        if (this.snapshot.Density === density) return;
        this.publishSnapshot({
            ...this.snapshot,
            Density: density,
        });
        void QueueMobileInboxUserSettingsPatch({ Density: density });
    }

    /**
     * Persists a top-level Mobile surface switch (`inbox` | `calendar` | `scheduling`) without
     * overwriting a desktop Explorer folder key (such as `sent`, `archive`, or `starred`) in
     * shared `InboxUserSettings.Stream.ActiveView`.
     */
    public SetSurfaceMode(mode: 'inbox' | 'calendar' | 'scheduling'): void {
        this.activeViewRev += 1;
        this.schedulingOpenRev += 1;

        if (mode === 'scheduling') {
            if (this.snapshot.SchedulingOpen) return;
            this.publishSnapshot({
                ...this.snapshot,
                SchedulingOpen: true,
            });
            void QueueMobileInboxUserSettingsPatch({ SchedulingOpen: true });
            return;
        }

        if (mode === 'calendar') {
            if (isDesktopInboxFolderView(this.snapshot.ActiveView)) {
                this.lastDesktopInboxView = this.snapshot.ActiveView;
            }
            if (this.snapshot.ActiveView === 'calendar' && !this.snapshot.SchedulingOpen) return;
            this.publishSnapshot({
                ...this.snapshot,
                ActiveView: 'calendar',
                SchedulingOpen: false,
            });
            void QueueMobileInboxUserSettingsPatch({
                ActiveView: 'calendar',
                SchedulingOpen: false,
            });
            return;
        }

        // mode === 'inbox': preserve any desktop Explorer folder key instead of overwriting with 'inbox'.
        const currentView = this.snapshot.ActiveView;
        const targetView: InboxViewKey = isDesktopInboxFolderView(currentView)
            ? currentView
            : currentView === 'calendar'
              ? (this.lastDesktopInboxView ?? 'inbox')
              : 'inbox';
        const viewChanged = currentView !== targetView;
        const schedulingChanged = this.snapshot.SchedulingOpen;
        if (!viewChanged && !schedulingChanged) return;
        this.publishSnapshot({
            ...this.snapshot,
            ActiveView: targetView,
            SchedulingOpen: false,
        });
        if (viewChanged) {
            void QueueMobileInboxUserSettingsPatch({
                ActiveView: targetView,
                SchedulingOpen: false,
            });
        } else {
            void QueueMobileInboxUserSettingsPatch({ SchedulingOpen: false });
        }
    }

    /**
     * Updates persisted active navigation view in `UserInfoEngine.Instance`.
     * Preserves desktop folder keys (`sent`, `archive`, `starred`, etc.) when Mobile requests `'inbox'`.
     */
    public SetActiveView(view: InboxViewKey, schedulingOpen: boolean = false): void {
        this.activeViewRev += 1;
        this.schedulingOpenRev += 1;
        const currentView = this.snapshot.ActiveView;
        if (isDesktopInboxFolderView(view)) {
            this.lastDesktopInboxView = view;
        } else if (view === 'calendar' && isDesktopInboxFolderView(currentView)) {
            this.lastDesktopInboxView = currentView;
        }
        const effectiveView: InboxViewKey =
            view === 'inbox' && isDesktopInboxFolderView(currentView)
                ? currentView
                : view === 'inbox' && currentView === 'calendar' && this.lastDesktopInboxView
                  ? this.lastDesktopInboxView
                  : view;
        const viewChanged = this.snapshot.ActiveView !== effectiveView;
        const schedulingChanged = this.snapshot.SchedulingOpen !== schedulingOpen;
        if (!viewChanged && !schedulingChanged) return;
        this.publishSnapshot({
            ...this.snapshot,
            ActiveView: effectiveView,
            SchedulingOpen: schedulingOpen,
        });
        if (viewChanged) {
            void QueueMobileInboxUserSettingsPatch({
                ActiveView: effectiveView,
                SchedulingOpen: schedulingOpen,
            });
        } else {
            void QueueMobileInboxUserSettingsPatch({ SchedulingOpen: schedulingOpen });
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
        this.publishSnapshot({
            ...this.snapshot,
            State: { ...this.snapshot.State, SelectedThreadKey: threadKey },
        });
    }

    /** Dismisses any active missing-thread deep-link notice. */
    public DismissMissingThreadNotice(): void {
        if (!this.snapshot.MissingThreadNotice) return;
        this.publishSnapshot({ ...this.snapshot, MissingThreadNotice: null });
    }

    /**
     * Marks a thread read or unread optimistically, synchronizing unread badge counts
     * immediately and persisting to MJ (rolling back cleanly on error).
     */

    /** Optimistically toggles thread star and persists via `Inbox.SetStarred`, rolling back on failure. */
    public async ToggleThreadStarred(
        threadKey: string,
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<boolean> {
        const cleanKey = threadKey.trim();
        if (!cleanKey) return false;
        const target = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        const source = resolveThreadSource(target, this.snapshot.ActiveSource);
        if (source !== 'inbox') return false;
        const nextIsStarred = !(target?.IsStarred ?? false);

        const nextState = ToggleInboxThreadStarred(this.snapshot.State, cleanKey);
        if (nextState !== this.snapshot.State) {
            this.syncActiveCacheAndPublish({ ...this.snapshot, State: nextState });
        }

        const gen = this.storeGen;
        try {
            await SetUnifiedInboxThreadStarredInMJ(cleanKey, nextIsStarred, provider, contextUser);
            return true;
        } catch (err) {
            if (this.storeGen === gen) {
                const message =
                    err instanceof Error && err.message.trim()
                        ? err.message.trim()
                        : 'Could not update starred status.';
                const rolledBack = ToggleInboxThreadStarred(this.snapshot.State, cleanKey);
                this.syncActiveCacheAndPublish({
                    ...this.snapshot,
                    State: { ...rolledBack, LastError: message },
                });
            }
            return false;
        }
    }

    /** Persists Confirm/Dismiss feedback on all merged `MJ: Inbox Entity Links` rows via `Inbox.SubmitLinkFeedback`. */
    public async SubmitEntityLinkFeedback(
        threadKey: string,
        link: InboxLinkedEntity,
        action: 'confirm' | 'dismiss',
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<boolean> {
        const cleanKey = threadKey.trim();
        const targetLinkIds =
            link.LinkIDs && link.LinkIDs.length > 0
                ? link.LinkIDs
                : link.LinkID
                  ? [link.LinkID]
                  : [];
        if (!cleanKey || targetLinkIds.length === 0) return false;
        const targetThread = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        const targetEntityLower = link.EntityName.trim().toLowerCase();
        const targetRecordLower = link.RecordID.trim().toLowerCase();
        const priorStatesByIdx = new Map<number, { Confirmed?: boolean; Dismissed?: boolean }>();
        (targetThread?.LinkedEntities ?? []).forEach((l, idx) => {
            if (
                l.EntityName.trim().toLowerCase() === targetEntityLower &&
                l.RecordID.trim().toLowerCase() === targetRecordLower
            ) {
                priorStatesByIdx.set(idx, { Confirmed: l.Confirmed, Dismissed: l.Dismissed });
            }
        });

        const optimistic = UpdateInboxEntityLinkStatus(
            this.snapshot.State,
            cleanKey,
            link.EntityName,
            link.RecordID,
            action,
        );
        if (optimistic !== this.snapshot.State) {
            this.syncActiveCacheAndPublish({ ...this.snapshot, State: optimistic });
        }

        const gen = this.storeGen;
        const settled = await Promise.allSettled(
            targetLinkIds.map((linkId) =>
                SubmitUnifiedInboxLinkFeedbackInMJ(linkId, action, provider, contextUser),
            ),
        );
        const failedIds: string[] = [];
        let firstErrorMessage: string | null = null;
        settled.forEach((outcome, i) => {
            if (outcome.status === 'rejected') {
                const id = targetLinkIds[i];
                if (id) failedIds.push(id);
                if (!firstErrorMessage) {
                    const err = outcome.reason;
                    firstErrorMessage =
                        err instanceof Error && err.message.trim()
                            ? err.message.trim()
                            : 'Could not save connected record feedback.';
                }
            }
        });
        if (failedIds.length === 0) {
            return true;
        }
        if (this.storeGen === gen) {
            // Reconcile ONLY the affected link against CURRENT state, keeping only the failed LinkIDs for retry.
            const current = this.snapshot.State;
            const patchedThreads = current.Threads.map((t) => {
                if (!UUIDsEqual(t.ThreadKey, cleanKey)) return t;
                return {
                    ...t,
                    LinkedEntities: t.LinkedEntities.map((l, idx) => {
                        if (
                            l.EntityName.trim().toLowerCase() !== targetEntityLower ||
                            l.RecordID.trim().toLowerCase() !== targetRecordLower
                        ) {
                            return l;
                        }
                        const prior = priorStatesByIdx.get(idx);
                        return {
                            ...l,
                            LinkID: failedIds[0] ?? l.LinkID,
                            LinkIDs: failedIds,
                            Confirmed: prior?.Confirmed,
                            Dismissed: prior?.Dismissed,
                        };
                    }),
                };
            });
            this.syncActiveCacheAndPublish({
                ...this.snapshot,
                State: {
                    ...current,
                    Threads: patchedThreads,
                    LastError: firstErrorMessage ?? 'Could not save connected record feedback.',
                },
            });
        }
        return false;
    }

    public async MarkThreadRead(
        threadKey: string,
        isRead: boolean,
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<boolean> {
        const cleanKey = threadKey.trim();
        if (!cleanKey) return false;
        const target = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        const source = resolveThreadSource(target, this.snapshot.ActiveSource);
        const previousIsRead = target ? !target.IsUnread : !isRead;

        const nextState = MarkInboxThreadReadState(this.snapshot.State, cleanKey, isRead);
        if (nextState !== this.snapshot.State) {
            this.syncActiveCacheAndPublish({ ...this.snapshot, State: nextState });
        }

        const gen = this.storeGen;
        try {
            if (this.customMarkReadHandler) {
                await this.customMarkReadHandler(cleanKey, isRead, source);
            } else if (source === 'inbox') {
                await MarkUnifiedInboxThreadReadInMJ(cleanKey, isRead, provider, contextUser);
            } else {
                await MarkNotificationReadInMJ(cleanKey, isRead, provider, contextUser);
            }
            return true;
        } catch (err) {
            if (this.storeGen === gen) {
                const message =
                    err instanceof Error && err.message.trim()
                        ? err.message.trim()
                        : 'Could not update read status.';
                const rolledBack = MarkInboxThreadReadState(
                    this.snapshot.State,
                    cleanKey,
                    previousIsRead,
                );
                this.syncActiveCacheAndPublish({
                    ...this.snapshot,
                    State: { ...rolledBack, LastError: message },
                });
            }
            return false;
        }
    }

    /**
     * Ensures a deep-linked thread key (`inbox/:threadKey`) is visible and highlighted:
     * 1. If already present in `State.Threads`, highlights it immediately.
     * 2. If absent from `State.Threads`, refreshes live inbox threads from MJ.
     * 3. If still absent after refresh, looks up the row directly by ID (checking Unified Inbox
     *    first when installed, then notifications) and injects it or publishes a clear notice.
     */
    public async EnsureThreadVisible(
        threadKey: string,
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
        options?: { readonly PreferredSource?: InboxDataSourceMode },
    ): Promise<EnsureInboxThreadResult> {
        const cleanKey = threadKey.trim();
        if (!cleanKey) {
            return 'not_found';
        }
        const seq = ++this.ensureSeq;
        this.SetSelectedThreadKey(cleanKey);

        const preferredSource = options?.PreferredSource;
        if (preferredSource) {
            if (this.snapshot.Loaded) {
                await this.SetActiveSource(preferredSource);
                if (seq !== this.ensureSeq) {
                    return 'not_found';
                }
            } else {
                // Cold start before first Refresh: preserve preferred source so Refresh selects it
                // as soon as tenant capabilities are detected.
                this.userSelectedSource = preferredSource;
            }
        }

        const existing = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        if (existing) {
            this.revealThreadInSnapshot(existing);
            return 'found';
        }

        if (this.snapshot.MissingThreadNotice) {
            this.publishSnapshot({ ...this.snapshot, MissingThreadNotice: null });
        }

        await this.Refresh(provider, contextUser);
        if (seq !== this.ensureSeq) {
            return 'not_found';
        }

        if (preferredSource && this.snapshot.ActiveSource !== preferredSource) {
            await this.SetActiveSource(preferredSource);
            if (seq !== this.ensureSeq) {
                return 'not_found';
            }
        }

        const refreshedMatch = findThreadByKey(this.snapshot.State.Threads, cleanKey);
        if (refreshedMatch) {
            this.revealThreadInSnapshot(refreshedMatch);
            return 'found';
        }

        if (this.snapshot.Loaded && !this.snapshot.Available) {
            return 'unavailable';
        }

        const lookup = await this.lookupThreadByIdForSource(
            cleanKey,
            this.snapshot.ActiveSource,
            provider,
            contextUser,
        );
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
        kind: InboxTriageActionKind,
        nowMs: number = Date.now(),
    ): void {
        const currentTarget = this.snapshot.State.Threads.find((t) =>
            UUIDsEqual(t.ThreadKey, threadKey),
        );
        if (kind === 'archive' && currentTarget && !CanArchiveInboxThread(currentTarget)) {
            return;
        }
        if (kind === 'delete' && (!currentTarget || !CanDeleteInboxThread(currentTarget))) {
            return;
        }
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
        this.syncActiveCacheAndPublish({ ...this.snapshot, State: nextState });
        this.armCommitTimer(INBOX_UNDO_WINDOW_MS);
    }

    /**
     * Undoes the active pending triage action if still within the 10-second Undo window.
     * If a late tap arrives after `ExpiresAtMs`, commits the expired action immediately.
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
            this.syncActiveCacheAndPublish({ ...this.snapshot, State: restoredState });
        }
    }

    /**
     * Immediately flushes any armed 10-second Undo triage action AND awaits every earlier
     * in-flight persistence call so no background commit can be orphaned.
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
     * Finalizes the active pending undo action and persists it through either the configured
     * test commit handler or the real backing source (`CommitUnifiedInboxTriageActionToMJ` for
     * `MJ: Inbox Threads`, `CommitInboxTriageActionToMJ` for `MJ: User Notifications`).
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
        const source = resolveThreadSource(pending.Thread, this.snapshot.ActiveSource);

        this.publishSnapshot({
            ...this.snapshot,
            State: CommitPendingInboxUndo(this.snapshot.State),
        });

        const normalizedKey = NormalizeUUID(pending.Thread.ThreadKey);
        const gen = this.storeGen;
        this.inFlightTriagedKeys.set(normalizedKey, pending.Kind);

        const work = (async (): Promise<boolean> => {
            try {
                await this.executeTriageCommit(pending.Thread.ThreadKey, pending.Kind, source);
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
                    this.syncActiveCacheAndPublish({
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
        const merged: MobileInboxStoreSnapshot = { ...this.snapshot, ...next };
        if (merged.ActiveSource === 'inbox') {
            this.unifiedInboxCache = {
                Available: merged.Available,
                Threads: merged.State.Threads,
                Error: merged.Error,
            };
        } else {
            this.notificationsCache = {
                Available: merged.Available,
                Threads: merged.State.Threads,
                Error: merged.Error,
            };
        }
        const computedActiveUnread = ComputeInboxUnreadCount(merged.State.Threads);
        this.publishSnapshot({
            ...merged,
            UnifiedInboxUnreadCount:
                next.UnifiedInboxUnreadCount ??
                (merged.ActiveSource === 'inbox'
                    ? computedActiveUnread
                    : merged.UnifiedInboxUnreadCount),
            NotificationsUnreadCount:
                next.NotificationsUnreadCount ??
                (merged.ActiveSource === 'notifications'
                    ? computedActiveUnread
                    : merged.NotificationsUnreadCount),
        });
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
        this.userSelectedSource = null;
        this.unifiedInboxCache = createEmptySourceSlice();
        this.notificationsCache = createEmptySourceSlice();
        this.customCommitHandler = null;
        this.customMarkReadHandler = null;
        this.lastDesktopInboxView = null;
        this.filterRev = 0;
        this.unreadOnlyRev = 0;
        this.hasAttachmentsOnlyRev = 0;
        this.densityRev = 0;
        this.activeViewRev = 0;
        this.schedulingOpenRev = 0;
        this.publishSnapshot(createInitialSnapshot());
    }

    private async fetchSourceSlices(
        caps: { readonly HasUnifiedInbox: boolean; readonly HasNotifications: boolean },
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<{ readonly Unified: SourceSliceCache; readonly Notifications: SourceSliceCache }> {
        if (caps.HasUnifiedInbox && caps.HasNotifications) {
            const [unified, notifications] = await Promise.all([
                LoadUnifiedInboxThreadsFromMJ(provider, contextUser),
                LoadInboxThreadsFromMJ(provider, contextUser),
            ]);
            return { Unified: unified, Notifications: notifications };
        }
        if (caps.HasUnifiedInbox) {
            const unified = await LoadUnifiedInboxThreadsFromMJ(provider, contextUser);
            return { Unified: unified, Notifications: createEmptySourceSlice() };
        }
        const notifications: LoadInboxThreadsResult = await LoadInboxThreadsFromMJ(
            provider,
            contextUser,
        );
        return { Unified: createEmptySourceSlice(), Notifications: notifications };
    }

    private resolveActiveSource(
        hasUnified: boolean,
        hasNotifications: boolean,
    ): InboxDataSourceMode {
        if (this.userSelectedSource === 'notifications' && hasNotifications) {
            return 'notifications';
        }
        if (this.userSelectedSource === 'inbox' && hasUnified) {
            return 'inbox';
        }
        return hasUnified ? 'inbox' : 'notifications';
    }

    private async executeTriageCommit(
        threadKey: string,
        kind: InboxTriageActionKind,
        source: InboxDataSourceMode,
    ): Promise<void> {
        if (this.customCommitHandler) {
            await this.customCommitHandler(threadKey, kind);
            return;
        }
        if (kind === 'delete') {
            if (source === 'inbox') {
                await DeleteUnifiedInboxThreadInMJ(threadKey);
                return;
            }
            throw new Error('Deleting notifications is not supported.');
        }
        if (source === 'inbox') {
            await CommitUnifiedInboxTriageActionToMJ(threadKey, kind);
            return;
        }
        await CommitInboxTriageActionToMJ(threadKey, kind);
    }

    private async lookupThreadByIdForSource(
        cleanKey: string,
        source: InboxDataSourceMode,
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<LoadInboxThreadByIdResult> {
        if (source === 'inbox') {
            return LoadUnifiedInboxThreadByIdFromMJ(cleanKey, provider, contextUser);
        }
        return LoadInboxThreadByIdFromMJ(cleanKey, provider, contextUser);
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
            } else if (inFlightUndo.Kind === 'snooze') {
                snoozedKeys.push(inFlightUndo.Thread.ThreadKey);
            }
        }
        for (const [normKey, kind] of this.inFlightTriagedKeys.entries()) {
            excludedKeys.add(normKey);
            if (kind === 'archive') {
                archivedKeys.push(normKey);
            } else if (kind === 'snooze') {
                snoozedKeys.push(normKey);
            }
        }
        for (const [normKey, entry] of this.settledTriagedKeys.entries()) {
            if (entry.SettledAtRefreshSeq >= seq) {
                excludedKeys.add(normKey);
                if (entry.Kind === 'archive') {
                    archivedKeys.push(normKey);
                } else if (entry.Kind === 'snooze') {
                    snoozedKeys.push(normKey);
                }
            } else {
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
        activeSource: InboxDataSourceMode,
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

        let lookup: LoadInboxThreadByIdResult;
        try {
            lookup = await this.lookupThreadByIdForSource(
                candidate.ThreadKey,
                activeSource,
                provider,
                contextUser,
            );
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
        const alreadyPresent =
            findThreadByKey(this.snapshot.State.Threads, thread.ThreadKey) !== undefined;
        const nextThreads = alreadyPresent
            ? this.snapshot.State.Threads
            : [thread, ...this.snapshot.State.Threads];
        this.syncActiveCacheAndPublish({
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
        lookup: LoadInboxThreadByIdResult,
    ): EnsureInboxThreadResult {
        if (lookup.Status === 'found') {
            this.revealThreadInSnapshot(lookup.Thread);
            return 'found';
        }
        if (lookup.Status === 'archived') {
            this.publishSnapshot({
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
            this.publishSnapshot({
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
            this.publishSnapshot({
                ...this.snapshot,
                MissingThreadNotice: {
                    ThreadKey: cleanKey,
                    Reason: 'not_found',
                    Message: lookup.Error || 'This item is no longer in your inbox.',
                },
            });
            return 'unavailable';
        }
        this.publishSnapshot({
            ...this.snapshot,
            MissingThreadNotice: {
                ThreadKey: cleanKey,
                Reason: 'not_found',
                Message: 'This item is no longer in your inbox.',
            },
        });
        return 'not_found';
    }

    private syncActiveCacheAndPublish(next: MobileInboxStoreSnapshot): void {
        const activeUnread = ComputeInboxUnreadCount(next.State.Threads);
        if (next.ActiveSource === 'inbox') {
            this.unifiedInboxCache = { ...this.unifiedInboxCache, Threads: next.State.Threads };
            this.publishSnapshot({ ...next, UnifiedInboxUnreadCount: activeUnread });
            return;
        }
        this.notificationsCache = { ...this.notificationsCache, Threads: next.State.Threads };
        this.publishSnapshot({ ...next, NotificationsUnreadCount: activeUnread });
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

    private publishSnapshot(next: MobileInboxStoreSnapshot): void {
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
    return snapshot.HasUnifiedInbox
        ? snapshot.UnifiedInboxUnreadCount
        : ComputeInboxUnreadCount(snapshot.State.Threads);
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
    let lastState: AppStateStatus = AppState.currentState;
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
        if (nextState === 'background' || nextState === 'inactive') {
            void MobileInboxStore.Instance.FlushPendingCommit();
            void FlushMobileInboxUserSettings().catch(() => undefined);
        } else if (
            nextState === 'active' &&
            (lastState === 'background' || lastState === 'inactive')
        ) {
            options?.OnForeground?.();
        }
        lastState = nextState;
    });
    return () => {
        subscription?.remove?.();
    };
}
