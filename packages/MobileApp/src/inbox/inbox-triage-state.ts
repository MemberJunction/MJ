/**
 * @fileoverview Pure L0 state engine for the Mobile Unified Inbox triage surface.
 *
 * Zero React, zero React Native, zero `@memberjunction/core` dependencies — completely
 * testable in pure Node and reusable across L1/L5 mobile views. Enforces the
 * Zero-Agent-Coupling rule: 0px AI chrome when no optional agent extension is enabled.
 * Ships ZERO hardcoded sample threads in production (initial threads default to `[]`).
 */

/** 10-second undo grace window after a 1-tap archive or snooze triage action. */
export const INBOX_UNDO_WINDOW_MS = 10_000; // 10s user undo grace period before finalizing triage action

/** Default snooze duration when tapping 1-tap Snooze on mobile. */
export const DEFAULT_INBOX_SNOOZE_HOURS = 3; // 3-hour mobile quick-snooze default

/** Supported multi-channel inbox sources. */
export type InboxChannel = 'email' | 'slack' | 'teams' | 'sms' | 'in-app';

/** Top-level inbox filter chips. */
export type InboxFilter = 'all' | 'unread' | 'shared' | 'external';

/** Entity record linked to an inbox thread (renders as a tappable pill). */
export interface InboxLinkedEntity {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Label: string;
}

/** One triageable inbox thread item. */
export interface InboxThreadItem {
    readonly ThreadKey: string;
    readonly Subject: string;
    readonly Preview: string;
    readonly SenderName: string;
    readonly Channel: InboxChannel;
    readonly ReceivedLabel: string;
    readonly IsUnread: boolean;
    readonly IsShared: boolean;
    readonly IsExternal: boolean;
    readonly LinkedEntities: readonly InboxLinkedEntity[];
}

/** Pending 1-tap triage action eligible for 10-second Undo. */
export interface InboxUndoAction {
    readonly Kind: 'archive' | 'snooze';
    readonly Thread: InboxThreadItem;
    readonly PreviousIndex: number;
    readonly ExpiresAtMs: number;
}

/** Immutable UI state snapshot for Mobile Unified Inbox triage. */
export interface InboxTriageState {
    readonly ActiveFilter: InboxFilter;
    readonly Threads: readonly InboxThreadItem[];
    readonly ArchivedThreadKeys: readonly string[];
    readonly SnoozedThreadKeys: readonly string[];
    readonly PendingUndo: InboxUndoAction | null;
    /** Zero-Agent-Coupling flag: `false` guarantees 0px AI chrome rendered anywhere. */
    readonly AiExtensionEnabled: boolean;
    readonly SelectedThreadKey: string | null;
    readonly LastError: string | null;
}

/** Human-readable display label for each channel badge pill. */
export const INBOX_CHANNEL_LABELS: Readonly<Record<InboxChannel, string>> = {
    email: 'Email',
    slack: 'Slack',
    teams: 'Teams',
    sms: 'SMS',
    'in-app': 'In-App',
};

/** Creates the initial {@link InboxTriageState} with Zero-Agent-Coupling enabled (`AiExtensionEnabled: false`). */
export function CreateInitialInboxState(options?: {
    readonly Threads?: readonly InboxThreadItem[];
    readonly AiExtensionEnabled?: boolean;
    readonly SelectedThreadKey?: string | null;
}): InboxTriageState {
    return {
        ActiveFilter: 'all',
        Threads: options?.Threads ? [...options.Threads] : [],
        ArchivedThreadKeys: [],
        SnoozedThreadKeys: [],
        PendingUndo: null,
        AiExtensionEnabled: options?.AiExtensionEnabled === true,
        SelectedThreadKey: options?.SelectedThreadKey ?? null,
        LastError: null,
    };
}

/** Filters inbox threads by the active triage chip (`all`, `unread`, `shared`, `external`). */
export function FilterInboxThreads(
    threads: readonly InboxThreadItem[],
    filter: InboxFilter,
): InboxThreadItem[] {
    switch (filter) {
        case 'unread':
            return threads.filter((t) => t.IsUnread);
        case 'shared':
            return threads.filter((t) => t.IsShared);
        case 'external':
            return threads.filter((t) => t.IsExternal);
        case 'all':
        default:
            return [...threads];
    }
}

/** Computes counts for every filter chip in one pass. */
export function ComputeInboxFilterCounts(
    threads: readonly InboxThreadItem[],
): Readonly<Record<InboxFilter, number>> {
    let unread = 0;
    let shared = 0;
    let external = 0;
    for (const thread of threads) {
        if (thread.IsUnread) unread += 1;
        if (thread.IsShared) shared += 1;
        if (thread.IsExternal) external += 1;
    }
    return {
        all: threads.length,
        unread,
        shared,
        external,
    };
}

/** Returns the count of unread threads for tab badge display. */
export function ComputeInboxUnreadCount(threads: readonly InboxThreadItem[]): number {
    let count = 0;
    for (const thread of threads) {
        if (thread.IsUnread) count += 1;
    }
    return count;
}

/** Switches the active inbox filter chip. */
export function SetInboxFilter(state: InboxTriageState, filter: InboxFilter): InboxTriageState {
    if (state.ActiveFilter === filter) return state;
    return { ...state, ActiveFilter: filter };
}

/** Applies a 1-tap Archive or Snooze triage action and arms the 10-second Undo banner. */
export function ApplyInboxTriageAction(
    state: InboxTriageState,
    threadKey: string,
    kind: 'archive' | 'snooze',
    nowMs: number = Date.now(),
): InboxTriageState {
    const idx = state.Threads.findIndex((t) => t.ThreadKey === threadKey);
    if (idx === -1) return state;
    const thread = state.Threads[idx];
    const remaining = [...state.Threads.slice(0, idx), ...state.Threads.slice(idx + 1)];
    return {
        ...state,
        Threads: remaining,
        ArchivedThreadKeys:
            kind === 'archive' ? [...state.ArchivedThreadKeys, threadKey] : state.ArchivedThreadKeys,
        SnoozedThreadKeys:
            kind === 'snooze' ? [...state.SnoozedThreadKeys, threadKey] : state.SnoozedThreadKeys,
        PendingUndo: {
            Kind: kind,
            Thread: thread,
            PreviousIndex: idx,
            ExpiresAtMs: nowMs + INBOX_UNDO_WINDOW_MS,
        },
        SelectedThreadKey: state.SelectedThreadKey === threadKey ? null : state.SelectedThreadKey,
        LastError: null,
    };
}

/** Reverses the pending 1-tap Archive/Snooze action if still within the 10-second Undo window. */
export function UndoInboxAction(
    state: InboxTriageState,
    nowMs: number = Date.now(),
): InboxTriageState {
    const pending = state.PendingUndo;
    if (!pending) return state;
    if (nowMs > pending.ExpiresAtMs) {
        return { ...state, PendingUndo: null };
    }
    const restored = [...state.Threads];
    const insertAt = Math.min(Math.max(0, pending.PreviousIndex), restored.length);
    restored.splice(insertAt, 0, pending.Thread);
    return {
        ...state,
        Threads: restored,
        ArchivedThreadKeys:
            pending.Kind === 'archive'
                ? state.ArchivedThreadKeys.filter((k) => k !== pending.Thread.ThreadKey)
                : state.ArchivedThreadKeys,
        SnoozedThreadKeys:
            pending.Kind === 'snooze'
                ? state.SnoozedThreadKeys.filter((k) => k !== pending.Thread.ThreadKey)
                : state.SnoozedThreadKeys,
        PendingUndo: null,
        LastError: null,
    };
}

/** Rolls back a committed triage action when backend persistence fails. */
export function RollbackInboxTriageAction(
    state: InboxTriageState,
    action: InboxUndoAction,
    errorMessage: string,
): InboxTriageState {
    const alreadyPresent = state.Threads.some((t) => t.ThreadKey === action.Thread.ThreadKey);
    const restored = alreadyPresent ? [...state.Threads] : [...state.Threads];
    if (!alreadyPresent) {
        const insertAt = Math.min(Math.max(0, action.PreviousIndex), restored.length);
        restored.splice(insertAt, 0, action.Thread);
    }
    return {
        ...state,
        Threads: restored,
        ArchivedThreadKeys:
            action.Kind === 'archive'
                ? state.ArchivedThreadKeys.filter((k) => k !== action.Thread.ThreadKey)
                : state.ArchivedThreadKeys,
        SnoozedThreadKeys:
            action.Kind === 'snooze'
                ? state.SnoozedThreadKeys.filter((k) => k !== action.Thread.ThreadKey)
                : state.SnoozedThreadKeys,
        PendingUndo:
            state.PendingUndo?.Thread.ThreadKey === action.Thread.ThreadKey ? null : state.PendingUndo,
        LastError: errorMessage,
    };
}

/** Commits (clears) the pending undo banner after the 10-second timer expires. */
export function CommitPendingInboxUndo(state: InboxTriageState): InboxTriageState {
    if (!state.PendingUndo) return state;
    return { ...state, PendingUndo: null };
}

/** Returns remaining whole seconds for the active Undo banner (0 when expired or absent). */
export function GetUndoRemainingSeconds(
    pending: InboxUndoAction | null,
    nowMs: number = Date.now(),
): number {
    if (!pending) return 0;
    const remainingMs = pending.ExpiresAtMs - nowMs;
    if (remainingMs <= 0) return 0;
    return Math.ceil(remainingMs / 1000);
}

/**
 * Explicit Zero-Agent-Coupling guard: returns `true` ONLY when an optional AI agent
 * extension is explicitly enabled for Inbox; otherwise `false` (0px AI chrome rendered).
 */
export function ShouldRenderInboxAiChrome(state: Pick<InboxTriageState, 'AiExtensionEnabled'>): boolean {
    return state.AiExtensionEnabled === true;
}
