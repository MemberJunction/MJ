/**
 * @fileoverview Pure view-model, formatting, summary extraction, and lifecycle presenter
 * for the Mobile Notetaker UI wired directly to {@link MobileNotetakerController}.
 */

import type {
    MobileBackgroundControlsState,
    MobileNotetakerDisclosureMethod,
    MobileNotetakerStatus,
    MobileScratchpadBookmark,
} from './MobileNotetakerController';

/** Entry kind inside the live Notetaker transcript / notes stream. */
export type NotetakerEntryKind = 'transcript' | 'bookmark' | 'note';

/** One speaker- and timestamp-stamped entry in the live Notetaker stream. */
export interface NotetakerTranscriptEntry {
    readonly Id: string;
    readonly Speaker: string;
    readonly Text: string;
    readonly OffsetMs: number;
    readonly TimestampIso: string;
    readonly Kind: NotetakerEntryKind;
}

/** One reviewable action item extracted from or added to a Notetaker session. */
export interface NotetakerActionItem {
    readonly Id: string;
    readonly Text: string;
    readonly Completed: boolean;
    readonly SourceEntryId?: string;
}

/** Post-session summary displayed in the Notetaker review sheet. */
export interface NotetakerSessionSummary {
    readonly SessionId: string;
    readonly Title: string;
    readonly DisclosureMethod: MobileNotetakerDisclosureMethod;
    readonly DurationMs: number;
    readonly EntryCount: number;
    readonly BookmarkCount: number;
    readonly KeyPoints: readonly string[];
    readonly ActionItems: readonly NotetakerActionItem[];
    readonly EndedAtIso: string;
}

/** Full UI snapshot emitted by {@link NotetakerSessionPresenter}. */
export interface NotetakerUISnapshot {
    readonly ControlState: MobileBackgroundControlsState;
    readonly Entries: readonly NotetakerTranscriptEntry[];
    readonly Summary: NotetakerSessionSummary | null;
    readonly SummaryVisible: boolean;
    readonly IsBusy: boolean;
    readonly ErrorMessage: string | null;
    readonly StatusLabel: string;
    readonly ElapsedLabel: string;
    readonly CopyFeedback: 'idle' | 'copied' | 'failed';
    readonly SaveFeedback: 'idle' | 'saving' | 'saved' | 'failed';
    readonly SaveError: string | null;
}

/** Disclosure methods presented in the pre-capture consent selector. */
export const NOTETAKER_DISCLOSURE_METHODS: readonly MobileNotetakerDisclosureMethod[] = [
    'In-Person Written Notice',
    'Spoken Notice Confirmed By Owner',
    'Calendar Invite Notice',
    'Posted To Meeting',
    'Automated Call Announcement',
];

/** Default pre-capture disclosure text shown to the owner before starting a typed note session. */
export const DEFAULT_NOTETAKER_DISCLOSURE_TEXT =
    'Participants have been informed that typed meeting notes are being taken during this session.';

/** Default timer tick interval (ms) for updating the live capture clock. */
export const NOTETAKER_TIMER_TICK_MS = 1000; // 1s cadence matches the MM:SS live capture display

/** Number of seconds in one minute for duration formatting. */
const SECONDS_PER_MINUTE = 60; // Unit conversion constant

/** Number of minutes in one hour for duration formatting. */
const MINUTES_PER_HOUR = 60; // Unit conversion constant

/** Number of milliseconds in one second for duration formatting. */
const MS_PER_SECOND = 1000; // Unit conversion constant

/** Patterns identifying actionable lines typed as notes or spoken in transcript entries. */
const ACTION_ITEM_PREFIX_RE = /^(?:[-*]\s*\[\s?\]\s*|todo[:\s-]+|action(?:\s+item)?[:\s-]+|follow[\s-]?up[:\s-]+)/i;

/** Creates the default idle {@link MobileBackgroundControlsState}. */
export function CreateIdleControlsState(): MobileBackgroundControlsState {
    return {
        SessionId: '',
        Title: '',
        Status: 'idle',
        ElapsedMs: 0,
        QueuedOfflineShards: 0,
        BookmarkCount: 0,
    };
}

/** Formats a duration in milliseconds as `MM:SS` (or `H:MM:SS` once >= 1 hour). */
export function FormatElapsedDuration(ms: number): string {
    const safeMs = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
    const totalSeconds = Math.floor(safeMs / MS_PER_SECOND);
    const hours = Math.floor(totalSeconds / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR));
    const minutes = Math.floor((totalSeconds % (SECONDS_PER_MINUTE * MINUTES_PER_HOUR)) / SECONDS_PER_MINUTE);
    const seconds = totalSeconds % SECONDS_PER_MINUTE;
    const pad = (n: number): string => String(n).padStart(2, '0');
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/** Returns human-readable status copy for the session status pill. */
export function GetNotetakerStatusLabel(status: MobileNotetakerStatus): string {
    switch (status) {
        case 'recording':
            return 'Taking notes';
        case 'paused':
            return 'Paused';
        case 'stopping':
            return 'Stopping…';
        case 'idle':
        default:
            return 'Ready';
    }
}

/** Returns true when a note session is currently active (running or paused). */
export function IsNotetakerCaptureActive(status: MobileNotetakerStatus): boolean {
    return status === 'recording' || status === 'paused';
}

/** Returns true when leaving the screen would lose an active session or unsaved notes/summary. */
export function HasUnsavedNotetakerSession(
    snapshot: Pick<NotetakerUISnapshot, 'ControlState' | 'Entries' | 'Summary' | 'SaveFeedback'>,
): boolean {
    if (IsNotetakerCaptureActive(snapshot.ControlState.Status)) {
        return true;
    }
    if (snapshot.SaveFeedback === 'saved') {
        return false;
    }
    return snapshot.Entries.length > 0 || snapshot.Summary !== null;
}

/** Returns true when starting a new session would overwrite unsaved entries or an unsaved summary. */
export function ShouldConfirmOverwriteSession(
    snapshot: Pick<NotetakerUISnapshot, 'ControlState' | 'Entries' | 'Summary' | 'SaveFeedback'>,
): boolean {
    if (IsNotetakerCaptureActive(snapshot.ControlState.Status)) {
        return false;
    }
    if (snapshot.SaveFeedback === 'saved') {
        return false;
    }
    return snapshot.Entries.length > 0 || snapshot.Summary !== null;
}

/** Returns confirmation alert copy tailored to active vs stopped unsaved note sessions. */
export function GetLeaveConfirmationCopy(
    snapshot: Pick<NotetakerUISnapshot, 'ControlState'>,
): { Title: string; Message: string } {
    if (IsNotetakerCaptureActive(snapshot.ControlState.Status)) {
        return {
            Title: 'Discard active note session?',
            Message: 'Your active note session and any unsaved notes or bookmarks will be discarded.',
        };
    }
    return {
        Title: 'Discard unsaved notes?',
        Message: 'You have unsaved notes or a summary. Leaving now will discard them.',
    };
}

/** Minimal event shape compatible with React Navigation's `beforeRemove` event. */
export interface BeforeRemoveLikeEvent<TAction> {
    readonly data: { readonly action: TAction }; // case-violation-ok-legacy-back-compat: matches React Navigation beforeRemove event contract
    preventDefault(): void; // case-violation-ok-legacy-back-compat: matches React Navigation beforeRemove event contract
}

/** Creates a `beforeRemove` listener that confirms before discarding active or unsaved notes. */
export function CreateBeforeRemoveGuard<TAction>(options: {
    GetSnapshot: () => Pick<NotetakerUISnapshot, 'ControlState' | 'Entries' | 'Summary' | 'SaveFeedback'>;
    IsLeaveAllowed: () => boolean;
    AllowLeave: () => void;
    Dispatch: (action: TAction) => void;
    ConfirmDiscard: (copy: { Title: string; Message: string }, onConfirm: () => void) => void;
}): (event: BeforeRemoveLikeEvent<TAction>) => void {
    return (event) => {
        if (options.IsLeaveAllowed()) {
            return;
        }
        const snapshot = options.GetSnapshot();
        if (!HasUnsavedNotetakerSession(snapshot)) {
            return;
        }
        event.preventDefault();
        const copy = GetLeaveConfirmationCopy(snapshot);
        options.ConfirmDiscard(copy, () => {
            options.AllowLeave();
            options.Dispatch(event.data.action);
        });
    };
}

/** Validates pre-session disclosure inputs before calling `StartCapture`. */
export function ValidateDisclosureInput(input: {
    Title: string;
    DisclosureMethod: MobileNotetakerDisclosureMethod;
    DisclosureNoticeText: string;
    Confirmed: boolean;
}): string | null {
    if (!input.Confirmed) {
        return 'Confirm participant disclosure before starting a note session.';
    }
    if (!input.DisclosureMethod) {
        return 'Choose a disclosure method before starting a note session.';
    }
    if (!input.DisclosureNoticeText.trim()) {
        return 'Disclosure notice text is required before starting a note session.';
    }
    return null;
}

/** Builds a transcript/note entry directly from a {@link MobileScratchpadBookmark}. */
export function EntryFromBookmark(bookmark: MobileScratchpadBookmark): NotetakerTranscriptEntry {
    return {
        Id: bookmark.BookmarkId,
        Speaker: 'Bookmark',
        Text: bookmark.NoteLine,
        OffsetMs: bookmark.RecordingOffsetMs,
        TimestampIso: bookmark.AnchoredAtIso,
        Kind: 'bookmark',
    };
}

/** Extracts action items from captured entries without fabricating synthetic filler items. */
export function ExtractActionItems(entries: readonly NotetakerTranscriptEntry[]): NotetakerActionItem[] {
    const items: NotetakerActionItem[] = [];
    for (const entry of entries) {
        const trimmed = entry.Text.trim();
        if (!ACTION_ITEM_PREFIX_RE.test(trimmed)) continue;
        const cleaned = trimmed.replace(ACTION_ITEM_PREFIX_RE, '').trim();
        if (!cleaned) continue;
        items.push({
            Id: `action-${entry.Id}`,
            Text: cleaned,
            Completed: false,
            SourceEntryId: entry.Id,
        });
    }
    return items;
}

/** Builds an honest post-session summary from real captured entries and bookmarks. */
export function BuildSessionSummary(params: {
    SessionId: string;
    Title: string;
    DisclosureMethod: MobileNotetakerDisclosureMethod;
    DurationMs: number;
    BookmarkCount: number;
    Entries: readonly NotetakerTranscriptEntry[];
    EndedAt?: Date;
}): NotetakerSessionSummary {
    const keyPoints = params.Entries
        .filter((e) => e.Kind === 'bookmark' || e.Kind === 'note')
        .map((e) => `${FormatElapsedDuration(e.OffsetMs)} · ${e.Text}`);

    return {
        SessionId: params.SessionId,
        Title: params.Title.trim() || 'Meeting Notes',
        DisclosureMethod: params.DisclosureMethod,
        DurationMs: Math.max(0, params.DurationMs),
        EntryCount: params.Entries.length,
        BookmarkCount: params.BookmarkCount,
        KeyPoints: keyPoints,
        ActionItems: ExtractActionItems(params.Entries),
        EndedAtIso: (params.EndedAt ?? new Date()).toISOString(),
    };
}

/** Formats a Notetaker session summary and entries into portable Markdown for clipboard or chat export. */
export function FormatNotetakerMarkdown(
    summary: NotetakerSessionSummary,
    entries: readonly NotetakerTranscriptEntry[],
): string {
    const lines: string[] = [
        `# ${summary.Title}`,
        '',
        `- **Duration:** ${FormatElapsedDuration(summary.DurationMs)}`,
        `- **Disclosure:** ${summary.DisclosureMethod}`,
        `- **Entries:** ${summary.EntryCount} · **Bookmarks:** ${summary.BookmarkCount}`,
    ];

    if (summary.KeyPoints.length > 0) {
        lines.push('', '## Highlights');
        for (const point of summary.KeyPoints) {
            lines.push(`- ${point}`);
        }
    }

    lines.push('', '## Action Items');
    if (summary.ActionItems.length === 0) {
        lines.push('- None captured.');
    } else {
        for (const item of summary.ActionItems) {
            lines.push(`- [${item.Completed ? 'x' : ' '}] ${item.Text}`);
        }
    }

    if (entries.length > 0) {
        lines.push('', '## Notes');
        for (const entry of entries) {
            lines.push(`- **[${FormatElapsedDuration(entry.OffsetMs)}] ${entry.Speaker}:** ${entry.Text}`);
        }
    }

    return lines.join('\n');
}

/** Dependencies injected into {@link CreateNotetakerConversationSaver}. */
export interface NotetakerConversationSaverOptions {
    InitialConversationId?: string;
    CreateConversation: (title: string) => Promise<{ id: string } | null>;
    SaveConversationNote: (params: {
        ConversationId: string;
        Text: string;
    }) => Promise<{ Success: boolean; ErrorMessage?: string }>;
}

/** Stateful target manager that persists notes to a conversation without creating duplicates on retry. */
export interface NotetakerConversationSaver {
    Save(markdown: string, summary: NotetakerSessionSummary): Promise<void>;
    SyncRouteConversationId(conversationId: string | undefined): void;
    ResetForNewSession(): void;
    GetActiveConversationId(): string | undefined;
}

/**
 * Tracks the target conversation ID for Notetaker summary saves so that:
 * - Re-renders (including failed save retries and post-edit re-saves) reuse an already-created
 *   conversation rather than creating duplicate empty conversations.
 * - Actual route parameter changes update both the baseline and active conversation ID.
 * - Starting a new note session resets the active target back to the route parameter so a
 *   second session does not post into the previous session's newly created conversation.
 */
export function CreateNotetakerConversationSaver(
    options: NotetakerConversationSaverOptions,
): NotetakerConversationSaver {
    let routeConversationId = options.InitialConversationId;
    let activeConversationId = options.InitialConversationId;
    let sessionGeneration = 0;
    let inFlightCreate: { Generation: number; Promise: Promise<string> } | null = null;

    return {
        async Save(markdown: string, summary: NotetakerSessionSummary): Promise<void> {
            const generationAtStart = sessionGeneration;
            let targetId = activeConversationId;
            if (!targetId) {
                if (inFlightCreate && inFlightCreate.Generation === generationAtStart) {
                    targetId = await inFlightCreate.Promise;
                } else {
                    const createPromise = (async () => {
                        const created = await options.CreateConversation(summary.Title);
                        if (!created) {
                            throw new Error('Could not create a conversation for these notes.');
                        }
                        return created.id;
                    })();
                    inFlightCreate = { Generation: generationAtStart, Promise: createPromise };
                    try {
                        targetId = await createPromise;
                    } finally {
                        if (inFlightCreate?.Promise === createPromise) {
                            inFlightCreate = null;
                        }
                    }
                }
                if (sessionGeneration === generationAtStart) {
                    activeConversationId = targetId;
                }
            }
            const result = await options.SaveConversationNote({
                ConversationId: targetId,
                Text: markdown,
            });
            if (!result.Success) {
                throw new Error(result.ErrorMessage ?? 'Could not save notes to conversation.');
            }
        },
        SyncRouteConversationId(conversationId: string | undefined): void {
            if (conversationId === routeConversationId) {
                return;
            }
            sessionGeneration += 1;
            inFlightCreate = null;
            routeConversationId = conversationId;
            activeConversationId = conversationId;
        },
        ResetForNewSession(): void {
            sessionGeneration += 1;
            inFlightCreate = null;
            activeConversationId = routeConversationId;
        },
        GetActiveConversationId(): string | undefined {
            return activeConversationId;
        },
    };
}

/** Structural contract satisfied by `MobileNotetakerController` for UI orchestration and testing. */
export interface INotetakerCaptureController {
    GetState(): MobileBackgroundControlsState;
    StartCapture(request: {
        SessionId: string;
        Title: string;
        Disclosure: {
            DisclosureMethod: MobileNotetakerDisclosureMethod;
            DisclosureNoticeText: string;
            DisclosurePostedAt: Date;
        };
        AudioRetentionPolicy?: 'Delete After Transcription' | 'Retain Temporarily' | 'Retain Permanently';
        BotJoin?: boolean;
    }): Promise<MobileBackgroundControlsState>;
    PauseCapture(): Promise<MobileBackgroundControlsState>;
    ResumeCapture(): Promise<MobileBackgroundControlsState>;
    StopCapture(): Promise<MobileBackgroundControlsState>;
    AddBookmark(noteLine: string): Promise<MobileScratchpadBookmark>;
}

/** Options for {@link NotetakerSessionPresenter}. */
export interface NotetakerSessionPresenterOptions {
    Controller: INotetakerCaptureController;
    OnListener: (snapshot: NotetakerUISnapshot) => void;
    CopyText?: (text: string) => Promise<void>;
    SaveToConversation?: (markdown: string, summary: NotetakerSessionSummary) => Promise<void>;
    ConfirmOverwrite?: (snapshot: NotetakerUISnapshot) => Promise<boolean>;
    /** Invoked after a new capture session starts so callers can reset per-session targets. */
    OnSessionStarted?: (sessionId: string) => void;
    CreateSessionId?: () => string;
    Now?: () => Date;
    TimerIntervalMs?: number;
}

/**
 * Coordinates `MobileNotetakerController` lifecycle transitions, live clock ticks,
 * transcript/note entries, post-session summary generation, clipboard copy, chat export,
 * and deterministic teardown on unmount.
 */
export class NotetakerSessionPresenter {
    private readonly controller: INotetakerCaptureController;
    private readonly onListener: (snapshot: NotetakerUISnapshot) => void;
    private readonly copyText?: (text: string) => Promise<void>;
    private readonly saveToConversation?: (markdown: string, summary: NotetakerSessionSummary) => Promise<void>;
    private readonly confirmOverwrite?: (snapshot: NotetakerUISnapshot) => Promise<boolean>;
    private readonly onSessionStarted?: (sessionId: string) => void;
    private readonly createSessionId: () => string;
    private readonly nowFn: () => Date;
    private readonly timerIntervalMs: number;

    private controlState: MobileBackgroundControlsState;
    private entries: NotetakerTranscriptEntry[] = [];
    private summary: NotetakerSessionSummary | null = null;
    private summaryVisible = false;
    private isBusy = false;
    private awaitingOverwriteConfirm = false;
    private errorMessage: string | null = null;
    private copyFeedback: NotetakerUISnapshot['CopyFeedback'] = 'idle';
    private saveFeedback: NotetakerUISnapshot['SaveFeedback'] = 'idle';
    private saveError: string | null = null;
    private saveInFlight = false;
    private inFlightSaveRevision = -1;
    private pendingResave = false;
    private saveRevision = 0;
    private activeDisclosureMethod: MobileNotetakerDisclosureMethod = 'In-Person Written Notice';
    private entrySeq = 0;
    private timerId: ReturnType<typeof setInterval> | null = null;
    private disposed = false;

    constructor(options: NotetakerSessionPresenterOptions) {
        this.controller = options.Controller;
        this.onListener = options.OnListener;
        this.copyText = options.CopyText;
        this.saveToConversation = options.SaveToConversation;
        this.confirmOverwrite = options.ConfirmOverwrite;
        this.onSessionStarted = options.OnSessionStarted;
        this.nowFn = options.Now ?? (() => new Date());
        this.timerIntervalMs = options.TimerIntervalMs ?? NOTETAKER_TIMER_TICK_MS;
        this.createSessionId = options.CreateSessionId ?? (() => `nt-${this.nowFn().getTime()}`);
        this.controlState = this.controller.GetState();
    }

    /** Returns the latest immutable UI snapshot. */
    public GetSnapshot(): NotetakerUISnapshot {
        return {
            ControlState: this.controlState,
            Entries: this.entries,
            Summary: this.summary,
            SummaryVisible: this.summaryVisible,
            IsBusy: this.isBusy,
            ErrorMessage: this.errorMessage,
            StatusLabel: GetNotetakerStatusLabel(this.controlState.Status),
            ElapsedLabel: FormatElapsedDuration(this.controlState.ElapsedMs),
            CopyFeedback: this.copyFeedback,
            SaveFeedback: this.saveFeedback,
            SaveError: this.saveError,
        };
    }

    /** Starts a new note session after validating disclosure and confirming any unsaved overwrite. */
    public async Start(input: {
        Title: string;
        DisclosureMethod: MobileNotetakerDisclosureMethod;
        DisclosureNoticeText: string;
        Confirmed: boolean;
    }): Promise<boolean> {
        if (this.disposed || this.isBusy || this.awaitingOverwriteConfirm) return false;
        const validationError = ValidateDisclosureInput(input);
        if (validationError) {
            this.errorMessage = validationError;
            this.emit();
            return false;
        }
        const currentSnapshot = this.GetSnapshot();
        if (ShouldConfirmOverwriteSession(currentSnapshot) && this.confirmOverwrite) {
            this.awaitingOverwriteConfirm = true;
            let approved = false;
            try {
                approved = await this.confirmOverwrite(currentSnapshot);
            } finally {
                this.awaitingOverwriteConfirm = false;
            }
            if (!approved || this.disposed || this.isBusy) {
                return false;
            }
        }
        this.isBusy = true;
        this.errorMessage = null;
        this.summary = null;
        this.summaryVisible = false;
        this.saveRevision += 1;
        this.pendingResave = false;
        this.copyFeedback = 'idle';
        this.saveFeedback = 'idle';
        this.saveError = null;
        this.entries = [];
        this.activeDisclosureMethod = input.DisclosureMethod;
        this.emit();

        try {
            const nextState = await this.controller.StartCapture({
                SessionId: this.createSessionId(),
                Title: input.Title.trim() || 'Meeting Notes',
                Disclosure: {
                    DisclosureMethod: input.DisclosureMethod,
                    DisclosureNoticeText: input.DisclosureNoticeText.trim(),
                    DisclosurePostedAt: this.nowFn(),
                },
            });
            if (this.disposed) {
                try {
                    await this.controller.StopCapture();
                } catch {
                    // Best-effort cleanup when Dispose ran while StartCapture was awaiting.
                }
                return false;
            }
            this.controlState = nextState;
            this.onSessionStarted?.(nextState.SessionId);
            this.startTimer();
            return true;
        } catch (err) {
            this.controlState = this.controller.GetState();
            this.errorMessage = err instanceof Error ? err.message : String(err);
            return false;
        } finally {
            this.isBusy = false;
            this.emit();
        }
    }

    /** Pauses the active capture session and stops the elapsed-time ticker. */
    public async Pause(): Promise<void> {
        if (this.disposed || this.isBusy || this.controlState.Status !== 'recording') return;
        this.isBusy = true;
        this.errorMessage = null;
        this.emit();
        try {
            this.controlState = await this.controller.PauseCapture();
            this.stopTimer();
        } catch (err) {
            this.controlState = this.controller.GetState();
            this.errorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.isBusy = false;
            this.emit();
        }
    }

    /** Resumes a paused capture session and restarts the elapsed-time ticker. */
    public async Resume(): Promise<void> {
        if (this.disposed || this.isBusy || this.controlState.Status !== 'paused') return;
        this.isBusy = true;
        this.errorMessage = null;
        this.emit();
        try {
            this.controlState = await this.controller.ResumeCapture();
            if (this.disposed) {
                try {
                    await this.controller.StopCapture();
                } catch {
                    // Best-effort cleanup when Dispose ran while ResumeCapture was awaiting.
                }
                return;
            }
            this.startTimer();
        } catch (err) {
            this.controlState = this.controller.GetState();
            this.errorMessage = err instanceof Error ? err.message : String(err);
            if (!this.disposed && this.controlState.Status === 'recording') {
                this.startTimer();
            }
        } finally {
            this.isBusy = false;
            this.emit();
        }
    }

    /** Stops capture and opens the post-session summary & action-items review sheet. */
    public async Stop(): Promise<void> {
        if (this.disposed || this.isBusy || this.controlState.Status === 'idle') return;
        const preStopState = this.controller.GetState();
        this.isBusy = true;
        this.errorMessage = null;
        this.stopTimer();
        this.emit();
        try {
            this.controlState = await this.controller.StopCapture();
            this.summary = BuildSessionSummary({
                SessionId: preStopState.SessionId,
                Title: preStopState.Title,
                DisclosureMethod: this.activeDisclosureMethod,
                DurationMs: preStopState.ElapsedMs,
                BookmarkCount: preStopState.BookmarkCount,
                Entries: this.entries,
                EndedAt: this.nowFn(),
            });
            this.summaryVisible = true;
        } catch (err) {
            this.controlState = this.controller.GetState();
            this.errorMessage = err instanceof Error ? err.message : String(err);
            if (!this.disposed && this.controlState.Status === 'recording') {
                this.startTimer();
            }
        } finally {
            this.isBusy = false;
            this.emit();
        }
    }

    /** Adds a timestamped bookmark via `MobileNotetakerController.AddBookmark`. */
    public async AddBookmark(noteLine: string): Promise<void> {
        if (this.disposed || !IsNotetakerCaptureActive(this.controlState.Status)) return;
        this.errorMessage = null;
        try {
            const bookmark = await this.controller.AddBookmark(noteLine);
            this.controlState = this.controller.GetState();
            this.entries = [...this.entries, EntryFromBookmark(bookmark)];
        } catch (err) {
            this.errorMessage = err instanceof Error ? err.message : String(err);
        }
        this.emit();
    }

    /** Appends a live speaker transcript line or owner note stamped against the capture clock. */
    public AppendEntry(input: { Speaker: string; Text: string; Kind?: NotetakerEntryKind }): void {
        if (this.disposed) return;
        const trimmed = input.Text.trim();
        if (!trimmed) return;
        const state = this.controller.GetState();
        this.controlState = state;
        this.entrySeq += 1;
        this.entries = [
            ...this.entries,
            {
                Id: `entry-${state.SessionId || 'draft'}-${this.entrySeq}`,
                Speaker: input.Speaker.trim() || 'Speaker',
                Text: trimmed,
                OffsetMs: state.ElapsedMs,
                TimestampIso: this.nowFn().toISOString(),
                Kind: input.Kind ?? 'transcript',
            },
        ];
        this.emit();
    }

    /** Toggles completion state on an action item in the summary sheet. */
    public ToggleActionItem(actionId: string): void {
        if (this.disposed || !this.summary) return;
        const nextItems = this.summary.ActionItems.map((item) =>
            item.Id === actionId ? { ...item, Completed: !item.Completed } : item,
        );
        this.summary = { ...this.summary, ActionItems: nextItems };
        this.saveRevision += 1;
        this.saveFeedback = 'idle';
        this.saveError = null;
        this.emit();
    }

    /** Adds a user-authored action item to the post-session summary sheet. */
    public AddActionItem(text: string): void {
        if (this.disposed || !this.summary) return;
        const trimmed = text.trim();
        if (!trimmed) return;
        this.entrySeq += 1;
        const nextItem: NotetakerActionItem = {
            Id: `action-manual-${this.entrySeq}`,
            Text: trimmed,
            Completed: false,
        };
        this.summary = { ...this.summary, ActionItems: [...this.summary.ActionItems, nextItem] };
        this.saveRevision += 1;
        this.saveFeedback = 'idle';
        this.saveError = null;
        this.emit();
    }

    /** Copies the formatted Markdown summary via the injected clipboard adapter. */
    public async CopySummary(): Promise<void> {
        if (this.disposed || !this.summary || !this.copyText) return;
        const markdown = FormatNotetakerMarkdown(this.summary, this.entries);
        try {
            await this.copyText(markdown);
            this.copyFeedback = 'copied';
        } catch {
            this.copyFeedback = 'failed';
        }
        this.emit();
    }

    /** Saves the formatted Markdown summary to a conversation via the injected callback. */
    public async SaveSummaryToConversation(): Promise<void> {
        if (this.disposed || !this.summary || !this.saveToConversation) return;
        if (this.saveInFlight) {
            // Queue one follow-up save if the user edited the summary (or stopped a new session)
            // while an earlier save was still in flight, without launching concurrent CreateConversation calls.
            if (this.saveRevision !== this.inFlightSaveRevision) {
                this.pendingResave = true;
                this.saveFeedback = 'saving';
                this.saveError = null;
                this.emit();
            }
            return;
        }
        const startedRevision = this.saveRevision;
        const summarySnapshot = this.summary;
        const markdown = FormatNotetakerMarkdown(summarySnapshot, this.entries);
        this.saveInFlight = true;
        this.inFlightSaveRevision = startedRevision;
        this.pendingResave = false;
        this.saveFeedback = 'saving';
        this.saveError = null;
        this.emit();
        try {
            await this.saveToConversation(markdown, summarySnapshot);
            if (!this.disposed && this.saveRevision === startedRevision) {
                this.saveFeedback = 'saved';
                this.emit();
            }
        } catch (err) {
            if (!this.disposed && this.saveRevision === startedRevision) {
                this.saveFeedback = 'failed';
                this.saveError = err instanceof Error ? err.message : String(err);
                this.emit();
            }
        } finally {
            const shouldResave = this.pendingResave && !this.disposed && this.summary !== null;
            this.pendingResave = false;
            this.saveInFlight = false;
            this.inFlightSaveRevision = -1;
            if (shouldResave) {
                await this.SaveSummaryToConversation();
            }
        }
    }

    /** Opens the last post-session review sheet if one exists. */
    public ReopenSummary(): void {
        if (this.disposed || !this.summary || this.controlState.Status !== 'idle') return;
        this.summaryVisible = true;
        this.emit();
    }

    /** Closes the post-session review sheet. */
    public DismissSummary(): void {
        if (this.disposed) return;
        this.summaryVisible = false;
        this.emit();
    }

    /** Clears the current error banner message. */
    public DismissError(): void {
        if (this.disposed) return;
        this.errorMessage = null;
        this.emit();
    }

    /** Synchronizes elapsed clock state from `MobileNotetakerController`. */
    public RefreshState(): void {
        if (this.disposed) return;
        this.controlState = this.controller.GetState();
        this.emit();
    }

    /**
     * Releases timers and deterministically stops any active controller capture session
     * on screen unmount so background hosts/listeners are never leaked.
     */
    public async Dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.stopTimer();
        if (this.controller.GetState().Status !== 'idle') {
            try {
                await this.controller.StopCapture();
            } catch {
                // Best-effort cleanup during unmount.
            }
        }
    }

    private startTimer(): void {
        this.stopTimer();
        this.timerId = setInterval(() => {
            if (this.disposed) return;
            this.controlState = this.controller.GetState();
            this.emit();
        }, this.timerIntervalMs);
    }

    private stopTimer(): void {
        if (this.timerId !== null) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
    }

    private emit(): void {
        if (this.disposed) return;
        this.onListener(this.GetSnapshot());
    }
}
