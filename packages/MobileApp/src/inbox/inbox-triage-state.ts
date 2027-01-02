/**
 * @fileoverview Pure L0 state engine for the Mobile Unified Inbox triage surface.
 *
 * Zero React, zero React Native, zero `@memberjunction/core` dependencies — completely
 * testable in pure Node and reusable across L1/L5 mobile views. Enforces the
 * Zero-Agent-Coupling rule: 0px AI chrome when no optional agent extension is enabled.
 * Ships ZERO hardcoded sample threads in production (initial threads default to `[]`).
 */

import {
    ResolveInboxClientOpenTarget,
    ValidateSafeInboxClientOpenUrl,
    type InboxChannelTypeConfiguration,
    type InboxClientOpenTarget,
    type InboxThreadExternalOpenMeta,
} from '@memberjunction/inbox-core';

/** 10-second undo grace window after a 1-tap archive or snooze triage action. */
export const INBOX_UNDO_WINDOW_MS = 10_000; // 10s user undo grace period before finalizing triage action

/** Maximum inline linked-record pills rendered in the Mobile Thread Detail header before overflowing into the Connected sheet. */
export const MAX_INLINE_HEADER_LINK_PILLS = 2; // keeps mobile thread headers compact on large group chats while preserving quick 1-tap access

/** Safe raster base64 data URL pattern allowed for thread/channel custom icons on mobile. */
const SAFE_MOBILE_ICON_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;

/** Compact participant record shown in mobile thread headers and participant sheets. */
export interface InboxThreadParticipant {
    readonly Name: string;
    readonly Address?: string | null;
    readonly ExternalUserID?: string | null;
    readonly IsSelf?: boolean;
    readonly IsExternal?: boolean;
}

/** Compact summary computed for a thread's participant stack (e.g. `"Matt, Caitlin + 25"`). */
export interface InboxCompactParticipantSummary {
    readonly DisplayParticipants: readonly InboxThreadParticipant[];
    readonly AllParticipants: readonly InboxThreadParticipant[];
    readonly SummaryText: string;
    readonly TotalCount: number;
    readonly OverflowCount: number;
}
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
    /** All underlying `MJ: Inbox Entity Links.ID` values merged into this deduplicated record so Confirm/Dismiss applies to every row. */
    readonly LinkIDs?: readonly string[];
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
    /** Semantic kind of calendar/meeting message (`Request`, `Response`, `Cancellation`, `Update`). */
    readonly MeetingMessageType?: 'Request' | 'Response' | 'Cancellation' | 'Update';
    /** Specific decision sent on a Meeting Response notice (`Accepted` / `Tentative` / `Declined`). */
    readonly ResponseVerb?: 'Accepted' | 'Tentative' | 'Declined';
    /** Display name or email of the responder on a Meeting Response notice. */
    readonly ResponderName?: string | null;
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
    /** Original source kind before unsupported channels fall back to the email icon. */
    readonly RawSourceChannelKind?: string | null;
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
    /** Optional custom channel/team logo URL (`https://` or raster `data:image/*;base64,...`). */
    readonly ChannelIconUrl?: string | null;
    /** Canonical alias for custom thread/chat avatar logo URL. */
    readonly ThreadAvatarUrl?: string | null;
    /** Optional deduplicated thread participant list (powers compact mobile header stack & sheet). */
    readonly Participants?: readonly InboxThreadParticipant[];
    /** Optional parent Team / Workspace name for channel-threaded conversations. */
    readonly ContainerName?: string | null;
    /** Optional sub-container / channel name without leading `#`. */
    readonly SubContainerName?: string | null;
    /** Provider-assigned external thread identifier (`MJ: Inbox Threads.ProviderThreadID`). */
    readonly ProviderThreadID?: string | null;
    /** Channel provider driver class (e.g. `'TeamsDelegatedChannels'`, `'OutlookGraph'`, `'Slack'`). */
    readonly ChannelDriverClass?: string | null;
    /** Human-facing channel display name (e.g. `'Teams'`, `'Outlook'`, `'Slack'`). */
    readonly ChannelDisplayName?: string | null;
    /** Parsed `MJ: Inbox Channel Types.Configuration` JSONType object driving 2-tier Open-in-Client resolution. */
    readonly ChannelTypeConfiguration?: InboxChannelTypeConfiguration | null;
    /** Validated HTTPS web URL for opening this thread in the source provider. */
    readonly WebUrl?: string | null;
    /** Provider-agnostic external IDs surfaced for 2-tier Open-in-Client resolution. */
    readonly ExternalOpenMeta?: InboxThreadExternalOpenMeta | null;
    /** Connected account email/handle address (e.g. Gmail `authuser` parameter). */
    readonly AccountAddress?: string | null;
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

/** Minimal Linking interface accepted by {@link OpenInboxClientTargetOnMobile}. */
export interface MobileExternalLinkingAdapter {
    CanOpenURL(url: string): Promise<boolean>;
    OpenURL(url: string): Promise<unknown>;
}

/**
 * Resolves the "Open in `<Provider>`" target for a mobile {@link InboxThreadItem} + loaded messages
 * using the canonical L0 2-tier resolver (`@memberjunction/inbox-core`).
 */
export function ResolveMobileInboxClientOpenTarget(
    thread: InboxThreadItem,
    messages?: readonly InboxMessageItem[],
): InboxClientOpenTarget | null {
    const nonDrafts = (messages ?? []).filter((m) => !m.IsDraft);
    const latestMsg = nonDrafts[nonDrafts.length - 1] ?? null;
    const firstMsg = nonDrafts[0] ?? null;
    const webUrl = thread.WebUrl ?? latestMsg?.WebUrl ?? firstMsg?.WebUrl ?? null;
    const meta = thread.ExternalOpenMeta ?? null;
    const inferredDriverClass =
        thread.ChannelDriverClass ??
        (thread.Channel === 'outlook'
            ? 'OutlookGraph'
            : thread.Channel === 'slack'
              ? 'Slack'
              : thread.Channel === 'teams'
                ? (thread.ContainerName || thread.SubContainerName
                    ? 'TeamsDelegatedChannels'
                    : 'TeamsDelegatedChat')
                : null);

    return ResolveInboxClientOpenTarget({
        ChannelDriverClass: inferredDriverClass,
        ChannelDisplayName: thread.ChannelDisplayName ?? INBOX_CHANNEL_LABELS[thread.Channel],
        Configuration: thread.ChannelTypeConfiguration ?? null,
        WebUrl: webUrl,
        ExternalThreadID: thread.ProviderThreadID ?? null,
        ExternalMessageID:
            meta?.ExternalMessageID ??
            latestMsg?.ProviderMessageID ??
            firstMsg?.ProviderMessageID ??
            null,
        TeamID: meta?.TeamID ?? null,
        ChannelID: meta?.ChannelID ?? null,
        ChatID: meta?.ChatID ?? null,
        RootMessageID: meta?.RootMessageID ?? null,
        SpaceID: meta?.SpaceID ?? null,
        ThreadID: meta?.ThreadID ?? null,
        AccountAddress: thread.AccountAddress ?? null,
        IsDirectMessage: meta?.IsDirectMessage,
    });
}

/**
 * Opens an {@link InboxClientOpenTarget} on mobile via a `Linking`-compatible adapter, preferring
 * `NativeUrl` (when installed/openable) and falling back cleanly to `WebUrl`.
 * Every URL is strictly re-validated against the safe client-open scheme allowlist.
 */
export async function OpenInboxClientTargetOnMobile(
    target: InboxClientOpenTarget,
    linkingApi: MobileExternalLinkingAdapter,
): Promise<{ readonly Opened: boolean; readonly Url: string | null; readonly Mode: 'native' | 'web' | null }> {
    const nativeUrl = ValidateSafeInboxClientOpenUrl(target.NativeUrl, { RequireNativeScheme: true });
    const webUrl = ValidateSafeInboxClientOpenUrl(target.WebUrl, { RequireHttps: true });

    const tryNative = async (): Promise<{
        readonly Opened: boolean;
        readonly Url: string;
        readonly Mode: 'native';
    } | null> => {
        if (!nativeUrl) return null;
        try {
            const canOpenNative = await linkingApi.CanOpenURL(nativeUrl);
            if (canOpenNative) {
                await linkingApi.OpenURL(nativeUrl);
                return { Opened: true, Url: nativeUrl, Mode: 'native' };
            }
        } catch {
            // Native app unavailable or scheme blocked; fall back cleanly to HTTPS webUrl.
        }
        return null;
    };

    const tryWeb = async (): Promise<{
        readonly Opened: boolean;
        readonly Url: string;
        readonly Mode: 'web';
    } | null> => {
        if (!webUrl) return null;
        try {
            await linkingApi.OpenURL(webUrl);
            return { Opened: true, Url: webUrl, Mode: 'web' };
        } catch {
            return { Opened: false, Url: webUrl, Mode: 'web' };
        }
    };

    if (target.PreferNative === false) {
        const webRes = await tryWeb();
        if (webRes?.Opened) return webRes;
        const nativeRes = await tryNative();
        if (nativeRes?.Opened) return nativeRes;
        return webRes ?? { Opened: false, Url: null, Mode: null };
    }

    const nativeRes = await tryNative();
    if (nativeRes?.Opened) return nativeRes;

    const webRes = await tryWeb();
    if (webRes) return webRes;

    return { Opened: false, Url: null, Mode: null };
}

/** One message inside an `MJ: Inbox Threads` conversation (`MJ: Inbox Messages`). */
export interface InboxMessageItem {
    readonly ID: string;
    readonly ThreadID: string;
    /** Optional external provider message ID (`MJ: Inbox Messages.ProviderMessageID`). */
    readonly ProviderMessageID?: string | null;
    /** Optional validated HTTPS web URL for opening this message in the source provider. */
    readonly WebUrl?: string | null;
    readonly Direction: 'Inbound' | 'Outbound';
    readonly MessageKind: string;
    readonly SourceChannelKind: InboxChannel;
    /** Optional raw `MJ: Inbox Messages.SourceChannelKind` preserved for strict email vs chat modality checks. */
    readonly RawSourceChannelKind?: string | null;
    readonly SenderName: string;
    readonly SenderAddress: string | null;
    readonly Subject: string;
    readonly BodyText: string;
    /** Optional raw HTML email body preserved for safe sandboxed rich HTML rendering. */
    readonly BodyHTML?: string | null;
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

/** Marks a linked record Confirmed or Dismissed inside a thread (case-insensitive matching to stay consistent with deduplication). */
export function UpdateInboxEntityLinkStatus(
    state: InboxTriageState,
    threadKey: string,
    entityName: string,
    recordId: string,
    action: 'confirm' | 'dismiss',
): InboxTriageState {
    const threadLower = threadKey.trim().toLowerCase();
    const entityLower = entityName.trim().toLowerCase();
    const recordLower = recordId.trim().toLowerCase();
    let changed = false;
    const nextThreads = state.Threads.map((t) => {
        if (t.ThreadKey.trim().toLowerCase() !== threadLower) return t;
        const nextLinks = t.LinkedEntities.map((link) => {
            if (
                link.EntityName.trim().toLowerCase() !== entityLower ||
                link.RecordID.trim().toLowerCase() !== recordLower
            ) {
                return link;
            }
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
 * Validates and resolves a safe custom icon URL (`https://` or raster `data:image/*;base64,...`)
 * from `ChannelIconUrl` or `ThreadAvatarUrl`, checking each candidate independently so an
 * empty or unsafe `ChannelIconUrl` still falls back to a valid `ThreadAvatarUrl`.
 */
export function ResolveSafeMobileThreadIconUrl(
    thread: Pick<InboxThreadItem, 'ChannelIconUrl' | 'ThreadAvatarUrl'>,
): string | null {
    for (const candidate of [thread.ChannelIconUrl, thread.ThreadAvatarUrl]) {
        const trimmed = (candidate ?? '').trim();
        if (!trimmed) continue;
        if (/^https:\/\//i.test(trimmed) || SAFE_MOBILE_ICON_DATA_URL_RE.test(trimmed)) {
            return trimmed;
        }
    }
    return null;
}

const UUID_LIKE_LABEL_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRichDisplayLabel(label: string, recordId: string): boolean {
    const trimmed = label.trim();
    if (!trimmed) return false;
    if (trimmed.toLowerCase() === recordId.trim().toLowerCase()) return false;
    if (UUID_LIKE_LABEL_RE.test(trimmed)) return false;
    return true;
}

function scoreLinkedEntity(link: InboxLinkedEntity): number {
    let score = 0;
    if (link.Confirmed) score += 1000;
    if (!link.Dismissed) score += 200;
    if (isRichDisplayLabel(link.Label, link.RecordID)) score += 100;
    if (typeof link.Confidence === 'number' && Number.isFinite(link.Confidence)) {
        score += Math.min(100, Math.max(0, link.Confidence));
    }
    if (link.Rationale) score += 20;
    if (link.MetadataRows && link.MetadataRows.length > 0) score += 15;
    if (link.LinkID) score += 5;
    return score;
}

function collectUniqueLinkIds(a: InboxLinkedEntity, b?: InboxLinkedEntity): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | undefined): void => {
        const trimmed = (id ?? '').trim();
        if (!trimmed) return;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        out.push(trimmed);
    };
    add(a.LinkID);
    for (const id of a.LinkIDs ?? []) add(id);
    if (b) {
        add(b.LinkID);
        for (const id of b.LinkIDs ?? []) add(id);
    }
    return out;
}

/**
 * Deduplicates linked entity records by canonical `(EntityName, RecordID)` (case-insensitive)
 * so threads with many per-message `MJ: Inbox Entity Links` rows pointing to the same entity
 * record never render repeated duplicate pills. Preserves all underlying `LinkIDs` so Confirm
 * and Dismiss mutations propagate to every merged row on the server.
 */
export function DeduplicateInboxLinkedEntities(
    links: readonly InboxLinkedEntity[],
): InboxLinkedEntity[] {
    if (links.length === 0) return [];
    const byKey = new Map<string, InboxLinkedEntity>();
    for (const link of links) {
        const entityKey = link.EntityName.trim().toLowerCase();
        const recordKey = link.RecordID.trim().toLowerCase();
        if (!entityKey || !recordKey) continue;
        const key = `${entityKey}::${recordKey}`;
        const existing = byKey.get(key);
        if (!existing) {
            const ids = collectUniqueLinkIds(link);
            byKey.set(key, ids.length > 0 ? { ...link, LinkID: ids[0], LinkIDs: ids } : link);
            continue;
        }
        const preferred = scoreLinkedEntity(link) > scoreLinkedEntity(existing) ? link : existing;
        const secondary = preferred === link ? existing : link;
        const mergedIds = collectUniqueLinkIds(preferred, secondary);
        const bestLabel = isRichDisplayLabel(preferred.Label, preferred.RecordID)
            ? preferred.Label
            : isRichDisplayLabel(secondary.Label, secondary.RecordID)
              ? secondary.Label
              : preferred.Label || secondary.Label;
        byKey.set(key, {
            ...preferred,
            LinkID: mergedIds[0] ?? preferred.LinkID ?? secondary.LinkID,
            ...(mergedIds.length > 0 ? { LinkIDs: mergedIds } : {}),
            Label: bestLabel,
            SourcePath: preferred.SourcePath ?? secondary.SourcePath,
            Rationale: preferred.Rationale ?? secondary.Rationale,
            Confidence: preferred.Confidence ?? secondary.Confidence,
            MetadataRows:
                preferred.MetadataRows && preferred.MetadataRows.length > 0
                    ? preferred.MetadataRows
                    : secondary.MetadataRows,
            Confirmed: Boolean(preferred.Confirmed || secondary.Confirmed),
            Dismissed: Boolean(
                !preferred.Confirmed && !secondary.Confirmed && (preferred.Dismissed || secondary.Dismissed),
            ),
        });
    }
    return [...byKey.values()];
}

/**
 * Deduplicates thread participants by normalized `ExternalUserID`, `Address`, or unambiguous
 * display `Name` (so Teams message senders lacking an email address still merge cleanly into
 * `ExternalUserID`-keyed roster entries).
 */
export function DeduplicateInboxParticipants(
    participants: readonly InboxThreadParticipant[],
): InboxThreadParticipant[] {
    if (participants.length === 0) return [];
    const byKey = new Map<string, InboxThreadParticipant>();
    const addrToKey = new Map<string, string>();
    const extToKey = new Map<string, string>();
    const nameToKey = new Map<string, string | null>(); // null marks an ambiguous duplicate display name

    const registerName = (displayNameLower: string, targetKey: string): void => {
        if (!displayNameLower || displayNameLower.includes('@') || UUID_LIKE_LABEL_RE.test(displayNameLower)) {
            return;
        }
        if (!nameToKey.has(displayNameLower)) {
            nameToKey.set(displayNameLower, targetKey);
        } else if (nameToKey.get(displayNameLower) !== targetKey) {
            nameToKey.set(displayNameLower, null);
        }
    };

    for (const raw of participants) {
        const name = (raw.Name ?? '').trim();
        const addr = (raw.Address ?? '').trim();
        const ext = (raw.ExternalUserID ?? '').trim();
        const addrLower = addr.toLowerCase();
        const extLower = ext.toLowerCase();
        const nameLower = name.toLowerCase();
        if (!name && !addr && !ext) continue;

        let existingKey =
            (extLower ? extToKey.get(extLower) : undefined) ??
            (addrLower ? addrToKey.get(addrLower) : undefined);
        // When a Teams message sender has only a display name (no address/ExternalUserID),
        // or when an existing entry was name-only and we now receive an address/ExternalUserID,
        // merge by unambiguous display name.
        if (!existingKey && nameLower) {
            const byName = nameToKey.get(nameLower);
            if (byName) {
                const candidate = byKey.get(byName);
                const extConflict = Boolean(
                    extLower && candidate?.ExternalUserID && candidate.ExternalUserID.toLowerCase() !== extLower,
                );
                const addrConflict = Boolean(
                    addrLower && candidate?.Address && candidate.Address.toLowerCase() !== addrLower,
                );
                if (!extConflict && !addrConflict) {
                    existingKey = byName;
                }
            }
        }

        const existing = existingKey ? byKey.get(existingKey) : undefined;
        if (existing && existingKey) {
            const merged: InboxThreadParticipant = {
                Name:
                    existing.Name && !UUID_LIKE_LABEL_RE.test(existing.Name) && !existing.Name.includes('@')
                        ? existing.Name
                        : name || existing.Name || addr || ext,
                Address: existing.Address || addr || null,
                ExternalUserID: existing.ExternalUserID || ext || null,
                IsSelf: Boolean(existing.IsSelf || raw.IsSelf),
                IsExternal: Boolean(existing.IsExternal || raw.IsExternal),
            };
            byKey.set(existingKey, merged);
            if (addrLower) addrToKey.set(addrLower, existingKey);
            if (extLower) extToKey.set(extLower, existingKey);
            registerName(merged.Name.trim().toLowerCase(), existingKey);
            continue;
        }
        const newKey = extLower || addrLower || nameLower;
        const entry: InboxThreadParticipant = {
            Name: name || addr || ext,
            Address: addr || null,
            ExternalUserID: ext || null,
            IsSelf: Boolean(raw.IsSelf),
            IsExternal: Boolean(raw.IsExternal),
        };
        byKey.set(newKey, entry);
        if (addrLower) addrToKey.set(addrLower, newKey);
        if (extLower) extToKey.set(extLower, newKey);
        registerName(entry.Name.trim().toLowerCase(), newKey);
    }

    return [...byKey.values()];
}

function compactParticipantFirstName(participant: InboxThreadParticipant): string {
    const cleanName = (participant.Name ?? '').trim();
    if (cleanName && !cleanName.includes('@')) {
        const firstToken = cleanName.split(/\s+/)[0] ?? cleanName;
        return firstToken;
    }
    const addr = (participant.Address ?? cleanName).trim();
    const atIdx = addr.indexOf('@');
    return atIdx > 0 ? addr.slice(0, atIdx) : addr || 'Member';
}

/**
 * Builds a compact participant summary string (e.g., `"Matt, Caitlin + 25"`) and stacked avatar list
 * for large group chats on mobile. Prefers non-self peers when present.
 */
export function FormatCompactParticipantSummary(
    participants: readonly InboxThreadParticipant[],
    maxVisibleNames = 2,
    maxVisibleAvatars = 3,
): InboxCompactParticipantSummary {
    const deduped = DeduplicateInboxParticipants(participants);
    const peers = deduped.filter((p) => !p.IsSelf);
    const effective = peers.length > 0 ? peers : deduped;
    const totalCount = effective.length;
    if (totalCount === 0) {
        return {
            DisplayParticipants: [],
            AllParticipants: [],
            SummaryText: '',
            TotalCount: 0,
            OverflowCount: 0,
        };
    }

    const safeMaxNames = Math.max(1, maxVisibleNames);
    const safeMaxAvatars = Math.max(1, maxVisibleAvatars);
    const shownNames = effective.slice(0, safeMaxNames).map(compactParticipantFirstName);
    const overflowCount = Math.max(0, totalCount - shownNames.length);
    const summaryText =
        overflowCount > 0 ? `${shownNames.join(', ')} + ${overflowCount}` : shownNames.join(', ');

    return {
        DisplayParticipants: effective.slice(0, safeMaxAvatars),
        AllParticipants: deduped,
        SummaryText: summaryText,
        TotalCount: totalCount,
        OverflowCount: overflowCount,
    };
}

/**
 * Explicit Zero-Agent-Coupling guard: returns `true` ONLY when an optional AI agent
 * extension is explicitly enabled for Inbox; otherwise `false` (0px AI chrome rendered).
 */
export function ShouldRenderInboxAiChrome(state: Pick<InboxTriageState, 'AiExtensionEnabled'>): boolean {
    return state.AiExtensionEnabled === true;
}
