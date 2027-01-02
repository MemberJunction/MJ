import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { IndexByUUID, MJGlobal, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CloneLocalJsonMailboxState,
    CompareSlackTs,
    MergeExternalAppendFilesIntoState,
    MergeUnseenLocalJsonBundle,
    NormalizeLocalJsonMailboxState,
    SanitizeLocalJsonFilename,
    WriteJsonFileAtomically,
    type LocalJsonStoredAttachment,
    type LocalJsonStoredSlackChannel,
    type LocalJsonStoredSlackMessage,
    type LocalJsonStoredTeamsChat,
    type LocalJsonStoredTeamsMessage,
} from './LocalJsonMultiSourceHelpers';
import {
    ArchiveMessageParams,
    ArchiveMessageResult,
    BaseCommunicationProvider,
    BaseMessageResult,
    BatchMessageOperationFailure,
    CalendarEvent,
    CalendarEventAttendee,
    CalendarCapabilities,
    CalendarEventResult,
    CalendarOnlineMeetingProvider,
    CalendarShowAs,
    CalendarSummary,
    ListCalendarsParams,
    ListCalendarsResult,
    CalendarTargetError,
    CalendarUpdateError,
    CancelCalendarEventParams,
    CancelCalendarEventResult,
    CancelEventParams,
    CommunicationStructuredError,
    CreateCalendarEventParams,
    CreateCalendarEventResult,
    CreateDraftParams,
    CreateDraftResult,
    CreateEventParams,
    CreateFolderParams,
    CreateFolderResult,
    DeleteMessageParams,
    DeleteMessageResult,
    FindMeetingTimesParams,
    FindMeetingTimesResult,
    ForwardMessageParams,
    ForwardMessageResult,
    FreeBusyScheduleSlot,
    GetEventParams,
    GetEventsEvent,
    GetEventsParams,
    GetEventsResult,
    GetFreeBusyParams,
    GetFreeBusyResult,
    GetMessageMessage,
    GetMessagesParams,
    GetMessagesResult,
    GetSingleMessageParams,
    GetSingleMessageResult,
    ListFoldersParams,
    ListFoldersResult,
    MarkAsReadParams,
    MarkAsReadResult,
    MeetingTimeSuggestion,
    MessageFolder,
    MessageRetrievalCapabilities,
    MessageResult,
    MoveMessageParams,
    MoveMessageResult,
    ProcessedMessage,
    ProviderCredentialsBase,
    ProviderOperation,
    ReplyToMessageParams,
    ReplyToMessageResult,
    ResolveBatchMessageIDs,
    RespondToCalendarEventParams,
    RespondToCalendarEventResult,
    SearchMessagesParams,
    SearchMessagesResult,
    SyncEventsParams,
    SyncEventsResult,
    UpdateCalendarEventParams,
    UpdateCalendarEventResult,
    UpdateEventParams,
    VerifyMailboxAccessParams,
    VerifyMailboxAccessResult,
} from '@memberjunction/communication-types';

/** Registered ClassFactory key and Communication Provider name for the local JSON mock driver. */
export const LOCAL_JSON_COMMUNICATION_PROVIDER_NAME = 'Local JSON Mock';

/** Environment variable controlling the root directory for per-mailbox JSON mock files. */
export const MJ_MOCK_COMM_DIR_ENV = 'MJ_MOCK_COMM_DIR';

/** Optional credential extension allowing per-request directory, fixture file, and write-mode overrides. */
export interface LocalJsonCommunicationCredentials extends ProviderCredentialsBase {
    mockDir?: string;
    /** Explicit fixture JSON file path (overrides `<dir>/<sanitized-mailbox>.json`). */
    FixtureFilePath?: string;
    /** When false, mutations stay in an in-memory overlay with zero disk writes. Defaults to provider setting (true). */
    PersistWrites?: boolean;
}

/** Optional constructor configuration for {@link LocalJsonCommunicationProvider}. */
export interface LocalJsonProviderOptions {
    /** When false, mutations stay in an instance-scoped in-memory overlay (zero disk mutation). Defaults to true. */
    PersistWrites?: boolean;
    /** Explicit fixture JSON file path (overrides `<dir>/<sanitized-mailbox>.json`). */
    FixtureFilePath?: string;
}

export interface LocalJsonStoredMessage {
    ID: string;
    ThreadID: string;
    Folder: string;
    Direction: 'Inbound' | 'Outbound';
    From: string;
    FromName?: string;
    To: string;
    ToRecipients: string[];
    CCRecipients: string[];
    BCCRecipients: string[];
    Subject: string;
    Body: string;
    HTMLBody?: string;
    Attachments?: LocalJsonStoredAttachment[];
    IsRead: boolean;
    IsArchived?: boolean;
    IsStarred?: boolean;
    SnoozedUntil?: string | null;
    InternetMessageID?: string;
    CreatedAt: string;
    ReceivedAt?: string;
    SentAt?: string;
}

export interface LocalJsonStoredEventAttendee {
    Email: string;
    Name?: string;
    Required: boolean;
    Response: 'None' | 'Accepted' | 'Tentative' | 'Declined';
    ResponseComment?: string;
}

export interface LocalJsonStoredEvent {
    ID: string;
    SeriesID: string | null;
    ICalUID: string;
    Subject: string;
    Body: string;
    StartTime: string;
    EndTime: string;
    TimeZone: string;
    IsAllDay: boolean;
    Location: string | null;
    Organizer: string;
    Attendees: LocalJsonStoredEventAttendee[];
    IsCancelled: boolean;
    OnlineMeetingUrl: string | null;
    ShowAs: 'Free' | 'Tentative' | 'Busy' | 'OutOfOffice' | 'WorkingElsewhere';
    CalendarID?: string;
    IsPrivate?: boolean;
    RecurrenceSummary?: string | null;
    LastModified: string;
    ConflictsWithEventIDs?: string[];
    IsRead?: boolean;
    IsArchived?: boolean;
    SnoozedUntil?: string | null;
}

export interface LocalJsonMailboxState {
    Mailbox: string;
    SeededAt: string;
    Folders?: string[];
    Messages: LocalJsonStoredMessage[];
    Events: LocalJsonStoredEvent[];
    Calendars?: CalendarSummary[];
    SlackChannels?: LocalJsonStoredSlackChannel[];
    SlackMessages?: LocalJsonStoredSlackMessage[];
    TeamsChats?: LocalJsonStoredTeamsChat[];
    TeamsMessages?: LocalJsonStoredTeamsMessage[];
}

interface MailboxContextData {
    Email?: string;
    Mailbox?: string;
    Identifier?: string;
}

/**
 * Local filesystem JSON mock Email & Calendar communication provider for development,
 * smoke testing, and automated CI suites.
 *
 * Persists per-mailbox state in `<MJ_MOCK_COMM_DIR>/<sanitized-email>.json` and auto-seeds
 * a realistic executive inbox (4 threads) and calendar (4 events including a 2:00 PM conflict)
 * on first access so Chief of Staff and user-scoped communication actions work out of the box
 * without external OAuth credentials.
 */
export class LocalJsonCommunicationProvider extends BaseCommunicationProvider {
    private readonly _overrideDir: string | null;
    private readonly _persistWrites: boolean;
    private readonly _fixtureFilePath: string | null;
    private readonly _overlays = new Map<string, LocalJsonMailboxState>();

    constructor(baseDir?: string, options?: LocalJsonProviderOptions) {
        super();
        this._overrideDir = baseDir && baseDir.trim().length > 0 ? baseDir.trim() : null;
        this._persistWrites = options?.PersistWrites !== false;
        this._fixtureFilePath =
            options?.FixtureFilePath && options.FixtureFilePath.trim().length > 0
                ? options.FixtureFilePath.trim()
                : null;
    }

    protected override get ProviderName(): string {
        return LOCAL_JSON_COMMUNICATION_PROVIDER_NAME;
    }

    public override get MessageRetrieval(): MessageRetrievalCapabilities {
        return {
            FilterByReceivedDate: true,
            FilterByUnread: true,
            FilterByFolder: true,
        };
    }

    public override getSupportedOperations(): ProviderOperation[] {
        return [
            'SendSingleMessage',
            'GetMessages',
            'GetSingleMessage',
            'ListFolders',
            'CreateFolder',
            'MoveMessage',
            'DeleteMessage',
            'MarkAsRead',
            'ArchiveMessage',
            'SearchMessages',
            'ForwardMessage',
            'ReplyToMessage',
            'CreateDraft',
            'GetEvents',
            'ListCalendars',
            'CreateEvent',
            'UpdateEvent',
            'CancelEvent',
            'GetEvent',
            'SyncEvents',
            'GetFreeBusy',
            'FindMeetingTimes',
            'CreateCalendarEvent',
            'UpdateCalendarEvent',
            'RespondToCalendarEvent',
            'CancelCalendarEvent',
            'VerifyMailboxAccess',
        ];
    }

    /**
     * Resolves the trusted confined root directory (`_overrideDir` from constructor or server
     * `MJ_MOCK_COMM_DIR` environment variable). Returns `null` when neither is configured so
     * caller-supplied credentials (`mockDir`/`FixtureFilePath`) can NEVER bootstrap arbitrary
     * filesystem access when the server has not opted into LocalJson mock storage (`F-16` / `N-2`).
     */
    private getConfinedRootDir(): string | null {
        if (this._overrideDir) {
            return path.resolve(this._overrideDir);
        }
        const envDir = process.env[MJ_MOCK_COMM_DIR_ENV]?.trim();
        return envDir && envDir.length > 0 ? path.resolve(envDir) : null;
    }

    /**
     * Verifies `candidatePath` stays strictly inside `confinedRoot` (or equals `confinedRoot` when
     * `allowEqual` is true), resolving symlinks on the nearest existing ancestor to block traversal
     * and symlink escapes (`F-16` / `N-2`).
     */
    private isPathConfinedWithinRoot(
        candidatePath: string,
        confinedRoot: string,
        allowEqual: boolean = false,
    ): boolean {
        const resolvedRoot = this.resolveRealPathOrFallback(path.resolve(confinedRoot));
        const resolvedCandidate = this.resolveRealPathOrFallback(path.resolve(candidatePath));
        if (allowEqual && resolvedCandidate === resolvedRoot) {
            return true;
        }
        const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
        return resolvedCandidate.startsWith(prefix);
    }

    private resolveRealPathOrFallback(targetPath: string): string {
        const resolved = path.resolve(targetPath);
        const tail: string[] = [];
        let cursor = resolved;
        while (!fs.existsSync(cursor)) {
            const parent = path.dirname(cursor);
            if (parent === cursor) {
                return resolved;
            }
            tail.unshift(path.basename(cursor));
            cursor = parent;
        }
        try {
            const realBase = fs.realpathSync(cursor);
            return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
        } catch {
            return resolved;
        }
    }

    /**
     * Resolves the filesystem directory for JSON mailbox files, returning null when unconfigured.
     * Enforces N-2 path confinement: requires a trusted root (`_overrideDir` or `MJ_MOCK_COMM_DIR`)
     * and rejects any credential-supplied `mockDir` or `FixtureFilePath` escaping that root.
     */
    public ResolveDataDir(credentials?: ProviderCredentialsBase): string | null {
        const confinedRoot = this.getConfinedRootDir();
        if (!confinedRoot) {
            return null;
        }
        const localCreds = credentials as LocalJsonCommunicationCredentials | undefined;
        const fixturePath = localCreds?.FixtureFilePath?.trim() || this._fixtureFilePath;
        if (fixturePath) {
            const resolvedFixture = path.isAbsolute(fixturePath)
                ? path.resolve(fixturePath)
                : path.resolve(confinedRoot, fixturePath);
            if (!this.isPathConfinedWithinRoot(resolvedFixture, confinedRoot, false)) {
                throw new Error(
                    `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} refused FixtureFilePath outside confined root directory.`
                );
            }
            return path.dirname(resolvedFixture);
        }
        const credDir = localCreds?.mockDir?.trim();
        if (credDir) {
            const resolvedCredDir = path.isAbsolute(credDir)
                ? path.resolve(credDir)
                : path.resolve(confinedRoot, credDir);
            if (!this.isPathConfinedWithinRoot(resolvedCredDir, confinedRoot, true)) {
                throw new Error(
                    `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} refused mockDir outside confined root directory.`
                );
            }
            return resolvedCredDir;
        }
        return confinedRoot;
    }

    /**
     * Returns whether writes should be persisted to disk (`true`) or held in an in-memory overlay (`false`).
     */
    public ShouldPersistWrites(credentials?: ProviderCredentialsBase): boolean {
        const localCreds = credentials as LocalJsonCommunicationCredentials | undefined;
        if (typeof localCreds?.PersistWrites === 'boolean') {
            return localCreds.PersistWrites;
        }
        return this._persistWrites;
    }

    /**
     * Clears in-memory overlay state for a single mailbox or all mailboxes.
     */
    public ResetOverlay(identifier?: string, credentials?: ProviderCredentialsBase): void {
        if (!identifier) {
            this._overlays.clear();
            return;
        }
        const filePath = this.GetMailboxFilePath(identifier, credentials);
        if (filePath) {
            this._overlays.delete(path.resolve(filePath));
        }
    }

    /**
     * Converts an email/identifier into a safe filename inside the mock directory.
     */
    public static SanitizeMailboxFilename(identifier: string): string {
        return SanitizeLocalJsonFilename(identifier);
    }

    /**
     * Returns the full JSON file path for a mailbox identifier strictly confined within the
     * configured root directory (`_overrideDir` or `MJ_MOCK_COMM_DIR`).
     */
    public GetMailboxFilePath(identifier: string, credentials?: ProviderCredentialsBase): string | null {
        const confinedRoot = this.getConfinedRootDir();
        if (!confinedRoot) {
            return null;
        }
        if (/[\\/]|\.\./.test(identifier)) {
            throw new Error(
                `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} refused mailbox identifier containing path traversal or separators.`
            );
        }
        const localCreds = credentials as LocalJsonCommunicationCredentials | undefined;
        const explicitFixture = localCreds?.FixtureFilePath?.trim() || this._fixtureFilePath;
        if (explicitFixture) {
            const resolvedFixture = path.isAbsolute(explicitFixture)
                ? path.resolve(explicitFixture)
                : path.resolve(confinedRoot, explicitFixture);
            if (
                !this.isPathConfinedWithinRoot(resolvedFixture, confinedRoot, false) ||
                !resolvedFixture.toLowerCase().endsWith('.json')
            ) {
                throw new Error(
                    `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} refused FixtureFilePath outside confined root directory.`
                );
            }
            return resolvedFixture;
        }
        const dir = this.ResolveDataDir(credentials);
        if (!dir) {
            return null;
        }
        const candidate = path.resolve(dir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(identifier));
        if (!this.isPathConfinedWithinRoot(candidate, confinedRoot, false)) {
            throw new Error(
                `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} refused resolved mailbox path outside confined root directory.`
            );
        }
        return candidate;
    }

    /**
     * Reads a mailbox JSON state file (plus any externally appended `.chunks/*.json` or
     * `.append.ndjson` records), auto-seeding realistic inbox + calendar data if missing.
     * In in-memory overlay mode (`PersistWrites: false`), never mutates files on disk while
     * still merging newly appended external items without clobbering existing overlay state.
     */
    public LoadOrSeedMailbox(identifier: string, credentials?: ProviderCredentialsBase): LocalJsonMailboxState {
        const filePath = this.GetMailboxFilePath(identifier, credentials);
        if (!filePath) {
            throw new Error(
                `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} requires ${MJ_MOCK_COMM_DIR_ENV} or a configured directory.`
            );
        }
        const normalizedEmail = identifier.trim().toLowerCase() || 'default@local.mock';
        const persist = this.ShouldPersistWrites(credentials);
        const overlayKey = path.resolve(filePath);

        if (!persist) {
            return this.loadWithInMemoryOverlay(filePath, overlayKey, normalizedEmail);
        }

        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        if (fs.existsSync(filePath)) {
            const state = this.readMailboxFromDisk(filePath, normalizedEmail);
            MergeExternalAppendFilesIntoState(filePath, state);
            return state;
        }

        const seeded = this.buildDefaultSeedState(normalizedEmail);
        this.saveMailboxState(filePath, seeded);
        MergeExternalAppendFilesIntoState(filePath, seeded);
        return seeded;
    }

    /**
     * Persists a mailbox JSON state file atomically to disk, or updates the in-memory overlay
     * when `PersistWrites` is `false`.
     */
    public SaveMailbox(state: LocalJsonMailboxState, credentials?: ProviderCredentialsBase): void {
        const filePath = this.GetMailboxFilePath(state.Mailbox, credentials);
        if (!filePath) {
            throw new Error(
                `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} requires ${MJ_MOCK_COMM_DIR_ENV} or a configured directory.`
            );
        }
        if (!this.ShouldPersistWrites(credentials)) {
            this._overlays.set(path.resolve(filePath), CloneLocalJsonMailboxState(state));
            return;
        }
        this.saveMailboxState(filePath, state);
    }

    private loadWithInMemoryOverlay(
        filePath: string,
        overlayKey: string,
        normalizedEmail: string
    ): LocalJsonMailboxState {
        const existingOverlay = this._overlays.get(overlayKey);
        if (existingOverlay) {
            if (fs.existsSync(filePath)) {
                const diskBase = this.readMailboxFromDisk(filePath, normalizedEmail);
                MergeUnseenLocalJsonBundle(existingOverlay, diskBase);
            }
            MergeExternalAppendFilesIntoState(filePath, existingOverlay);
            return CloneLocalJsonMailboxState(existingOverlay);
        }

        const initial = fs.existsSync(filePath)
            ? this.readMailboxFromDisk(filePath, normalizedEmail)
            : this.buildDefaultSeedState(normalizedEmail);
        MergeExternalAppendFilesIntoState(filePath, initial);
        this._overlays.set(overlayKey, CloneLocalJsonMailboxState(initial));
        return initial;
    }

    private readMailboxFromDisk(filePath: string, fallbackMailbox: string): LocalJsonMailboxState {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<LocalJsonMailboxState>;
        return NormalizeLocalJsonMailboxState(parsed, fallbackMailbox);
    }

    private saveMailboxState(filePath: string, state: LocalJsonMailboxState): void {
        WriteJsonFileAtomically(filePath, state);
    }

    private buildDefaultSeedState(mailbox: string): LocalJsonMailboxState {
        const now = new Date();
        const nowIso = now.toISOString();
        const hourMs = 3_600_000;

        // Anchor the 2:00 PM conflict today when it is still before 1:00 PM local time,
        // or tomorrow when running late in the day so default GetEvents(now .. +7d) always sees it.
        const conflictDayOffset = now.getHours() < 13 ? 0 : 1;
        const makeLocalSlot = (dayOffset: number, hour: number, minute: number): string => {
            const d = new Date(
                now.getFullYear(),
                now.getMonth(),
                now.getDate() + dayOffset,
                hour,
                minute,
                0,
                0
            );
            return d.toISOString();
        };

        const messages: LocalJsonStoredMessage[] = [
            {
                ID: 'mock-msg-001',
                ThreadID: 'thread-board-deck',
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: 'sarah.chen@northstar.example',
                To: mailbox,
                ToRecipients: [mailbox],
                CCRecipients: ['marcus.rivera@northstar.example'],
                BCCRecipients: [],
                Subject: 'Q4 Board Deck — Final Numbers Needed by 4 PM',
                Body: 'Hi — can we confirm the Q4 enterprise ARR forecast and EMEA churn breakdown before we freeze the board deck at 4:00 PM? Also flagged a 2:00 PM calendar overlap with the customer escalation call.',
                IsRead: false,
                CreatedAt: new Date(now.getTime() - 2 * hourMs).toISOString(),
                ReceivedAt: new Date(now.getTime() - 2 * hourMs).toISOString(),
            },
            {
                ID: 'mock-msg-002',
                ThreadID: 'thread-renewal-escalation',
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: 'marcus.rivera@northstar.example',
                To: mailbox,
                ToRecipients: [mailbox],
                CCRecipients: [],
                BCCRecipients: [],
                Subject: 'Apex Health Enterprise Renewal — Scheduling Conflict at 2:00 PM',
                Body: 'Apex Health requested a quick 45-minute executive alignment at 2:00 PM to review their 3-year expansion terms. Let me know if we should push this to 3:30 PM or tomorrow morning.',
                IsRead: false,
                CreatedAt: new Date(now.getTime() - 4 * hourMs).toISOString(),
                ReceivedAt: new Date(now.getTime() - 4 * hourMs).toISOString(),
            },
            {
                ID: 'mock-msg-003',
                ThreadID: 'thread-cab-keynote',
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: 'elena.vance@association.org',
                To: mailbox,
                ToRecipients: [mailbox],
                CCRecipients: ['events@association.org'],
                BCCRecipients: [],
                Subject: 'Invitation: Customer Advisory Board Keynote Outline',
                Body: 'We would love to confirm your 20-minute opening keynote topic on autonomous enterprise agent orchestration. Please send a brief draft outline when convenient.',
                IsRead: true,
                CreatedAt: new Date(now.getTime() - 18 * hourMs).toISOString(),
                ReceivedAt: new Date(now.getTime() - 18 * hourMs).toISOString(),
            },
            {
                ID: 'mock-msg-004',
                ThreadID: 'thread-eng-velocity',
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: 'eng-ops@northstar.example',
                To: mailbox,
                ToRecipients: [mailbox],
                CCRecipients: [],
                BCCRecipients: [],
                Subject: 'Weekly Engineering Velocity & Release Readiness Digest',
                Body: 'Agent Instances & Inheritance milestone is tracking green: 100% unit tests passing across core packages and zero P0 regressions.',
                IsRead: true,
                CreatedAt: new Date(now.getTime() - 28 * hourMs).toISOString(),
                ReceivedAt: new Date(now.getTime() - 28 * hourMs).toISOString(),
            },
        ];

        const events: LocalJsonStoredEvent[] = [
            {
                ID: 'mock-evt-001',
                SeriesID: 'series-exec-standup',
                ICalUID: 'ical-mock-evt-001@local.mock',
                Subject: 'Executive Daily Standup',
                Body: 'Daily leadership sync on top priorities and blockers.',
                StartTime: makeLocalSlot(conflictDayOffset, 9, 30),
                EndTime: makeLocalSlot(conflictDayOffset, 10, 0),
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: 'Zoom / Executive Room',
                Organizer: mailbox,
                Attendees: [
                    { Email: 'sarah.chen@northstar.example', Name: 'Sarah Chen', Required: true, Response: 'Accepted' },
                    { Email: 'marcus.rivera@northstar.example', Name: 'Marcus Rivera', Required: true, Response: 'Accepted' },
                ],
                IsCancelled: false,
                OnlineMeetingUrl: 'https://meet.local.mock/exec-standup',
                ShowAs: 'Busy',
                LastModified: nowIso,
            },
            {
                ID: 'mock-evt-002',
                SeriesID: null,
                ICalUID: 'ical-mock-evt-002@local.mock',
                Subject: 'Q4 Board Deck Review',
                Body: 'Final walkthrough of Q4 board slides, ARR metrics, and strategic priorities.',
                StartTime: makeLocalSlot(conflictDayOffset, 14, 0),
                EndTime: makeLocalSlot(conflictDayOffset, 15, 0),
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: 'Boardroom A / Teams',
                Organizer: 'sarah.chen@northstar.example',
                Attendees: [
                    { Email: mailbox, Required: true, Response: 'Accepted' },
                    { Email: 'sarah.chen@northstar.example', Name: 'Sarah Chen', Required: true, Response: 'Accepted' },
                ],
                IsCancelled: false,
                OnlineMeetingUrl: 'https://meet.local.mock/q4-board-review',
                ShowAs: 'Busy',
                LastModified: nowIso,
            },
            {
                ID: 'mock-evt-003',
                SeriesID: null,
                ICalUID: 'ical-mock-evt-003@local.mock',
                Subject: 'Apex Health Enterprise Renewal Check-in (2:00 PM Conflict)',
                Body: 'Double-booked at 2:00 PM against Q4 Board Deck Review — review 3-year expansion terms.',
                StartTime: makeLocalSlot(conflictDayOffset, 14, 0),
                EndTime: makeLocalSlot(conflictDayOffset, 14, 45),
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: 'Teams Meeting',
                Organizer: 'marcus.rivera@northstar.example',
                Attendees: [
                    { Email: mailbox, Required: true, Response: 'Tentative' },
                    { Email: 'marcus.rivera@northstar.example', Name: 'Marcus Rivera', Required: true, Response: 'Accepted' },
                ],
                IsCancelled: false,
                OnlineMeetingUrl: 'https://meet.local.mock/apex-renewal',
                ShowAs: 'Busy',
                LastModified: nowIso,
            },
            {
                ID: 'mock-evt-004',
                SeriesID: null,
                ICalUID: 'ical-mock-evt-004@local.mock',
                Subject: 'Product Strategy & AI Roadmap Sync',
                Body: 'Review Agent Instances UX, Smart @Mentions, and multi-agent roadmap.',
                StartTime: makeLocalSlot(conflictDayOffset + 1, 11, 0),
                EndTime: makeLocalSlot(conflictDayOffset + 1, 12, 0),
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: 'Teams Meeting',
                Organizer: mailbox,
                Attendees: [
                    { Email: 'sarah.chen@northstar.example', Name: 'Sarah Chen', Required: true, Response: 'Accepted' },
                    { Email: 'eng-ops@northstar.example', Name: 'Engineering Ops', Required: false, Response: 'None' },
                ],
                IsCancelled: false,
                OnlineMeetingUrl: 'https://meet.local.mock/ai-roadmap',
                ShowAs: 'Busy',
                LastModified: nowIso,
            },
        ];

        return {
            Mailbox: mailbox,
            SeededAt: nowIso,
            Messages: messages,
            Events: events,
        };
    }

    private resolveMailboxIdentifier(
        explicitIdentifier?: string | null,
        contextData?: MailboxContextData | null,
        fallbackEmail?: string | null
    ): string {
        const candidate =
            explicitIdentifier?.trim() ||
            contextData?.Email?.trim() ||
            contextData?.Mailbox?.trim() ||
            contextData?.Identifier?.trim() ||
            fallbackEmail?.trim() ||
            'default@local.mock';
        return candidate.toLowerCase();
    }

    private toGetMessageMessage(stored: LocalJsonStoredMessage): GetMessageMessage {
        return {
            From: stored.From,
            To: stored.To,
            ToRecipients: [...stored.ToRecipients],
            CCRecipients: [...stored.CCRecipients],
            BCCRecipients: [...stored.BCCRecipients],
            Direction: stored.Direction,
            Body: stored.Body,
            Subject: stored.Subject,
            ExternalSystemRecordID: stored.ID,
            ThreadID: stored.ThreadID,
            FolderID: stored.Folder,
            FolderName: stored.Folder,
            CreatedAt: new Date(stored.CreatedAt),
            LastModifiedAt: new Date(stored.CreatedAt),
            ReceivedAt: stored.ReceivedAt ? new Date(stored.ReceivedAt) : undefined,
            SentAt: stored.SentAt ? new Date(stored.SentAt) : undefined,
        };
    }

    public override GetCalendarCapabilities(): CalendarCapabilities {
        return {
            SupportsCalendarRead: true,
            SupportsCalendarWrite: true,
            SupportsFreeBusy: true,
            SupportsFindMeetingTimes: true,
            SupportsRSVP: true,
            SupportsRecurrence: true,
            SupportsOnlineMeetingCreation: true,
            OnlineMeetingProvider: 'mj_meet',
            SupportsMultipleCalendars: true,
            SupportsRoomResources: true,
            SupportsIncrementalSync: true,
        };
    }

    public override async ListCalendars(
        params: ListCalendarsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ListCalendarsResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(params.Identifier, null, null);
            const store = this.LoadOrSeedMailbox(mailbox, credentials);
            const calendars: CalendarSummary[] = store.Calendars && store.Calendars.length > 0
                ? [...store.Calendars]
                : [
                    {
                        CalendarID: 'primary',
                        Name: `Calendar (${mailbox})`,
                        IsPrimary: true,
                        CanEdit: true,
                        OwnerEmail: mailbox,
                        TimeZone: 'UTC',
                    },
                ];
                        const knownIds = new Set(calendars.map((c) => c.CalendarID));
            for (const evt of store.Events) {
                const cid = evt.CalendarID?.trim() || 'primary';
                if (!knownIds.has(cid)) {
                    knownIds.add(cid);
                    calendars.push({
                        CalendarID: cid,
                        Name: cid,
                        IsPrimary: cid === 'primary',
                        CanEdit: true,
                        OwnerEmail: mailbox,
                    });
                }
            }
            return { Success: true, Calendars: calendars };
        } catch (error) {
            return {
                Success: false,
                Calendars: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    private mapStoredShowAs(showAs: LocalJsonStoredEvent['ShowAs']): CalendarShowAs {
        switch (showAs) {
            case 'Free': return 'free';
            case 'Tentative': return 'tentative';
            case 'OutOfOffice': return 'oof';
            case 'WorkingElsewhere': return 'workingElsewhere';
            case 'Busy':
            default:
                return 'busy';
        }
    }

    private detectLocalMeetingProvider(url: string | null): CalendarOnlineMeetingProvider | null {
        if (!url) return null;
        let parsed: URL;
        try {
            parsed = new URL(url);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'other';
        } catch {
            return 'other';
        }
        const host = parsed.hostname.toLowerCase();
        if (
            host === 'teams.microsoft.com' ||
            host.endsWith('.teams.microsoft.com') ||
            host === 'teams.live.com' ||
            host.endsWith('.teams.live.com')
        ) {
            return 'teams';
        }
        if (host === 'meet.google.com') return 'google_meet';
        if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'zoom';
        if (host === 'meet.local.mock' || parsed.pathname.toLowerCase().startsWith('/meet/')) return 'mj_meet';
        return 'other';
    }

    private toGetEventsEvent(stored: LocalJsonStoredEvent, actingMailbox?: string): GetEventsEvent {
        const organizerLower = stored.Organizer.trim().toLowerCase();
        const actingLower = actingMailbox?.trim().toLowerCase() ?? '';
        const selfAtt = actingLower
            ? stored.Attendees.find((a) => a.Email.trim().toLowerCase() === actingLower)
            : undefined;
        const responseStatus = selfAtt
            ? selfAtt.Response
            : (actingLower && actingLower === organizerLower ? 'Accepted' : 'None');

        return {
            ExternalSystemRecordID: stored.ID,
            SeriesID: stored.SeriesID,
            ICalUID: stored.ICalUID,
            CalendarID: stored.CalendarID ?? 'primary',
            Subject: stored.Subject,
            Body: stored.Body,
            StartTime: new Date(stored.StartTime),
            EndTime: new Date(stored.EndTime),
            IsAllDay: stored.IsAllDay,
            Location: stored.Location,
            Organizer: stored.Organizer,
            Attendees: stored.Attendees
                .map((a) => a.Email)
                .filter((email) => email.trim().toLowerCase() !== organizerLower),
            AttendeeDetails: stored.Attendees.map((a) => ({
                Email: a.Email,
                Name: a.Name,
                Type: a.Required ? 'Required' : 'Optional',
                Response: a.Response,
            })),
            IsCancelled: stored.IsCancelled,
            OnlineMeetingUrl: stored.OnlineMeetingUrl,
            OnlineMeetingProvider: this.detectLocalMeetingProvider(stored.OnlineMeetingUrl),
            ShowAs: this.mapStoredShowAs(stored.ShowAs),
            ResponseStatus: responseStatus,
            IsPrivate: stored.IsPrivate,
            RecurrenceSummary: stored.RecurrenceSummary ?? null,
            LastModified: stored.LastModified ? new Date(stored.LastModified) : null,
        };
    }

    private toCalendarEvent(stored: LocalJsonStoredEvent): CalendarEvent {
        const attendees: CalendarEventAttendee[] = stored.Attendees.map((a) => ({
            Email: a.Email,
            Name: a.Name,
            Type: a.Required ? 'Required' : 'Optional',
            Response: a.Response,
        }));
        return {
            ExternalEventID: stored.ID,
            SeriesID: stored.SeriesID,
            ICalUID: stored.ICalUID,
            Subject: stored.Subject,
            Body: stored.Body,
            Start: new Date(stored.StartTime),
            End: new Date(stored.EndTime),
            IsAllDay: stored.IsAllDay,
            Location: stored.Location,
            Organizer: { Email: stored.Organizer },
            Attendees: attendees,
            IsCancelled: stored.IsCancelled,
            OnlineMeetingUrl: stored.OnlineMeetingUrl,
            LastModified: new Date(stored.LastModified),
            ...(stored.IsPrivate ? { IsPrivate: true } : {}),
        };
    }

    // =========================================================================
    // MAIL OPERATIONS
    // =========================================================================

    public override async SendSingleMessage(
        message: ProcessedMessage,
        credentials?: ProviderCredentialsBase
    ): Promise<MessageResult> {
        try {
            const dir = this.ResolveDataDir(credentials);
            if (!dir) {
                return {
                    Message: message,
                    Success: false,
                    Error: `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} requires ${MJ_MOCK_COMM_DIR_ENV}.`,
                };
            }

            if (message.DryRun) {
                return {
                    Message: message,
                    Success: true,
                    Error: '',
                    DryRun: true,
                };
            }

            const mailbox = this.resolveMailboxIdentifier(
                null,
                message.ContextData as MailboxContextData | undefined,
                message.From
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const nowIso = new Date().toISOString();
            const id = `mock-sent-${crypto.randomUUID()}`;
            const threadId = `thread-${crypto.randomUUID().slice(0, 8)}`;
            const toList =
                message.ToRecipients && message.ToRecipients.length > 0
                    ? [...message.ToRecipients]
                    : message.To
                      ? [message.To]
                      : [];

            const storedAttachments: LocalJsonStoredAttachment[] | undefined =
                message.Attachments && message.Attachments.length > 0
                    ? message.Attachments.map((att, idx) => ({
                          ID: att.ID || `att-${crypto.randomUUID()}-${idx}`,
                          FileName: att.FileName,
                          ContentType: att.ContentType,
                          SizeBytes:
                              typeof att.SizeBytes === 'number' && att.SizeBytes >= 0
                                  ? att.SizeBytes
                                  : Buffer.from(att.ContentBase64, 'base64').byteLength,
                          ContentBase64: att.ContentBase64,
                      }))
                    : undefined;

            const sentRecord: LocalJsonStoredMessage = {
                ID: id,
                ThreadID: threadId,
                Folder: 'Sent',
                Direction: 'Outbound',
                From: message.From || mailbox,
                To: toList[0] || '',
                ToRecipients: toList,
                CCRecipients: message.CCRecipients ? [...message.CCRecipients] : [],
                BCCRecipients: message.BCCRecipients ? [...message.BCCRecipients] : [],
                Subject: message.ProcessedSubject || message.Subject || '',
                Body: message.ProcessedBody || message.Body || '',
                HTMLBody: message.ProcessedHTMLBody || message.HTMLBody || undefined,
                ...(storedAttachments ? { Attachments: storedAttachments } : {}),
                IsRead: true,
                CreatedAt: nowIso,
                SentAt: nowIso,
            };

            state.Messages.unshift(sentRecord);
            this.SaveMailbox(state, credentials);

            return {
                Message: message,
                Success: true,
                Error: '',
                ProviderMessageID: id,
            };
        } catch (error) {
            return {
                Message: message,
                Success: false,
                Error: error instanceof Error ? error.message : String(error),
            };
        }
    }

    private normalizeLocalFolderAlias(name: string): string {
        const lower = name.trim().toLowerCase();
        const aliases: Record<string, string> = {
            'inbox': 'inbox',
            'sent': 'sent',
            'sent items': 'sent',
            'sentitems': 'sent',
            'draft': 'drafts',
            'drafts': 'drafts',
            'archive': 'archive',
            'trash': 'trash',
            'deleted': 'trash',
            'deleted items': 'trash',
            'deleteditems': 'trash',
            'spam': 'spam',
            'junk': 'spam',
            'junk email': 'spam',
            'junkemail': 'spam',
        };
        return aliases[lower] ?? lower;
    }

    public override async GetMessages(
        params: GetMessagesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetMessagesResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);

            const includeSet = new Set(
                (params.IncludeFolders ?? [])
                    .map((f) => this.normalizeLocalFolderAlias(f))
                    .filter((f) => f.length > 0)
            );
            const excludeSet = new Set(
                (params.ExcludeFolders ?? [])
                    .map((f) => this.normalizeLocalFolderAlias(f))
                    .filter((f) => f.length > 0)
            );

            let filtered = includeSet.size > 0
                ? state.Messages.filter((m) => includeSet.has(this.normalizeLocalFolderAlias(m.Folder)))
                : state.Messages.filter((m) => m.Folder !== 'Drafts');

            if (excludeSet.size > 0) {
                filtered = filtered.filter((m) => !excludeSet.has(this.normalizeLocalFolderAlias(m.Folder)));
            }
            if (params.UnreadOnly) {
                filtered = filtered.filter((m) => !m.IsRead);
            }
            if (params.ReceivedAfter) {
                const afterMs = params.ReceivedAfter.getTime();
                filtered = filtered.filter((m) => Date.parse(m.ReceivedAt || m.CreatedAt) >= afterMs);
            }
            if (params.ReceivedBefore) {
                const beforeMs = params.ReceivedBefore.getTime();
                filtered = filtered.filter((m) => Date.parse(m.ReceivedAt || m.CreatedAt) <= beforeMs);
            }

            filtered.sort(
                (a, b) => Date.parse(b.ReceivedAt || b.CreatedAt) - Date.parse(a.ReceivedAt || a.CreatedAt)
            );

            const cap = params.NumMessages > 0 ? params.NumMessages : 20;
            const sliced = filtered.slice(0, cap);

            return {
                Success: true,
                Messages: sliced.map((m) => this.toGetMessageMessage(m)),
                SourceData: sliced,
                AppliedFilters: {
                    ReceivedAfter: Boolean(params.ReceivedAfter),
                    ReceivedBefore: Boolean(params.ReceivedBefore),
                    UnreadOnly: Boolean(params.UnreadOnly),
                    IncludeFolders: includeSet.size > 0,
                    ExcludeFolders: excludeSet.size > 0,
                },
            };
        } catch (error) {
            return {
                Success: false,
                Messages: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async ListFolders(
        params: ListFoldersParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ListFoldersResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const folderNames = new Set<string>(['Inbox', 'Sent', 'Drafts', 'Archive', 'Trash']);
            for (const custom of state.Folders ?? []) {
                if (custom && custom.trim().length > 0) {
                    folderNames.add(custom.trim());
                }
            }
            for (const msg of state.Messages) {
                if (msg.Folder && msg.Folder.trim().length > 0) {
                    folderNames.add(msg.Folder);
                }
            }
            const systemMap: Record<string, MessageFolder['SystemFolderType']> = {
                'inbox': 'inbox',
                'sent': 'sent',
                'drafts': 'drafts',
                'archive': 'archive',
                'trash': 'trash',
                'spam': 'spam',
            };
            const parentPrefix = params.ParentFolderID ? `${params.ParentFolderID.trim()}/`.toLowerCase() : null;
            const folders: MessageFolder[] = [];
            for (const name of folderNames) {
                if (parentPrefix && !name.toLowerCase().startsWith(parentPrefix)) {
                    continue;
                }
                const inFolder = state.Messages.filter((m) => m.Folder.toLowerCase() === name.toLowerCase());
                const sysType = systemMap[name.toLowerCase()];
                folders.push({
                    ID: name,
                    Name: name,
                    MessageCount: params.IncludeCounts ? inFolder.length : undefined,
                    UnreadCount: params.IncludeCounts ? inFolder.filter((m) => !m.IsRead).length : undefined,
                    IsSystemFolder: Boolean(sysType),
                    SystemFolderType: sysType ?? 'other',
                });
            }
            return {
                Success: true,
                Folders: folders,
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async GetSingleMessage(
        params: GetSingleMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetSingleMessageResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const found = state.Messages.find((m) => UUIDsEqual(m.ID, params.MessageID));
            if (!found) {
                return {
                    Success: false,
                    ErrorMessage: `Message '${params.MessageID}' not found in mailbox '${mailbox}'.`,
                };
            }
            return {
                Success: true,
                Message: this.toGetMessageMessage(found),
                SourceData: found,
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async SearchMessages(
        params: SearchMessagesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<SearchMessagesResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const query = params.Query.trim().toLowerCase();
            const tokens = query.split(/\s+/).filter(Boolean);
            const searchIn = params.SearchIn && params.SearchIn.length > 0 ? params.SearchIn : ['all'];

            let matches = state.Messages.filter((m) => {
                if (params.FolderID && m.Folder.toLowerCase() !== params.FolderID.toLowerCase()) {
                    return false;
                }
                const ts = Date.parse(m.ReceivedAt || m.CreatedAt);
                if (params.FromDate && ts < params.FromDate.getTime()) {
                    return false;
                }
                if (params.ToDate && ts > params.ToDate.getTime()) {
                    return false;
                }
                if (tokens.length === 0) {
                    return true;
                }
                const parts: string[] = [];
                if (searchIn.includes('all') || searchIn.includes('subject')) parts.push(m.Subject);
                if (searchIn.includes('all') || searchIn.includes('body')) parts.push(m.Body);
                if (searchIn.includes('all') || searchIn.includes('from')) parts.push(m.From);
                if (searchIn.includes('all') || searchIn.includes('to')) parts.push(m.To, ...m.ToRecipients);
                const haystack = parts.join(' ').toLowerCase();
                return tokens.every((t) => haystack.includes(t));
            });

            matches.sort(
                (a, b) => Date.parse(b.ReceivedAt || b.CreatedAt) - Date.parse(a.ReceivedAt || a.CreatedAt)
            );
            const totalCount = matches.length;
            const max = params.MaxResults && params.MaxResults > 0 ? params.MaxResults : 20;
            matches = matches.slice(0, max);

            return {
                Success: true,
                Messages: matches.map((m) => this.toGetMessageMessage(m)),
                TotalCount: totalCount,
                SourceData: matches,
            };
        } catch (error) {
            return {
                Success: false,
                Messages: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async ForwardMessage(
        params: ForwardMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ForwardMessageResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const original = state.Messages.find((m) => UUIDsEqual(m.ID, params.MessageID));
            if (!original) {
                return {
                    Success: false,
                    ErrorMessage: `Message '${params.MessageID}' not found in mailbox '${mailbox}'.`,
                };
            }

            const nowIso = new Date().toISOString();
            const forwardedId = `mock-fwd-${crypto.randomUUID()}`;
            const forwardedAttachments: LocalJsonStoredAttachment[] | undefined =
                params.Attachments && params.Attachments.length > 0
                    ? params.Attachments.map((att, idx) => ({
                          ID: att.ID || `att-${crypto.randomUUID()}-${idx}`,
                          FileName: att.FileName,
                          ContentType: att.ContentType,
                          SizeBytes:
                              typeof att.SizeBytes === 'number' && att.SizeBytes >= 0
                                  ? att.SizeBytes
                                  : Buffer.from(att.ContentBase64, 'base64').byteLength,
                          ContentBase64: att.ContentBase64,
                      }))
                    : undefined;

            const forwarded: LocalJsonStoredMessage = {
                ID: forwardedId,
                ThreadID: original.ThreadID,
                Folder: 'Sent',
                Direction: 'Outbound',
                From: mailbox,
                To: params.ToRecipients[0] || '',
                ToRecipients: [...params.ToRecipients],
                CCRecipients: params.CCRecipients ? [...params.CCRecipients] : [],
                BCCRecipients: params.BCCRecipients ? [...params.BCCRecipients] : [],
                Subject:
                    params.Subject?.trim() ||
                    (/^(?:fw|fwd)\s*:/i.test(original.Subject) ? original.Subject : `Fwd: ${original.Subject}`),
                Body: `${params.Message ? `${params.Message}\n\n` : ''}--- Forwarded message ---\n${original.Body}`,
                HTMLBody: params.HTMLMessage || undefined,
                ...(forwardedAttachments ? { Attachments: forwardedAttachments } : {}),
                IsRead: true,
                CreatedAt: nowIso,
                SentAt: nowIso,
            };

            state.Messages.unshift(forwarded);
            this.SaveMailbox(state, credentials);

            return {
                Success: true,
                Result: { MessageID: forwardedId, ThreadID: original.ThreadID },
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async ReplyToMessage(
        params: ReplyToMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ReplyToMessageResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined,
                params.Message?.From
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const original = state.Messages.find((m) => UUIDsEqual(m.ID, params.MessageID));
            if (!original) {
                return {
                    Success: false,
                    ErrorMessage: `Message '${params.MessageID}' not found in mailbox '${mailbox}'.`,
                };
            }

            const nowIso = new Date().toISOString();
            const replyId = `mock-reply-${crypto.randomUUID()}`;
            const hasExplicitCcOrBcc =
                (Array.isArray(params.Message.CCRecipients) && params.Message.CCRecipients.length > 0) ||
                (Array.isArray(params.Message.BCCRecipients) && params.Message.BCCRecipients.length > 0);
            const hasExplicitEmptyTo =
                Array.isArray(params.Message.ToRecipients) &&
                params.Message.ToRecipients.length === 0 &&
                !params.Message.To &&
                hasExplicitCcOrBcc;
            const replyToList =
                params.Message.ToRecipients && params.Message.ToRecipients.length > 0
                    ? [...params.Message.ToRecipients]
                    : params.Message.To
                      ? [params.Message.To]
                      : hasExplicitEmptyTo
                        ? []
                        : [original.From];
            const recipient = hasExplicitEmptyTo ? '' : (replyToList[0] || original.From);
            const subject =
                params.Message.ProcessedSubject ||
                params.Message.Subject ||
                (original.Subject.startsWith('Re:') ? original.Subject : `Re: ${original.Subject}`);

            const replyAttachments: LocalJsonStoredAttachment[] | undefined =
                params.Message.Attachments && params.Message.Attachments.length > 0
                    ? params.Message.Attachments.map((att, idx) => ({
                          ID: att.ID || `att-${crypto.randomUUID()}-${idx}`,
                          FileName: att.FileName,
                          ContentType: att.ContentType,
                          SizeBytes:
                              typeof att.SizeBytes === 'number' && att.SizeBytes >= 0
                                  ? att.SizeBytes
                                  : Buffer.from(att.ContentBase64, 'base64').byteLength,
                          ContentBase64: att.ContentBase64,
                      }))
                    : undefined;

            const reply: LocalJsonStoredMessage = {
                ID: replyId,
                ThreadID: original.ThreadID,
                Folder: 'Sent',
                Direction: 'Outbound',
                From: params.Message.From || mailbox,
                To: recipient,
                ToRecipients: replyToList,
                CCRecipients: params.Message.CCRecipients ? [...params.Message.CCRecipients] : [],
                BCCRecipients: params.Message.BCCRecipients ? [...params.Message.BCCRecipients] : [],
                Subject: subject,
                Body: params.Message.ProcessedBody || params.Message.Body || '',
                HTMLBody: params.Message.ProcessedHTMLBody || params.Message.HTMLBody || undefined,
                ...(replyAttachments ? { Attachments: replyAttachments } : {}),
                IsRead: true,
                CreatedAt: nowIso,
                SentAt: nowIso,
            };

            state.Messages.unshift(reply);
            this.SaveMailbox(state, credentials);

            return {
                Success: true,
                Result: { MessageID: replyId, ThreadID: original.ThreadID },
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async CreateDraft(
        params: CreateDraftParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateDraftResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined,
                params.Message?.From
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const nowIso = new Date().toISOString();
            const draftId = `mock-draft-${crypto.randomUUID()}`;

            const draft: LocalJsonStoredMessage = {
                ID: draftId,
                ThreadID: `thread-${crypto.randomUUID().slice(0, 8)}`,
                Folder: 'Drafts',
                Direction: 'Outbound',
                From: params.Message.From || mailbox,
                To: params.Message.To || '',
                ToRecipients: params.Message.To ? [params.Message.To] : [],
                CCRecipients: params.Message.CCRecipients ? [...params.Message.CCRecipients] : [],
                BCCRecipients: params.Message.BCCRecipients ? [...params.Message.BCCRecipients] : [],
                Subject: params.Message.ProcessedSubject || params.Message.Subject || '',
                Body: params.Message.ProcessedBody || params.Message.Body || '',
                HTMLBody: params.Message.ProcessedHTMLBody || params.Message.HTMLBody || undefined,
                IsRead: true,
                CreatedAt: nowIso,
            };

            state.Messages.unshift(draft);
            this.SaveMailbox(state, credentials);

            return {
                Success: true,
                DraftID: draftId,
                Result: draft,
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async CreateFolder(
        params: CreateFolderParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateFolderResult> {
        try {
            const folderName = (params.FolderName ?? '').trim();
            if (!folderName) {
                return { Success: false, ErrorMessage: 'CreateFolder requires a non-empty FolderName.' };
            }
            const mailbox = this.resolveMailboxIdentifier(
                params.MailboxEmail ?? null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const parentPrefix = (params.ParentFolderID ?? params.ParentFolderName ?? '')
                .split('/')
                .map((s) => s.trim())
                .filter(Boolean)
                .join('/');
            const cleanLeafName = folderName.split('/').map((s) => s.trim()).filter(Boolean).join('/');
            const fullName = parentPrefix ? `${parentPrefix}/${cleanLeafName}` : cleanLeafName;
            const ifNotExists = params.IfNotExists !== false;

            const existingSet = new Map<string, string>();
            for (const base of ['Inbox', 'Sent', 'Drafts', 'Archive', 'Trash']) {
                existingSet.set(base.toLowerCase(), base);
            }
            for (const custom of state.Folders ?? []) {
                if (custom.trim()) {
                    existingSet.set(custom.trim().toLowerCase(), custom.trim());
                }
            }
            for (const msg of state.Messages) {
                if (msg.Folder?.trim()) {
                    existingSet.set(msg.Folder.trim().toLowerCase(), msg.Folder.trim());
                }
            }

            const existingName = existingSet.get(fullName.toLowerCase());
            if (existingName) {
                if (!ifNotExists) {
                    return {
                        Success: false,
                        ErrorMessage: `Folder '${existingName}' already exists.`
                    };
                }
                return {
                    Success: true,
                    AlreadyExisted: true,
                    Folder: {
                        ID: existingName,
                        Name: existingName,
                        ParentFolderID: parentPrefix || undefined,
                        IsSystemFolder: ['inbox', 'sent', 'drafts', 'archive', 'trash'].includes(existingName.toLowerCase()),
                        SystemFolderType: 'other'
                    }
                };
            }

            if (!Array.isArray(state.Folders)) {
                state.Folders = [];
            }
            state.Folders.push(fullName);
            this.SaveMailbox(state, credentials);
            return {
                Success: true,
                AlreadyExisted: false,
                Folder: {
                    ID: fullName,
                    Name: fullName,
                    ParentFolderID: parentPrefix || undefined,
                    IsSystemFolder: false,
                    SystemFolderType: 'other'
                }
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error)
            };
        }
    }

    public override async MoveMessage(
        params: MoveMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<MoveMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'MoveMessage requires MessageID or MessageIDs.' };
            }
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);

            let destFolderName = params.DestinationFolderID?.trim() || params.DestinationFolderName?.trim() || '';
            if (!destFolderName) {
                return { Success: false, ErrorMessage: 'MoveMessage requires DestinationFolderID or DestinationFolderName.' };
            }

            const knownFolders = new Map<string, string>();
            for (const base of ['Inbox', 'Sent', 'Drafts', 'Archive', 'Trash']) {
                knownFolders.set(base.toLowerCase(), base);
            }
            for (const custom of state.Folders ?? []) {
                if (custom.trim()) {
                    knownFolders.set(custom.trim().toLowerCase(), custom.trim());
                }
            }
            for (const msg of state.Messages) {
                if (msg.Folder?.trim()) {
                    knownFolders.set(msg.Folder.trim().toLowerCase(), msg.Folder.trim());
                }
            }

            const matchedFolder = knownFolders.get(destFolderName.toLowerCase());
            if (matchedFolder) {
                destFolderName = matchedFolder;
            } else if (params.CreateFolderIfMissing) {
                if (!Array.isArray(state.Folders)) {
                    state.Folders = [];
                }
                state.Folders.push(destFolderName);
            } else if (params.DestinationFolderName && !params.DestinationFolderID) {
                const notFound: CommunicationStructuredError = {
                    Code: 'FOLDER_NOT_FOUND',
                    Message: `Folder '${destFolderName}' not found in Local JSON Mock mailbox.`,
                    UserActionMessage: `Folder '${destFolderName}' does not exist. Create it first or pass CreateFolderIfMissing=true.`,
                    HttpStatus: 404
                };
                return {
                    Success: false,
                    ErrorMessage: notFound.Message,
                    StructuredError: notFound
                };
            }

            const failures: BatchMessageOperationFailure[] = [];
            const messagesById = IndexByUUID(state.Messages, (m) => m.ID);
            let movedCount = 0;
            for (const id of messageIds) {
                const msg = messagesById.Get(id);
                if (!msg) {
                    failures.push({ MessageID: id, ErrorMessage: `Message '${id}' not found.` });
                    continue;
                }
                msg.Folder = destFolderName;
                msg.IsArchived = this.normalizeLocalFolderAlias(destFolderName) === 'archive';
                movedCount++;
            }

            if (movedCount > 0) {
                this.SaveMailbox(state, credentials);
            }
            const destFolder: MessageFolder = {
                ID: destFolderName,
                Name: destFolderName,
                IsSystemFolder: ['inbox', 'sent', 'drafts', 'archive', 'trash'].includes(destFolderName.toLowerCase()),
                SystemFolderType: 'other'
            };

            if (movedCount === 0 && failures.length > 0) {
                return {
                    Success: false,
                    MovedCount: 0,
                    DestinationFolder: destFolder,
                    FailedMessageIDs: failures,
                    ErrorMessage: failures[0].ErrorMessage
                };
            }

            return {
                Success: failures.length === 0,
                NewMessageID: messageIds.length === 1 ? messageIds[0] : undefined,
                MovedCount: movedCount,
                DestinationFolder: destFolder,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to move ${failures.length} of ${messageIds.length} message(s).` } : {})
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error)
            };
        }
    }

    public override async DeleteMessage(
        params: DeleteMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<DeleteMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'DeleteMessage requires MessageID or MessageIDs.' };
            }
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const failures: BatchMessageOperationFailure[] = [];
            const messagesById = IndexByUUID(state.Messages, (m) => m.ID);
            const removedIds = new UUIDSet();
            let deletedCount = 0;

            for (const id of messageIds) {
                const msg = messagesById.Get(id);
                if (!msg) {
                    failures.push({ MessageID: id, ErrorMessage: `Message '${id}' not found.` });
                    continue;
                }
                if (params.PermanentDelete) {
                    removedIds.Add(msg.ID);
                } else {
                    msg.Folder = 'Trash';
                }
                deletedCount++;
            }
            if (params.PermanentDelete && removedIds.Size > 0) {
                state.Messages = state.Messages.filter((m) => !removedIds.Has(m.ID));
            }

            if (deletedCount > 0) {
                this.SaveMailbox(state, credentials);
            }
            if (deletedCount === 0 && failures.length > 0) {
                return {
                    Success: false,
                    DeletedCount: 0,
                    FailedMessageIDs: failures,
                    ErrorMessage: failures[0].ErrorMessage
                };
            }
            return {
                Success: failures.length === 0,
                DeletedCount: deletedCount,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to delete ${failures.length} of ${messageIds.length} message(s).` } : {})
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async MarkAsRead(
        params: MarkAsReadParams,
        credentials?: ProviderCredentialsBase
    ): Promise<MarkAsReadResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const ids = new UUIDSet(params.MessageIDs);
            let updatedCount = 0;
            for (const msg of state.Messages) {
                if (ids.Has(msg.ID)) {
                    msg.IsRead = params.IsRead;
                    updatedCount++;
                }
            }
            this.SaveMailbox(state, credentials);
            return { Success: true, UpdatedCount: updatedCount };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async ArchiveMessage(
        params: ArchiveMessageParams,
        credentials?: ProviderCredentialsBase
    ): Promise<ArchiveMessageResult> {
        try {
            const messageIds = ResolveBatchMessageIDs(params.MessageID, params.MessageIDs);
            if (messageIds.length === 0) {
                return { Success: false, ErrorMessage: 'ArchiveMessage requires MessageID or MessageIDs.' };
            }
            const mailbox = this.resolveMailboxIdentifier(
                null,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const failures: BatchMessageOperationFailure[] = [];
            const messagesById = IndexByUUID(state.Messages, (m) => m.ID);
            let archivedCount = 0;
            for (const id of messageIds) {
                const msg = messagesById.Get(id);
                if (!msg) {
                    failures.push({ MessageID: id, ErrorMessage: `Message '${id}' not found.` });
                    continue;
                }
                msg.Folder = 'Archive';
                msg.IsArchived = true;
                archivedCount++;
            }
            if (archivedCount > 0) {
                this.SaveMailbox(state, credentials);
            }
            if (archivedCount === 0 && failures.length > 0) {
                return {
                    Success: false,
                    ArchivedCount: 0,
                    FailedMessageIDs: failures,
                    ErrorMessage: failures[0].ErrorMessage
                };
            }
            return {
                Success: failures.length === 0,
                ArchivedCount: archivedCount,
                ...(failures.length > 0 ? { FailedMessageIDs: failures, ErrorMessage: `Failed to archive ${failures.length} of ${messageIds.length} message(s).` } : {})
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    // =========================================================================
    // CALENDAR OPERATIONS
    // =========================================================================

    public override async GetEvents(
        params: GetEventsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetEventsResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);

            const requestedCalId = params.CalendarID?.trim() || 'primary';
            let events = state.Events.filter((evt) => {
                if ((evt.CalendarID?.trim() || 'primary') !== requestedCalId) {
                    return false;
                }
                if (!params.IncludeCancelled && evt.IsCancelled) {
                    return false;
                }
                const startMs = Date.parse(evt.StartTime);
                const endMs = Date.parse(evt.EndTime);
                if (params.StartDateTime && endMs <= params.StartDateTime.getTime()) {
                    return false;
                }
                if (params.EndDateTime && startMs >= params.EndDateTime.getTime()) {
                    return false;
                }
                return true;
            });

            events.sort((a, b) => Date.parse(a.StartTime) - Date.parse(b.StartTime));
            const cap = params.NumEvents > 0 ? params.NumEvents : 25;
            const hasMore = events.length > cap;
            events = events.slice(0, cap);

            return {
                Success: true,
                Events: events.map((e) => this.toGetEventsEvent(e, mailbox)),
                SourceData: events,
                RecurrenceExpanded: false,
                HasMore: hasMore,
            };
        } catch (error) {
            return {
                Success: false,
                Events: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    /** Convenience alias for {@link GetEvents}. */
    public async ListCalendarEvents(
        params: GetEventsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetEventsResult> {
        return this.GetEvents(params, credentials);
    }

    public override async CreateCalendarEvent(
        params: CreateCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CreateCalendarEventResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const nowIso = new Date().toISOString();
            const eventId = params.DryRun ? 'DRY_RUN_EVENT_ID' : `mock-evt-${crypto.randomUUID()}`;
            const onlineUrl = params.IsOnlineMeeting
                ? `https://meet.local.mock/${eventId.slice(-8)}`
                : null;

            const stored: LocalJsonStoredEvent = {
                ID: eventId,
                SeriesID: null,
                ICalUID: `ical-${eventId}@local.mock`,
                Subject: params.Subject,
                Body: params.Body ?? '',
                StartTime: params.StartTime.toISOString(),
                EndTime: params.EndTime.toISOString(),
                TimeZone: params.TimeZone ?? 'UTC',
                IsAllDay: false,
                Location: params.Location ?? null,
                Organizer: mailbox,
                Attendees: (params.Attendees ?? []).map((a) => ({
                    Email: a.Email,
                    Name: a.Name,
                    Required: a.Required ?? true,
                    Response: 'None',
                })),
                IsCancelled: false,
                OnlineMeetingUrl: onlineUrl,
                ShowAs: 'Busy',
                LastModified: nowIso,
            };

            if (params.DryRun) {
                return {
                    Success: true,
                    DryRun: true,
                    Event: this.toGetEventsEvent(stored),
                    OnlineMeetingUrl: onlineUrl,
                    SourceData: { Preview: stored },
                };
            }

            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            state.Events.push(stored);
            this.SaveMailbox(state, credentials);

            return {
                Success: true,
                DryRun: false,
                Event: this.toGetEventsEvent(stored),
                OnlineMeetingUrl: onlineUrl,
                SourceData: { Stored: stored },
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async UpdateCalendarEvent(
        params: UpdateCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<UpdateCalendarEventResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const existing = state.Events.find((e) => UUIDsEqual(e.ID, params.EventID));
            if (!existing) {
                return {
                    Success: false,
                    ErrorMessage: `Calendar event '${params.EventID}' not found in mailbox '${mailbox}'.`,
                };
            }

            const updated: LocalJsonStoredEvent = {
                ...existing,
                Subject: params.Subject ?? existing.Subject,
                Body: params.Body ?? existing.Body,
                StartTime: params.StartTime ? params.StartTime.toISOString() : existing.StartTime,
                EndTime: params.EndTime ? params.EndTime.toISOString() : existing.EndTime,
                TimeZone: params.TimeZone ?? existing.TimeZone,
                Location: params.Location !== undefined ? params.Location : existing.Location,
                Attendees: params.Attendees
                    ? params.Attendees.map((a) => ({
                          Email: a.Email,
                          Name: a.Name,
                          Required: a.Required ?? true,
                          Response: 'None' as const,
                      }))
                    : existing.Attendees,
                LastModified: new Date().toISOString(),
            };

            if (params.DryRun) {
                return {
                    Success: true,
                    DryRun: true,
                    Event: this.toGetEventsEvent(updated),
                    SourceData: { Preview: updated },
                };
            }

            const idx = state.Events.findIndex((e) => UUIDsEqual(e.ID, params.EventID));
            state.Events[idx] = updated;
            this.SaveMailbox(state, credentials);

            return {
                Success: true,
                DryRun: false,
                Event: this.toGetEventsEvent(updated),
                SourceData: { Stored: updated },
            };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async CancelCalendarEvent(
        params: CancelCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CancelCalendarEventResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const existing = state.Events.find((e) => UUIDsEqual(e.ID, params.EventID));
            if (!existing) {
                return {
                    Success: false,
                    ErrorMessage: `Calendar event '${params.EventID}' not found in mailbox '${mailbox}'.`,
                };
            }

            if (params.DryRun) {
                return { Success: true, DryRun: true };
            }

            existing.IsCancelled = true;
            existing.LastModified = new Date().toISOString();
            this.SaveMailbox(state, credentials);

            return { Success: true, DryRun: false };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    /** Convenience alias for {@link CancelCalendarEvent}. */
    public async DeleteCalendarEvent(
        params: CancelCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CancelCalendarEventResult> {
        return this.CancelCalendarEvent(params, credentials);
    }

    public override async RespondToCalendarEvent(
        params: RespondToCalendarEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<RespondToCalendarEventResult> {
        try {
            const mailbox = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const requestedCalId = params.CalendarID?.trim();
            const existing = state.Events.find(
                (e) =>
                    UUIDsEqual(e.ID, params.EventID) &&
                    (!requestedCalId || (e.CalendarID?.trim() || 'primary') === requestedCalId)
            );
            if (!existing) {
                return {
                    Success: false,
                    ErrorMessage: `Calendar event '${params.EventID}' not found in mailbox '${mailbox}'.`,
                };
            }

            if (params.DryRun) {
                return { Success: true, DryRun: true };
            }

            const mappedResponse: LocalJsonStoredEventAttendee['Response'] =
                params.Response === 'Accept'
                    ? 'Accepted'
                    : params.Response === 'TentativelyAccept'
                      ? 'Tentative'
                      : 'Declined';

            const attendee = existing.Attendees.find(
                (a) => a.Email.trim().toLowerCase() === mailbox
            );
            if (attendee) {
                attendee.Response = mappedResponse;
                if (params.Comment !== undefined) {
                    attendee.ResponseComment = params.Comment;
                }
            } else {
                existing.Attendees.push({
                    Email: mailbox,
                    Required: true,
                    Response: mappedResponse,
                    ...(params.Comment !== undefined ? { ResponseComment: params.Comment } : {}),
                });
            }
            if (mappedResponse === 'Declined') {
                existing.ShowAs = 'Free';
            }
            existing.LastModified = new Date().toISOString();
            this.SaveMailbox(state, credentials);

            return { Success: true, DryRun: false };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async GetFreeBusy(
        params: GetFreeBusyParams,
        credentials?: ProviderCredentialsBase
    ): Promise<GetFreeBusyResult> {
        try {
            const startMs = params.StartDateTime.getTime();
            const endMs = params.EndDateTime.getTime();
            const intervalMinutes = Math.max(5, params.AvailabilityViewIntervalMinutes ?? 30);
            const intervalMs = intervalMinutes * 60_000;

            const schedules = params.Schedules.map((scheduleId) => {
                const state = this.LoadOrSeedMailbox(scheduleId, credentials);
                const overlapping = state.Events
                    .filter((evt) => {
                        if (evt.IsCancelled) return false;
                        const s = Date.parse(evt.StartTime);
                        const e = Date.parse(evt.EndTime);
                        return e > startMs && s < endMs;
                    })
                    .sort((a, b) => Date.parse(a.StartTime) - Date.parse(b.StartTime));

                const slots: FreeBusyScheduleSlot[] = overlapping.map((evt) => ({
                    StartTime: new Date(evt.StartTime),
                    EndTime: new Date(evt.EndTime),
                    Status: evt.ShowAs,
                    Subject: evt.Subject,
                }));

                // Build compact Graph-style availability view string ('0'=Free,'1'=Tentative,'2'=Busy,'3'=OOF)
                const chars: string[] = [];
                for (let cursor = startMs; cursor < endMs && chars.length < 480; cursor += intervalMs) {
                    const bucketEnd = Math.min(cursor + intervalMs, endMs);
                    let code = '0';
                    for (const evt of overlapping) {
                        const s = Date.parse(evt.StartTime);
                        const e = Date.parse(evt.EndTime);
                        if (e > cursor && s < bucketEnd) {
                            if (evt.ShowAs === 'OutOfOffice') {
                                code = '3';
                                break;
                            }
                            if (evt.ShowAs === 'Busy' || evt.ShowAs === 'WorkingElsewhere') {
                                code = '2';
                            } else if (evt.ShowAs === 'Tentative' && code === '0') {
                                code = '1';
                            }
                        }
                    }
                    chars.push(code);
                }

                return {
                    ScheduleID: scheduleId,
                    AvailabilityView: chars.join(''),
                    Slots: slots,
                };
            });

            return {
                Success: true,
                Schedules: schedules,
            };
        } catch (error) {
            return {
                Success: false,
                Schedules: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async FindMeetingTimes(
        params: FindMeetingTimesParams,
        credentials?: ProviderCredentialsBase
    ): Promise<FindMeetingTimesResult> {
        try {
            const organizer = this.resolveMailboxIdentifier(
                params.Identifier,
                params.ContextData as MailboxContextData | undefined
            );
            const attendeeEmails = params.Attendees.map((a) => a.Email.trim().toLowerCase());
            const allSchedules = Array.from(new Set([organizer, ...attendeeEmails]));

            const busyBySchedule = new Map<string, Array<{ start: number; end: number }>>();
            for (const email of allSchedules) {
                const state = this.LoadOrSeedMailbox(email, credentials);
                busyBySchedule.set(
                    email,
                    state.Events
                        .filter((e) => !e.IsCancelled && e.ShowAs !== 'Free')
                        .map((e) => ({ start: Date.parse(e.StartTime), end: Date.parse(e.EndTime) }))
                );
            }

            const durationMs = Math.max(15, params.DurationMinutes) * 60_000;
            const stepMs = 30 * 60_000;
            const maxCandidates = Math.max(1, params.MaxCandidates ?? 5);
            const startMs = params.StartDateTime.getTime();
            const endMs = params.EndDateTime.getTime();
            const spanHours = (endMs - startMs) / 3_600_000;

            const suggestions: MeetingTimeSuggestion[] = [];
            // Snap cursor up to nearest 30-minute boundary
            let cursor = Math.ceil(startMs / stepMs) * stepMs;

            while (cursor + durationMs <= endMs && suggestions.length < maxCandidates) {
                const candidateEnd = cursor + durationMs;
                const candidateDate = new Date(cursor);
                const hour = candidateDate.getHours();

                // Prefer business hours (08:00-18:00 local) when searching multi-day windows
                const withinBusinessHours = spanHours <= 12 || (hour >= 8 && hour < 18);
                if (withinBusinessHours) {
                    const isFree = (email: string): boolean => {
                        const blocks = busyBySchedule.get(email) ?? [];
                        return !blocks.some((b) => b.end > cursor && b.start < candidateEnd);
                    };

                    const organizerFree = isFree(organizer);
                    const attendeeStatuses = attendeeEmails.map((email) => ({
                        Email: email,
                        Availability: isFree(email) ? 'free' : 'busy',
                    }));
                    const allFree =
                        organizerFree && attendeeStatuses.every((a) => a.Availability === 'free');

                    if (allFree) {
                        suggestions.push({
                            StartTime: new Date(cursor),
                            EndTime: new Date(candidateEnd),
                            Confidence: 100,
                            OrganizerAvailability: 'free',
                            AttendeeAvailability: attendeeStatuses,
                            SuggestionReason: 'All attendees are available in local JSON calendar.',
                        });
                    }
                }
                cursor += stepMs;
            }

            return {
                Success: true,
                Suggestions: suggestions,
                EmptySuggestionsReason:
                    suggestions.length === 0 ? 'No mutually free meeting slots found in window.' : undefined,
            };
        } catch (error) {
            return {
                Success: false,
                Suggestions: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async VerifyMailboxAccess(
        params: VerifyMailboxAccessParams,
        credentials?: ProviderCredentialsBase
    ): Promise<VerifyMailboxAccessResult> {
        const dir = this.ResolveDataDir(credentials);
        if (!dir) {
            return {
                Success: false,
                Identifier: params.Identifier,
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: `${LOCAL_JSON_COMMUNICATION_PROVIDER_NAME} requires ${MJ_MOCK_COMM_DIR_ENV}.`,
            };
        }
        if (!params.Identifier || params.Identifier.trim().length === 0) {
            return {
                Success: false,
                Identifier: '',
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: 'Mailbox Identifier is required.',
            };
        }
        try {
            this.LoadOrSeedMailbox(params.Identifier, credentials);
            return {
                Success: true,
                Identifier: params.Identifier,
                CanReadMail: true,
                CanReadCalendar: true,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                Identifier: params.Identifier,
                CanReadMail: false,
                CanReadCalendar: false,
                ErrorMessage: msg,
                MailErrorMessage: msg,
                CalendarErrorMessage: msg,
            };
        }
    }

    // =========================================================================
    // STANDARD CALENDAR CRUD OPERATIONS (Calendar.ts contract)
    // =========================================================================

    public override async CreateEvent(
        params: CreateEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CalendarEventResult> {
        const targetErr = CalendarTargetError('CreateEvent', params.Target);
        if (targetErr) {
            return { Success: false, ErrorMessage: targetErr };
        }
        try {
            const mailbox = params.Target.Identifier.trim().toLowerCase();
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const nowIso = new Date().toISOString();
            const eventId = `mock-evt-${crypto.randomUUID()}`;

            const stored: LocalJsonStoredEvent = {
                ID: eventId,
                SeriesID: null,
                ICalUID: `ical-${eventId}@local.mock`,
                CalendarID: params.Target.CalendarID?.trim() || 'primary',
                Subject: params.Event.Subject,
                Body: params.Event.Body ?? '',
                StartTime: params.Event.Start.toISOString(),
                EndTime: params.Event.End.toISOString(),
                TimeZone: params.Event.TimeZone ?? 'UTC',
                IsAllDay: params.Event.IsAllDay ?? false,
                Location: params.Event.Location ?? null,
                Organizer: mailbox,
                Attendees: (params.Event.Attendees ?? []).map((a) => ({
                    Email: a.Email,
                    Name: a.Name,
                    Required: a.Type === 'Required',
                    Response: 'None',
                })),
                IsCancelled: false,
                OnlineMeetingUrl: params.Event.IsOnlineMeeting
                    ? `https://meet.local.mock/${eventId.slice(-8)}`
                    : null,
                ShowAs: 'Busy',
                LastModified: nowIso,
            };

            state.Events.push(stored);
            this.SaveMailbox(state, credentials);
            return { Success: true, Event: this.toCalendarEvent(stored) };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async UpdateEvent(
        params: UpdateEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CalendarEventResult> {
        const targetErr = CalendarTargetError('UpdateEvent', params.Target);
        if (targetErr) {
            return { Success: false, ErrorMessage: targetErr };
        }
        const updateErr = CalendarUpdateError(params.Changes);
        if (updateErr) {
            return { Success: false, ErrorMessage: updateErr };
        }
        try {
            const mailbox = params.Target.Identifier.trim().toLowerCase();
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const idx = state.Events.findIndex((e) => UUIDsEqual(e.ID, params.ExternalEventID));
            if (idx < 0) {
                return {
                    Success: false,
                    ErrorMessage: `Calendar event '${params.ExternalEventID}' not found.`,
                };
            }
            const existing = state.Events[idx];
            const updated: LocalJsonStoredEvent = {
                ...existing,
                Subject: params.Changes.Subject ?? existing.Subject,
                Body: params.Changes.Body ?? existing.Body,
                StartTime: params.Changes.Start ? params.Changes.Start.toISOString() : existing.StartTime,
                EndTime: params.Changes.End ? params.Changes.End.toISOString() : existing.EndTime,
                TimeZone: params.Changes.TimeZone ?? existing.TimeZone,
                IsAllDay: params.Changes.IsAllDay ?? existing.IsAllDay,
                Location: params.Changes.Location !== undefined ? params.Changes.Location : existing.Location,
                Attendees: params.Changes.Attendees
                    ? params.Changes.Attendees.map((a) => ({
                          Email: a.Email,
                          Name: a.Name,
                          Required: a.Type === 'Required',
                          Response: 'None',
                      }))
                    : existing.Attendees,
                LastModified: new Date().toISOString(),
            };
            state.Events[idx] = updated;
            this.SaveMailbox(state, credentials);
            return { Success: true, Event: this.toCalendarEvent(updated) };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async CancelEvent(
        params: CancelEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<BaseMessageResult> {
        const targetErr = CalendarTargetError('CancelEvent', params.Target);
        if (targetErr) {
            return { Success: false, ErrorMessage: targetErr };
        }
        try {
            const mailbox = params.Target.Identifier.trim().toLowerCase();
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const existing = state.Events.find((e) => UUIDsEqual(e.ID, params.ExternalEventID));
            if (existing) {
                existing.IsCancelled = true;
                existing.LastModified = new Date().toISOString();
                this.SaveMailbox(state, credentials);
            }
            return { Success: true };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async GetEvent(
        params: GetEventParams,
        credentials?: ProviderCredentialsBase
    ): Promise<CalendarEventResult> {
        const targetErr = CalendarTargetError('GetEvent', params.Target);
        if (targetErr) {
            return { Success: false, ErrorMessage: targetErr };
        }
        try {
            const mailbox = params.Target.Identifier.trim().toLowerCase();
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const existing = state.Events.find((e) => UUIDsEqual(e.ID, params.ExternalEventID));
            if (!existing) {
                return {
                    Success: false,
                    ErrorMessage: `Calendar event '${params.ExternalEventID}' not found.`,
                };
            }
            return { Success: true, Event: this.toCalendarEvent(existing) };
        } catch (error) {
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public override async SyncEvents(
        params: SyncEventsParams,
        credentials?: ProviderCredentialsBase
    ): Promise<SyncEventsResult> {
        const targetErr = CalendarTargetError('SyncEvents', params.Target);
        if (targetErr) {
            return { Success: false, Changes: [], ErrorMessage: targetErr };
        }
        try {
            const mailbox = params.Target.Identifier.trim().toLowerCase();
            const state = this.LoadOrSeedMailbox(mailbox, credentials);
            const sinceMs = params.SyncToken ? Date.parse(params.SyncToken) : NaN;

            const matching = state.Events.filter((e) => {
                if (Number.isFinite(sinceMs)) {
                    return Date.parse(e.LastModified) > sinceMs;
                }
                const s = Date.parse(e.StartTime);
                const end = Date.parse(e.EndTime);
                if (params.WindowStart && end <= params.WindowStart.getTime()) return false;
                if (params.WindowEnd && s >= params.WindowEnd.getTime()) return false;
                return true;
            });

            return {
                Success: true,
                Changes: matching.map((e) =>
                    e.IsCancelled
                        ? { Kind: 'Removed' as const, ExternalEventID: e.ID }
                        : { Kind: 'Upserted' as const, ExternalEventID: e.ID, Event: this.toCalendarEvent(e) }
                ),
                NextSyncToken: new Date().toISOString(),
            };
        } catch (error) {
            return {
                Success: false,
                Changes: [],
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    // =========================================================================
    // MULTI-SOURCE VIRTUAL OPERATIONS (Email Extras, Calendar State, Slack, Teams)
    // =========================================================================

    /** Toggle `IsStarred` on one or more Email messages. */
    public SetMessageStarred(
        params: { MessageIDs: ReadonlyArray<string>; IsStarred: boolean; ContextData?: MailboxContextData },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(null, params.ContextData);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const ids = new UUIDSet(params.MessageIDs);
        let updatedCount = 0;
        for (const msg of state.Messages) {
            if (ids.Has(msg.ID)) {
                msg.IsStarred = params.IsStarred;
                updatedCount++;
            }
        }
        if (updatedCount > 0) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    /** Set or clear `SnoozedUntil` on one or more Email messages. */
    public SnoozeMessages(
        params: { MessageIDs: ReadonlyArray<string>; SnoozedUntil: string | null; ContextData?: MailboxContextData },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(null, params.ContextData);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const ids = new UUIDSet(params.MessageIDs);
        let updatedCount = 0;
        for (const msg of state.Messages) {
            if (ids.Has(msg.ID)) {
                msg.SnoozedUntil = params.SnoozedUntil;
                updatedCount++;
            }
        }
        if (updatedCount > 0) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    /** Update read, archive, or snooze overlay state on one or more Calendar events. */
    public MarkCalendarEventState(
        params: {
            Identifier: string;
            EventIDs: ReadonlyArray<string>;
            IsRead?: boolean;
            IsArchived?: boolean;
            SnoozedUntil?: string | null;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const hasMutation =
            params.IsRead !== undefined ||
            params.IsArchived !== undefined ||
            params.SnoozedUntil !== undefined;
        if (!hasMutation) {
            return { Success: true, UpdatedCount: 0 };
        }
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const ids = new UUIDSet(params.EventIDs);
        let updatedCount = 0;
        for (const evt of state.Events) {
            if (ids.Has(evt.ID)) {
                if (params.IsRead !== undefined) evt.IsRead = params.IsRead;
                if (params.IsArchived !== undefined) evt.IsArchived = params.IsArchived;
                if (params.SnoozedUntil !== undefined) evt.SnoozedUntil = params.SnoozedUntil;
                updatedCount++;
            }
        }
        if (updatedCount > 0) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    /** Return all Fake Slack channels and DMs from a multi-source mailbox bundle. */
    public GetSlackChannels(
        identifier: string,
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredSlackChannel[] {
        const mailbox = this.resolveMailboxIdentifier(identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        return [...(state.SlackChannels ?? [])];
    }

    /** Return Fake Slack messages filtered by optional channel, thread, or timestamp cursor. */
    public GetSlackMessages(
        params: { Identifier: string; ChannelID?: string; ThreadTs?: string; Since?: Date },
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredSlackMessage[] {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const sinceMs = params.Since ? params.Since.getTime() : NaN;
        return (state.SlackMessages ?? [])
            .filter((msg) => {
                if (params.ChannelID && msg.ChannelID !== params.ChannelID) return false;
                if (params.ThreadTs && msg.ThreadTs !== params.ThreadTs) return false;
                if (Number.isFinite(sinceMs) && Date.parse(msg.CreatedAt) < sinceMs) return false;
                return true;
            })
            .sort((a, b) => Date.parse(a.CreatedAt) - Date.parse(b.CreatedAt));
    }

    /** Post a new Fake Slack message or threaded reply into the multi-source fixture state. */
    public PostSlackMessage(
        params: {
            Identifier: string;
            ChannelID: string;
            ThreadTs?: string | null;
            SenderEmail?: string;
            SenderName?: string;
            Body: string;
        },
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredSlackMessage {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        state.SlackChannels = state.SlackChannels ?? [];
        state.SlackMessages = state.SlackMessages ?? [];

        const now = new Date();
        const ts = `${Math.floor(now.getTime() / 1000)}.${String(now.getMilliseconds()).padStart(6, '0')}`;
        const created: LocalJsonStoredSlackMessage = {
            ID: `mock-slack-${crypto.randomUUID()}`,
            ChannelID: params.ChannelID,
            ThreadTs: params.ThreadTs ?? null,
            Ts: ts,
            SenderEmail: params.SenderEmail || mailbox,
            SenderName: params.SenderName || mailbox,
            Body: params.Body,
            CreatedAt: now.toISOString(),
            IsRead: true,
        };
        state.SlackMessages.push(created);
        this.SaveMailbox(state, credentials);
        return created;
    }

    /**
     * Advance or rewind a Fake Slack channel's `LastReadTs` cursor (channel-level) or update
     * read state for a single Slack thread when `ThreadTs` is provided without touching sibling
     * threads or channel-level cursor state.
     *
     * When `MessageIDs` is supplied, updates are strictly restricted to those messages so
     * unsynced messages (including out-of-order messages with older timestamps) are never
     * silently marked read.
     */
    public MarkSlackChannelRead(
        params: {
            Identifier: string;
            ChannelID: string;
            ThreadTs?: string | null;
            LastReadTs?: string;
            IsRead?: boolean;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number; LastReadTs: string | null } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const isRead = params.IsRead !== false;
        const threadTs = params.ThreadTs?.trim() || null;
        const channel = (state.SlackChannels ?? []).find((c) => UUIDsEqual(c.ID, params.ChannelID));
        const scopeMsgs = this.selectSlackScopeMessages(state.SlackMessages ?? [], params.ChannelID, threadTs);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return {
                Success: true,
                UpdatedCount: 0,
                LastReadTs: threadTs ? null : (channel?.LastReadTs ?? null),
            };
        }

        const maxMsgTs = this.findHighestSlackTs(selection.Filtered);
        const latestTs = this.resolveSlackLastReadTs(params.LastReadTs, isRead, threadTs, maxMsgTs, channel);

        // Only update channel-level LastReadTs when acting on the channel-level thread (no ThreadTs).
        if (channel && !threadTs) {
            channel.LastReadTs = latestTs;
        }
        let updatedCount = 0;
        for (const msg of selection.Filtered) {
            if (!isRead || !latestTs || CompareSlackTs(msg.Ts, latestTs) <= 0) {
                msg.IsRead = isRead;
                updatedCount++;
            }
        }
        const pinnedUnread = this.pinUnsyncedSlackMessagesUnread(
            selection,
            isRead,
            threadTs,
            latestTs,
            mailbox
        );
        if (updatedCount > 0 || pinnedUnread || (channel && !threadTs)) {
            this.SaveMailbox(state, credentials);
        }
        return {
            Success: true,
            UpdatedCount: updatedCount,
            LastReadTs: threadTs ? latestTs : (channel?.LastReadTs ?? latestTs),
        };
    }

    private pinUnsyncedSlackMessagesUnread(
        selection: { Filtered: LocalJsonStoredSlackMessage[]; Excluded: LocalJsonStoredSlackMessage[]; HasFilter: boolean },
        isRead: boolean,
        threadTs: string | null,
        latestTs: string | null,
        mailbox: string
    ): boolean {
        if (!isRead || threadTs || !selection.HasFilter || !latestTs) {
            return false;
        }
        let pinned = false;
        for (const msg of selection.Excluded) {
            if (
                msg.IsRead === undefined &&
                msg.SenderEmail.trim().toLowerCase() !== mailbox &&
                CompareSlackTs(msg.Ts, latestTs) <= 0
            ) {
                msg.IsRead = false;
                pinned = true;
            }
        }
        return pinned;
    }

    private findHighestSlackTs(messages: ReadonlyArray<LocalJsonStoredSlackMessage>): string | null {
        let highest: string | null = null;
        for (const msg of messages) {
            if (msg.Ts && (!highest || CompareSlackTs(msg.Ts, highest) > 0)) {
                highest = msg.Ts;
            }
        }
        return highest;
    }

    private resolveSlackLastReadTs(
        explicitCursor: string | undefined,
        isRead: boolean,
        threadTs: string | null,
        maxMsgTs: string | null,
        channel: LocalJsonStoredSlackChannel | undefined
    ): string | null {
        if (!isRead) {
            return explicitCursor !== undefined ? explicitCursor : null;
        }
        if (explicitCursor !== undefined) {
            return explicitCursor;
        }
        // Never move an existing channel LastReadTs backwards when MarkRead computes the cursor.
        const existingTs = !threadTs ? (channel?.LastReadTs ?? null) : null;
        if (existingTs && maxMsgTs) {
            return CompareSlackTs(existingTs, maxMsgTs) >= 0 ? existingTs : maxMsgTs;
        }
        return maxMsgTs ?? existingTs;
    }

    /**
     * Archive or reopen a Fake Slack thread (when `ThreadTs` is provided) or channel-level stream
     * (when `ThreadTs` is omitted/null) without affecting sibling threads in the same channel.
     *
     * When `MessageIDs` is supplied, restricts message-level updates to those synced IDs and
     * avoids flagging the whole channel archived while unsynced messages exist.
     */
    public ArchiveSlackChannel(
        params: {
            Identifier: string;
            ChannelID: string;
            ThreadTs?: string | null;
            IsArchived: boolean;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const threadTs = params.ThreadTs?.trim() || null;
        const channel = (state.SlackChannels ?? []).find((c) => UUIDsEqual(c.ID, params.ChannelID));
        const scopeMsgs = this.selectSlackScopeMessages(state.SlackMessages ?? [], params.ChannelID, threadTs);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return { Success: true, UpdatedCount: 0 };
        }

        const hasUnsynced = selection.HasFilter && selection.Excluded.length > 0;
        const updateChannelFlag = Boolean(channel && !threadTs && (!params.IsArchived || !hasUnsynced));
        if (updateChannelFlag && channel) {
            channel.IsArchived = params.IsArchived;
            channel.SnoozedUntil = null;
        }
        let updatedCount = 0;
        for (const msg of selection.Filtered) {
            msg.IsArchived = params.IsArchived;
            msg.SnoozedUntil = null;
            updatedCount++;
        }
        if (updatedCount > 0 || updateChannelFlag) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    /**
     * Set or clear `SnoozedUntil` on a Fake Slack thread (when `ThreadTs` is provided) or
     * channel-level stream (when `ThreadTs` is omitted/null).
     *
     * When `MessageIDs` is supplied, restricts message-level updates to those synced IDs and
     * avoids snoozing the whole channel while unsynced messages exist.
     */
    public SnoozeSlackChannel(
        params: {
            Identifier: string;
            ChannelID: string;
            ThreadTs?: string | null;
            SnoozedUntil: string | null;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const threadTs = params.ThreadTs?.trim() || null;
        const channel = (state.SlackChannels ?? []).find((c) => UUIDsEqual(c.ID, params.ChannelID));
        const scopeMsgs = this.selectSlackScopeMessages(state.SlackMessages ?? [], params.ChannelID, threadTs);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return { Success: true, UpdatedCount: 0 };
        }

        const hasUnsynced = selection.HasFilter && selection.Excluded.length > 0;
        const updateChannelFlag = Boolean(channel && !threadTs && (params.SnoozedUntil === null || !hasUnsynced));
        if (updateChannelFlag && channel) {
            channel.SnoozedUntil = params.SnoozedUntil;
            if (params.SnoozedUntil !== null) {
                channel.IsArchived = false;
            }
        }
        let updatedCount = 0;
        for (const msg of selection.Filtered) {
            msg.SnoozedUntil = params.SnoozedUntil;
            if (params.SnoozedUntil !== null) {
                msg.IsArchived = false;
            }
            updatedCount++;
        }
        if (updatedCount > 0 || updateChannelFlag) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    private restrictMessagesByIds<T extends { ID: string }>(
        messages: ReadonlyArray<T>,
        messageIds: ReadonlyArray<string> | undefined
    ): { Filtered: T[]; Excluded: T[]; HasFilter: boolean } {
        if (messageIds === undefined) {
            return { Filtered: [...messages], Excluded: [], HasFilter: false };
        }
        const allowed = new UUIDSet(messageIds.map((id) => id.trim()).filter(Boolean));
        const filtered: T[] = [];
        const excluded: T[] = [];
        for (const msg of messages) {
            if (allowed.Has(msg.ID)) {
                filtered.push(msg);
            } else {
                excluded.push(msg);
            }
        }
        return { Filtered: filtered, Excluded: excluded, HasFilter: true };
    }

    private selectSlackScopeMessages(
        messages: ReadonlyArray<LocalJsonStoredSlackMessage>,
        channelId: string,
        threadTs: string | null
    ): LocalJsonStoredSlackMessage[] {
        return messages.filter((msg) => {
            if (msg.ChannelID !== channelId) return false;
            if (threadTs) {
                return msg.ThreadTs === threadTs;
            }
            return !msg.ThreadTs;
        });
    }

    /** Return all Fake Teams 1:1 and group chats from a multi-source mailbox bundle. */
    public GetTeamsChats(
        identifier: string,
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredTeamsChat[] {
        const mailbox = this.resolveMailboxIdentifier(identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        return [...(state.TeamsChats ?? [])];
    }

    /** Return Fake Teams messages filtered by optional chat ID or timestamp cursor. */
    public GetTeamsMessages(
        params: { Identifier: string; ChatID?: string; Since?: Date },
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredTeamsMessage[] {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const sinceMs = params.Since ? params.Since.getTime() : NaN;
        return (state.TeamsMessages ?? [])
            .filter((msg) => {
                if (params.ChatID && msg.ChatID !== params.ChatID) return false;
                if (Number.isFinite(sinceMs) && Date.parse(msg.CreatedAt) < sinceMs) return false;
                return true;
            })
            .sort((a, b) => Date.parse(a.CreatedAt) - Date.parse(b.CreatedAt));
    }

    /** Post a new Fake Teams message or reply into a 1:1 or group chat. */
    public PostTeamsMessage(
        params: {
            Identifier: string;
            ChatID: string;
            ReplyToMessageID?: string | null;
            SenderEmail?: string;
            SenderName?: string;
            Body: string;
            BodyHTML?: string;
        },
        credentials?: ProviderCredentialsBase
    ): LocalJsonStoredTeamsMessage {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        state.TeamsChats = state.TeamsChats ?? [];
        state.TeamsMessages = state.TeamsMessages ?? [];

        const nowIso = new Date().toISOString();
        const created: LocalJsonStoredTeamsMessage = {
            ID: `mock-teams-${crypto.randomUUID()}`,
            ChatID: params.ChatID,
            ReplyToMessageID: params.ReplyToMessageID ?? null,
            SenderEmail: params.SenderEmail || mailbox,
            SenderName: params.SenderName || mailbox,
            Body: params.Body,
            BodyHTML: params.BodyHTML,
            CreatedAt: nowIso,
            IsRead: true,
        };
        state.TeamsMessages.push(created);
        this.SaveMailbox(state, credentials);
        return created;
    }

    /**
     * Advance or clear a Fake Teams chat's whole-chat `LastReadAt` watermark while honoring
     * per-message timestamps and optional `MessageIDs` scoping. Never defaults `LastReadAt`
     * to current wall-clock time; instead derives it from the latest target message `CreatedAt`.
     */
    public MarkTeamsChatRead(
        params: {
            Identifier: string;
            ChatID: string;
            LastReadAt?: string;
            IsRead?: boolean;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number; LastReadAt: string | null } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const isRead = params.IsRead !== false;
        const chat = (state.TeamsChats ?? []).find((c) => UUIDsEqual(c.ID, params.ChatID));
        const scopeMsgs = (state.TeamsMessages ?? []).filter((msg) => msg.ChatID === params.ChatID);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return { Success: true, UpdatedCount: 0, LastReadAt: chat?.LastReadAt ?? null };
        }

        const maxMsgIso = this.findLatestTeamsCreatedAt(selection.Filtered);
        const watermark = this.resolveTeamsLastReadAt(params.LastReadAt, isRead, maxMsgIso, chat);
        const watermarkMs = watermark ? Date.parse(watermark) : NaN;
        if (chat) {
            chat.LastReadAt = watermark;
        }

        const updatedCount = this.applyTeamsReadStateToMessages(selection.Filtered, isRead, watermark, watermarkMs);
        const pinnedUnread = this.pinUnsyncedTeamsMessagesUnread(selection, isRead, watermarkMs, mailbox);
        if (updatedCount > 0 || pinnedUnread || Boolean(chat)) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount, LastReadAt: watermark };
    }

    private findLatestTeamsCreatedAt(messages: ReadonlyArray<LocalJsonStoredTeamsMessage>): string | null {
        let latestIso: string | null = null;
        let latestMs = -Infinity;
        for (const msg of messages) {
            const ms = Date.parse(msg.CreatedAt);
            if (Number.isFinite(ms) && ms > latestMs) {
                latestMs = ms;
                latestIso = msg.CreatedAt;
            }
        }
        return latestIso;
    }

    private resolveTeamsLastReadAt(
        explicitWatermark: string | undefined,
        isRead: boolean,
        maxMsgIso: string | null,
        chat: LocalJsonStoredTeamsChat | undefined
    ): string | null {
        if (!isRead) {
            return explicitWatermark !== undefined ? explicitWatermark : null;
        }
        if (explicitWatermark !== undefined) {
            return explicitWatermark;
        }
        // Never default to current wall-clock time or move an existing watermark backwards implicitly.
        const existingIso = chat?.LastReadAt ?? null;
        if (existingIso && maxMsgIso) {
            const existingMs = Date.parse(existingIso);
            const maxMs = Date.parse(maxMsgIso);
            if (Number.isFinite(existingMs) && Number.isFinite(maxMs)) {
                return existingMs >= maxMs ? existingIso : maxMsgIso;
            }
        }
        return maxMsgIso ?? existingIso;
    }

    private applyTeamsReadStateToMessages(
        messages: ReadonlyArray<LocalJsonStoredTeamsMessage>,
        isRead: boolean,
        watermark: string | null,
        watermarkMs: number
    ): number {
        let updatedCount = 0;
        for (const msg of messages) {
            if (!isRead) {
                msg.IsRead = false;
                updatedCount++;
                continue;
            }
            if (!Number.isFinite(watermarkMs)) {
                if (!watermark) {
                    msg.IsRead = true;
                    updatedCount++;
                }
                continue;
            }
            const msgMs = Date.parse(msg.CreatedAt);
            if (Number.isFinite(msgMs) && msgMs <= watermarkMs) {
                msg.IsRead = true;
                updatedCount++;
            }
        }
        return updatedCount;
    }

    private pinUnsyncedTeamsMessagesUnread(
        selection: { Filtered: LocalJsonStoredTeamsMessage[]; Excluded: LocalJsonStoredTeamsMessage[]; HasFilter: boolean },
        isRead: boolean,
        watermarkMs: number,
        mailbox: string
    ): boolean {
        if (!isRead || !selection.HasFilter || !Number.isFinite(watermarkMs)) {
            return false;
        }
        let pinned = false;
        for (const msg of selection.Excluded) {
            const msgMs = Date.parse(msg.CreatedAt);
            if (
                msg.IsRead === undefined &&
                msg.SenderEmail.trim().toLowerCase() !== mailbox &&
                Number.isFinite(msgMs) &&
                msgMs <= watermarkMs
            ) {
                msg.IsRead = false;
                pinned = true;
            }
        }
        return pinned;
    }

    /**
     * Archive or reopen a Fake Teams chat and its messages.
     * When `MessageIDs` is supplied, updates only those synced messages and avoids marking
     * the whole chat archived while unsynced messages exist.
     */
    public ArchiveTeamsChat(
        params: {
            Identifier: string;
            ChatID: string;
            IsArchived: boolean;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const chat = (state.TeamsChats ?? []).find((c) => UUIDsEqual(c.ID, params.ChatID));
        const scopeMsgs = (state.TeamsMessages ?? []).filter((msg) => msg.ChatID === params.ChatID);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return { Success: true, UpdatedCount: 0 };
        }

        const hasUnsynced = selection.HasFilter && selection.Excluded.length > 0;
        const updateChatFlag = Boolean(chat && (!params.IsArchived || !hasUnsynced));
        if (updateChatFlag && chat) {
            chat.IsArchived = params.IsArchived;
            chat.SnoozedUntil = null;
        }
        let updatedCount = 0;
        for (const msg of selection.Filtered) {
            msg.IsArchived = params.IsArchived;
            msg.SnoozedUntil = null;
            updatedCount++;
        }
        if (updatedCount > 0 || updateChatFlag) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }

    /**
     * Set or clear `SnoozedUntil` on a Fake Teams chat and its messages.
     * When `MessageIDs` is supplied, updates only those synced messages and avoids snoozing
     * the whole chat while unsynced messages exist.
     */
    public SnoozeTeamsChat(
        params: {
            Identifier: string;
            ChatID: string;
            SnoozedUntil: string | null;
            MessageIDs?: ReadonlyArray<string>;
        },
        credentials?: ProviderCredentialsBase
    ): { Success: boolean; UpdatedCount: number } {
        const mailbox = this.resolveMailboxIdentifier(params.Identifier);
        const state = this.LoadOrSeedMailbox(mailbox, credentials);
        const chat = (state.TeamsChats ?? []).find((c) => UUIDsEqual(c.ID, params.ChatID));
        const scopeMsgs = (state.TeamsMessages ?? []).filter((msg) => msg.ChatID === params.ChatID);
        const selection = this.restrictMessagesByIds(scopeMsgs, params.MessageIDs);
        if (selection.HasFilter && selection.Filtered.length === 0) {
            return { Success: true, UpdatedCount: 0 };
        }

        const hasUnsynced = selection.HasFilter && selection.Excluded.length > 0;
        const updateChatFlag = Boolean(chat && (params.SnoozedUntil === null || !hasUnsynced));
        if (updateChatFlag && chat) {
            chat.SnoozedUntil = params.SnoozedUntil;
            if (params.SnoozedUntil !== null) {
                chat.IsArchived = false;
            }
        }
        let updatedCount = 0;
        for (const msg of selection.Filtered) {
            msg.SnoozedUntil = params.SnoozedUntil;
            if (params.SnoozedUntil !== null) {
                msg.IsArchived = false;
            }
            updatedCount++;
        }
        if (updatedCount > 0 || updateChatFlag) {
            this.SaveMailbox(state, credentials);
        }
        return { Success: true, UpdatedCount: updatedCount };
    }
}

let _localJsonProviderRegistered = false;

/**
 * Programmatically registers {@link LocalJsonCommunicationProvider} with `MJGlobal.ClassFactory`
 * when `@memberjunction/communication-engine` is loaded (avoiding static manifest coupling in
 * `ServerBootstrap` while keeping `ClassFactory.CreateInstance(BaseCommunicationProvider, 'Local JSON Mock')` active).
 */
export function LoadLocalJsonCommunicationProvider(): void {
    if (_localJsonProviderRegistered) {
        return;
    }
    const cf = MJGlobal.Instance?.ClassFactory;
    if (cf && typeof cf.Register === 'function') {
        const existing =
            typeof cf.GetRegistration === 'function'
                ? cf.GetRegistration(BaseCommunicationProvider, LOCAL_JSON_COMMUNICATION_PROVIDER_NAME)
                : undefined;
        if (!existing) {
            cf.Register(BaseCommunicationProvider, LocalJsonCommunicationProvider, LOCAL_JSON_COMMUNICATION_PROVIDER_NAME);
        }
        _localJsonProviderRegistered = true;
    }
}

LoadLocalJsonCommunicationProvider();
