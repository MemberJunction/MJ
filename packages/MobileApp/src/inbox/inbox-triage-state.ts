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
export type InboxChannel = 'outlook' | 'email' | 'slack' | 'teams' | 'sms' | 'in-app';

/** AI/deterministic triage priority on Unified Inbox threads. */
export type InboxPriority = 'Urgent' | 'High' | 'Normal' | 'Low';

/** Active data source displayed by the Mobile Inbox surface. */
export type InboxDataSourceMode = 'inbox' | 'notifications';

/** Top-level inbox filter chips. */
export type InboxFilter = 'all' | 'unread' | 'outlook' | 'teams' | 'slack' | 'shared' | 'external';

/** Semantic link category driving the 3-color pill system. */
export type InboxSemanticLinkKind = 'entity' | 'document' | 'commitment';

/** Entity record, policy/document, or commitment linked to an inbox thread. */
export interface InboxLinkedEntity {
    /** Optional `MJ: Inbox Entity Links.ID` for server-backed Confirm/Dismiss feedback. */
    readonly LinkID?: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Label: string;
    /** Optional 3-color semantic category (`'entity'` blue, `'document'` violet, `'commitment'` amber). */
    readonly SemanticKind?: InboxSemanticLinkKind;
    /** Optional authority/origin subtitle (e.g., `'Dropbox · /Governance/Policy_v4.2.pdf'`). */
    readonly SourcePath?: string;
    /** Optional concise explanation of why MJ linked this record/policy. */
    readonly Rationale?: string;
    /** Optional confidence percentage (0-100). */
    readonly Confidence?: number;
    /** Optional key-value metadata rows displayed in the Connected Records sheet. */
    readonly MetadataRows?: ReadonlyArray<{ readonly Label: string; readonly Value: string }>;
    /** True once the user taps Confirm Link. */
    readonly Confirmed?: boolean;
    /** True once the user taps Dismiss. */
    readonly Dismissed?: boolean;
}

/** Lightweight attachment preview card rendered inside MobileInboxThreadDetail. */
export interface InboxAttachmentPreviewItem {
    readonly ID: string;
    readonly FileName: string;
    readonly MimeType: string;
    readonly SizeLabel: string;
    readonly PreviewSummary?: string;
}

/** Lightweight meeting-invite card payload attached to an inbox thread/message. */
export interface InboxThreadMeetingInvite {
    readonly MessageID: string;
    readonly AccountID?: string | null;
    readonly CalendarID?: string | null;
    readonly ExternalEventID?: string | null;
    readonly Title: string;
    readonly StartIso: string;
    readonly EndIso: string;
    readonly TimeBadgeLabel?: string;
    readonly Location?: string | null;
    readonly AttendeeCount?: number;
    readonly JoinUrl?: string | null;
    readonly JoinProviderLabel?: string | null;
    readonly MyResponseStatus?: 'None' | 'Accepted' | 'Tentative' | 'Declined';
    /** True when the event was cancelled (hides Join & RSVP controls). */
    readonly IsCancelled?: boolean;
    /** False when the user cannot respond (e.g. organizer copy, response notice, or cancellation). */
    readonly CanRespond?: boolean;
}

/** Provider-declared capability flags attached to a Mobile Inbox thread (zero hardcoded vendor checks). */
export interface InboxThreadCapabilities {
    readonly SupportsArchive: boolean;
    readonly SupportsDelete?: boolean;
    readonly SupportsTrash?: boolean;
    readonly SupportsRestoreFromTrash?: boolean;
    readonly SupportsEmptyTrash?: boolean;
}

/** One triageable inbox thread item (backed by `MJ: Inbox Threads` or `MJ: User Notifications`). */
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
    /** Backing source that produced this row (`'inbox'` for `MJ: Inbox Threads`, `'notifications'` for fallback). */
    readonly Source?: InboxDataSourceMode;
    /** Triage priority (`Urgent`, `High`, `Normal`, `Low`) from `MJ: Inbox Threads`. */
    readonly Priority?: InboxPriority | null;
    /** Connected inbox account ID for reply/send actions. */
    readonly AccountID?: string | null;
    /** Total messages in this thread when backed by `MJ: Inbox Threads`. */
    readonly MessageCount?: number;
    /** Unread message count within this thread when backed by `MJ: Inbox Threads`. */
    readonly UnreadCount?: number;
    /** True when the thread is flagged as needing a reply. */
    readonly NeedsReply?: boolean;
    /** True when the thread is starred. */
    readonly IsStarred?: boolean;
    /** Optional short triage summary when populated on the thread row. */
    readonly TriageSummary?: string | null;
    /** Optional triage category name when populated on the thread row. */
    readonly TriageCategory?: string | null;
    /** Optional meeting invite attached to this thread (powers inline RSVP + conflict bar). */
    readonly MeetingInvite?: InboxThreadMeetingInvite | null;
    /** Optional attachment preview items surfaced in the thread reader. */
    readonly Attachments?: readonly InboxAttachmentPreviewItem[];
    /** Provider-declared capability flags controlling Archive/Delete/Trash affordances. */
    readonly Capabilities?: InboxThreadCapabilities;
}

/**
 * Returns `true` when the thread's provider capability metadata permits archiving.
 * Strictly capability-driven (zero hardcoded provider names).
 */
export function CanArchiveInboxThread(
    thread: Pick<InboxThreadItem, 'Capabilities'> | null | undefined,
): boolean {
    if (!thread) return false;
    if (thread.Capabilities && typeof thread.Capabilities.SupportsArchive === 'boolean') {
        return thread.Capabilities.SupportsArchive;
    }
    return true;
}

/**
 * Returns `true` when the thread's provider capability metadata permits deleting.
 * Fails closed (`false`) unless the provider explicitly declares `SupportsDelete: true`.
 */
export function CanDeleteInboxThread(
    thread: Pick<InboxThreadItem, 'Capabilities'> | null | undefined,
): boolean {
    return Boolean(thread?.Capabilities?.SupportsDelete === true);
}

/** One message inside an `MJ: Inbox Threads` conversation (`MJ: Inbox Messages`). */
export interface InboxMessageItem {
    readonly ID: string;
    readonly ThreadID: string;
    readonly Direction: 'Inbound' | 'Outbound';
    readonly MessageKind: string;
    readonly SourceChannelKind: InboxChannel;
    readonly SenderName: string;
    readonly SenderAddress: string | null;
    readonly Subject: string;
    readonly BodyText: string;
    readonly ReceivedAtIso: string | null;
    readonly ReceivedLabel: string;
    readonly IsRead: boolean;
    readonly IsDraft: boolean;
    readonly OutboxState: string | null;
}

/** Triage action kinds supported by Mobile Inbox 1-tap actions and 10-second Undo. */
export type InboxTriageActionKind = 'archive' | 'snooze' | 'delete';

/** Pending 1-tap triage action eligible for 10-second Undo. */
export interface InboxUndoAction {
    readonly Kind: InboxTriageActionKind;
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
    outlook: 'Outlook',
    email: 'Email',
    slack: 'Slack',
    teams: 'Teams',
    sms: 'SMS',
    'in-app': 'In-App',
};

/**
 * Normalizes a raw channel or source-channel-kind label (from `MJ: Inbox Messages`,
 * `MJ: Inbox Channel Types`, or notification metadata) into a canonical {@link InboxChannel}.
 */
export function NormalizeInboxChannel(raw: string | null | undefined): InboxChannel {
    const normalized = (raw ?? '').trim().toLowerCase();
    if (!normalized) return 'email';
    if (
        normalized === 'outlook' ||
        normalized.includes('outlook') ||
        normalized.includes('office 365') ||
        normalized.includes('o365') ||
        normalized.includes('microsoft 365') ||
        normalized.includes('exchange')
    ) {
        return 'outlook';
    }
    if (normalized === 'teams' || normalized.includes('teams')) {
        return 'teams';
    }
    if (normalized === 'slack' || normalized.includes('slack')) {
        return 'slack';
    }
    if (normalized === 'sms' || normalized === 'text' || normalized.includes('twilio')) {
        return 'sms';
    }
    if (
        normalized === 'in-app' ||
        normalized === 'inapp' ||
        normalized === 'native' ||
        normalized.includes('notification')
    ) {
        return 'in-app';
    }
    return 'email';
}

/** Normalizes a raw `TriagePriority` value into a canonical {@link InboxPriority} or `null`. */
export function NormalizeInboxPriority(raw: string | null | undefined): InboxPriority | null {
    const normalized = (raw ?? '').trim().toLowerCase();
    switch (normalized) {
        case 'urgent':
            return 'Urgent';
        case 'high':
            return 'High';
        case 'normal':
            return 'Normal';
        case 'low':
            return 'Low';
        default:
            return null;
    }
}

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
        case 'outlook':
            return threads.filter((t) => t.Channel === 'outlook' || t.Channel === 'email');
        case 'teams':
            return threads.filter((t) => t.Channel === 'teams');
        case 'slack':
            return threads.filter((t) => t.Channel === 'slack');
        case 'external':
            return threads.filter((t) => t.IsExternal);
        case 'all':
        default:
            return [...threads];
    }
}

/** Filters threads by both active chip filter and free-text search query (subject, sender, preview, linked labels). */
export function FilterInboxThreadsWithQuery(
    threads: readonly InboxThreadItem[],
    filter: InboxFilter,
    query: string,
): InboxThreadItem[] {
    const byChip = FilterInboxThreads(threads, filter);
    const q = query.trim().toLowerCase();
    if (!q) return byChip;
    return byChip.filter(
        (t) =>
            t.Subject.toLowerCase().includes(q) ||
            t.SenderName.toLowerCase().includes(q) ||
            t.Preview.toLowerCase().includes(q) ||
            t.LinkedEntities.some((l) => !l.Dismissed && l.Label.toLowerCase().includes(q)),
    );
}

/** Toggles starred state on one thread (used by left-swipe Star action). */
export function ToggleInboxThreadStarred(
    state: InboxTriageState,
    threadKey: string,
): InboxTriageState {
    let changed = false;
    const nextThreads = state.Threads.map((t) => {
        if (t.ThreadKey !== threadKey) return t;
        changed = true;
        return { ...t, IsStarred: !t.IsStarred };
    });
    return changed ? { ...state, Threads: nextThreads, LastError: null } : state;
}

/** Marks a linked record Confirmed or Dismissed inside a thread (used by Connected Records sheet). */
export function UpdateInboxEntityLinkStatus(
    state: InboxTriageState,
    threadKey: string,
    entityName: string,
    recordId: string,
    action: 'confirm' | 'dismiss',
): InboxTriageState {
    let changed = false;
    const nextThreads = state.Threads.map((t) => {
        if (t.ThreadKey !== threadKey) return t;
        const nextLinks = t.LinkedEntities.map((link) => {
            if (link.EntityName !== entityName || link.RecordID !== recordId) return link;
            changed = true;
            return action === 'confirm'
                ? { ...link, Confirmed: true, Dismissed: false }
                : { ...link, Dismissed: true, Confirmed: false };
        });
        return { ...t, LinkedEntities: nextLinks };
    });
    return changed ? { ...state, Threads: nextThreads, LastError: null } : state;
}

/** Computes counts for every filter chip in one pass. */
export function ComputeInboxFilterCounts(
    threads: readonly InboxThreadItem[],
): Readonly<Record<InboxFilter, number>> {
    let unread = 0;
    let outlook = 0;
    let teams = 0;
    let slack = 0;
    let shared = 0;
    let external = 0;
    for (const thread of threads) {
        if (thread.IsUnread) unread += 1;
        if (thread.Channel === 'outlook' || thread.Channel === 'email') outlook += 1;
        if (thread.Channel === 'teams') teams += 1;
        if (thread.Channel === 'slack') slack += 1;
        if (thread.IsShared) shared += 1;
        if (thread.IsExternal) external += 1;
    }
    return {
        all: threads.length,
        unread,
        outlook,
        teams,
        slack,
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

/** Applies a 1-tap Archive, Snooze, or Delete triage action and arms the 10-second Undo banner. */
export function ApplyInboxTriageAction(
    state: InboxTriageState,
    threadKey: string,
    kind: InboxTriageActionKind,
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

/** Updates a single thread's read/unread state immutably inside {@link InboxTriageState}. */
export function MarkInboxThreadReadState(
    state: InboxTriageState,
    threadKey: string,
    isRead: boolean,
): InboxTriageState {
    const targetLower = threadKey.trim().toLowerCase();
    let changed = false;
    const nextThreads = state.Threads.map((thread) => {
        if (thread.ThreadKey.trim().toLowerCase() !== targetLower) {
            return thread;
        }
        const nextUnread = !isRead;
        const nextUnreadCount = isRead ? 0 : Math.max(1, thread.UnreadCount ?? 1);
        if (thread.IsUnread === nextUnread && thread.UnreadCount === nextUnreadCount) {
            return thread;
        }
        changed = true;
        return {
            ...thread,
            IsUnread: nextUnread,
            UnreadCount: nextUnreadCount,
        };
    });
    if (!changed) return state;
    return { ...state, Threads: nextThreads, LastError: null };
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
