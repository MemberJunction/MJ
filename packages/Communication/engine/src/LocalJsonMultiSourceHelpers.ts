import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
    LocalJsonMailboxState,
    LocalJsonStoredEvent,
    LocalJsonStoredMessage,
} from './LocalJsonCommunicationProvider';

/** Attachment metadata carried by a local JSON mock email message. */
export interface LocalJsonStoredAttachment {
    ID: string;
    FileName: string;
    ContentType: string;
    SizeBytes: number;
    ContentBase64?: string;
}

/** Participant descriptor used by Fake Slack channels and Fake Teams chats. */
export interface LocalJsonParticipant {
    Email: string;
    Name?: string;
    Handle?: string;
}

/** Reaction entry on a Fake Slack message. */
export interface LocalJsonSlackReaction {
    Name: string;
    Users: string[];
}

/** Fake Slack channel or DM definition inside a multi-source JSON fixture bundle. */
export interface LocalJsonStoredSlackChannel {
    ID: string;
    Name: string;
    Kind: 'Channel' | 'DM' | 'GroupDM';
    IsPrivate?: boolean;
    IsBusy?: boolean;
    Participants: LocalJsonParticipant[];
    LastReadTs?: string | null;
    IsArchived?: boolean;
    SnoozedUntil?: string | null;
}

/** Fake Slack message inside a multi-source JSON fixture bundle. */
export interface LocalJsonStoredSlackMessage {
    ID: string;
    ChannelID: string;
    ThreadTs?: string | null;
    Ts: string;
    SenderEmail: string;
    SenderName?: string;
    SenderHandle?: string;
    Body: string;
    Reactions?: LocalJsonSlackReaction[];
    CreatedAt: string;
    IsRead?: boolean;
    IsArchived?: boolean;
    SnoozedUntil?: string | null;
}

/** Fake Teams 1:1 or group chat inside a multi-source JSON fixture bundle. */
export interface LocalJsonStoredTeamsChat {
    ID: string;
    Topic?: string | null;
    ChatType: 'OneOnOne' | 'Group';
    Participants: LocalJsonParticipant[];
    LastReadAt?: string | null;
    IsArchived?: boolean;
    SnoozedUntil?: string | null;
}

/** Fake Teams message inside a multi-source JSON fixture bundle. */
export interface LocalJsonStoredTeamsMessage {
    ID: string;
    ChatID: string;
    ReplyToMessageID?: string | null;
    SenderEmail: string;
    SenderName?: string;
    Body: string;
    BodyHTML?: string;
    CreatedAt: string;
    IsRead?: boolean;
    IsArchived?: boolean;
    SnoozedUntil?: string | null;
}

/** Bundle of multi-source items accepted by {@link AppendLocalJsonItems} and chunk/NDJSON readers. */
export interface LocalJsonAppendBundle {
    Messages?: LocalJsonStoredMessage[];
    Events?: LocalJsonStoredEvent[];
    SlackChannels?: LocalJsonStoredSlackChannel[];
    SlackMessages?: LocalJsonStoredSlackMessage[];
    TeamsChats?: LocalJsonStoredTeamsChat[];
    TeamsMessages?: LocalJsonStoredTeamsMessage[];
}

/** Options controlling {@link AppendLocalJsonItems} output format and target resolution. */
export interface LocalJsonAppendOptions {
    Format?: 'chunk' | 'ndjson';
    FixtureFilePath?: string;
}

/** Result returned by {@link AppendLocalJsonItems}. */
export interface LocalJsonAppendResult {
    FilePath: string;
    AppendedCount: number;
}

const SLACK_TS_PATTERN = /^(\d+)(?:\.(\d+))?$/;

/**
 * Compare two Slack timestamp strings (e.g. `'1766649900.000100'`) numerically by
 * integer seconds first and then by fractional seconds (zero-padded to equal precision).
 * Returns `< 0` if `a < b`, `0` if numerically equal, and `> 0` if `a > b`.
 */
export function CompareSlackTs(a: string, b: string): number {
    const aTrim = a.trim();
    const bTrim = b.trim();
    const aMatch = SLACK_TS_PATTERN.exec(aTrim);
    const bMatch = SLACK_TS_PATTERN.exec(bTrim);
    if (!aMatch || !bMatch) {
        return aTrim < bTrim ? -1 : aTrim > bTrim ? 1 : 0;
    }
    const aSec = aMatch[1].replace(/^0+/, '') || '0';
    const bSec = bMatch[1].replace(/^0+/, '') || '0';
    if (aSec.length !== bSec.length) {
        return aSec.length < bSec.length ? -1 : 1;
    }
    if (aSec !== bSec) {
        return aSec < bSec ? -1 : 1;
    }
    const aFracRaw = aMatch[2] ?? '';
    const bFracRaw = bMatch[2] ?? '';
    const maxLen = Math.max(aFracRaw.length, bFracRaw.length);
    if (maxLen === 0) {
        return 0;
    }
    const aFrac = aFracRaw.padEnd(maxLen, '0');
    const bFrac = bFracRaw.padEnd(maxLen, '0');
    if (aFrac !== bFrac) {
        return aFrac < bFrac ? -1 : 1;
    }
    return 0;
}

/**
 * Strip a trailing `.json` extension from a mailbox file path to derive its sibling
 * `.chunks/` directory and `.append.ndjson` log path.
 */
export function GetLocalJsonMailboxBasePath(mailboxFilePath: string): string {
    return mailboxFilePath.toLowerCase().endsWith('.json')
        ? mailboxFilePath.slice(0, -5)
        : mailboxFilePath;
}

/**
 * Sanitize an email or mailbox identifier into a safe `<name>.json` filename.
 */
export function SanitizeLocalJsonFilename(identifier: string): string {
    const normalized = identifier.trim().toLowerCase();
    const safe = normalized.replace(/[^a-z0-9._@+-]/g, '_').replace(/^\.+/, '');
    return `${safe || 'default'}.json`;
}

/**
 * Deep-clone a mailbox state so in-memory overlay mutations never share references with callers.
 */
export function CloneLocalJsonMailboxState(state: LocalJsonMailboxState): LocalJsonMailboxState {
    return structuredClone(state);
}

/**
 * Normalize a raw parsed JSON object into a complete {@link LocalJsonMailboxState}.
 */
export function NormalizeLocalJsonMailboxState(
    parsed: Partial<LocalJsonMailboxState>,
    fallbackMailbox: string
): LocalJsonMailboxState {
    return {
        Mailbox: parsed.Mailbox || fallbackMailbox,
        SeededAt: parsed.SeededAt || new Date().toISOString(),
        Folders: Array.isArray(parsed.Folders) ? [...parsed.Folders] : [],
        Messages: Array.isArray(parsed.Messages) ? [...parsed.Messages] : [],
        Events: Array.isArray(parsed.Events) ? [...parsed.Events] : [],
        SlackChannels: Array.isArray(parsed.SlackChannels) ? [...parsed.SlackChannels] : [],
        SlackMessages: Array.isArray(parsed.SlackMessages) ? [...parsed.SlackMessages] : [],
        TeamsChats: Array.isArray(parsed.TeamsChats) ? [...parsed.TeamsChats] : [],
        TeamsMessages: Array.isArray(parsed.TeamsMessages) ? [...parsed.TeamsMessages] : [],
    };
}

/**
 * Append only unseen items (by immutable `ID`) from `source` into `target`.
 * Never overwrites or clobbers any existing record's mutated state (`IsRead`, `IsArchived`,
 * `IsStarred`, `SnoozedUntil`, `LastReadTs`, `LastReadAt`, etc.).
 */
export function MergeUnseenLocalJsonBundle(
    target: LocalJsonMailboxState,
    source: Partial<LocalJsonAppendBundle>
): number {
    let added = 0;
    added += mergeById(target.Messages, source.Messages);
    added += mergeById(target.Events, source.Events);
    target.SlackChannels = target.SlackChannels ?? [];
    target.SlackMessages = target.SlackMessages ?? [];
    target.TeamsChats = target.TeamsChats ?? [];
    target.TeamsMessages = target.TeamsMessages ?? [];
    added += mergeById(target.SlackChannels, source.SlackChannels);
    added += mergeById(target.SlackMessages, source.SlackMessages);
    added += mergeById(target.TeamsChats, source.TeamsChats);
    added += mergeById(target.TeamsMessages, source.TeamsMessages);
    return added;
}

function mergeById<T extends { ID: string }>(target: T[], incoming?: ReadonlyArray<T>): number {
    if (!Array.isArray(incoming) || incoming.length === 0) {
        return 0;
    }
    const existingIds = new Set<string>(target.map((item) => item.ID));
    let count = 0;
    for (const item of incoming) {
        if (!item || typeof item.ID !== 'string' || item.ID.trim().length === 0) {
            continue;
        }
        if (existingIds.has(item.ID)) {
            continue;
        }
        existingIds.add(item.ID);
        target.push(structuredClone(item));
        count++;
    }
    return count;
}

/**
 * Read all append-only chunk files (`<base>.chunks/*.json`) and NDJSON lines
 * (`<base>.append.ndjson`) for a mailbox file path, merging only unseen IDs into `state`.
 */
export function MergeExternalAppendFilesIntoState(
    mailboxFilePath: string,
    state: LocalJsonMailboxState
): number {
    const basePath = GetLocalJsonMailboxBasePath(mailboxFilePath);
    let added = 0;
    added += mergeChunksDirectory(`${basePath}.chunks`, state);
    added += mergeNdjsonFile(`${basePath}.append.ndjson`, state);
    return added;
}

function mergeChunksDirectory(chunksDir: string, state: LocalJsonMailboxState): number {
    if (!fs.existsSync(chunksDir)) {
        return 0;
    }
    const entries = fs
        .readdirSync(chunksDir)
        .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
        .sort();
    let added = 0;
    for (const fileName of entries) {
        const fullPath = path.join(chunksDir, fileName);
        const parsed = tryParseJsonFile(fullPath);
        if (parsed) {
            added += MergeUnseenLocalJsonBundle(state, parsed);
        }
    }
    return added;
}

function mergeNdjsonFile(ndjsonPath: string, state: LocalJsonMailboxState): number {
    if (!fs.existsSync(ndjsonPath)) {
        return 0;
    }
    const content = fs.readFileSync(ndjsonPath, 'utf8');
    const lines = content.split(/\r?\n/);
    let added = 0;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
            const parsed = JSON.parse(line) as Partial<LocalJsonAppendBundle>;
            if (parsed && typeof parsed === 'object') {
                added += MergeUnseenLocalJsonBundle(state, parsed);
            }
        } catch {
            // Skip incomplete trailing line if another writer is mid-flush
        }
    }
    return added;
}

function tryParseJsonFile(filePath: string): Partial<LocalJsonAppendBundle> | null {
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Partial<LocalJsonAppendBundle>) : null;
    } catch {
        return null;
    }
}

function countAppendItems(items: LocalJsonAppendBundle): number {
    return (
        (items.Messages?.length ?? 0) +
        (items.Events?.length ?? 0) +
        (items.SlackChannels?.length ?? 0) +
        (items.SlackMessages?.length ?? 0) +
        (items.TeamsChats?.length ?? 0) +
        (items.TeamsMessages?.length ?? 0)
    );
}

/**
 * Atomically write a JSON payload to disk using a sibling temporary file + `fs.renameSync`
 * so concurrent readers never observe partial or truncated JSON.
 */
export function WriteJsonFileAtomically(filePath: string, payload: unknown): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpName = `.tmp-${process.pid}-${crypto.randomUUID()}.json`;
    const tmpPath = path.join(dir, tmpName);
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
}

/**
 * Atomically append fresh multi-source records (Email, Calendar, Slack, Teams) for a mailbox
 * without touching or rewriting the base fixture JSON file.
 *
 * Designed for continuous external generators (e.g., More Cheese's Loom) running concurrently
 * while MJAPI is syncing:
 * - `Format: 'chunk'` (default): writes an atomic drop-in JSON file into `<base>.chunks/`.
 * - `Format: 'ndjson'`: appends a single newline-terminated JSON line to `<base>.append.ndjson`.
 */
export function AppendLocalJsonItems(
    dir: string,
    mailbox: string,
    items: LocalJsonAppendBundle,
    options?: LocalJsonAppendOptions
): LocalJsonAppendResult {
    const normalizedMailbox = mailbox.trim().toLowerCase() || 'default@local.mock';
    const mailboxFilePath =
        options?.FixtureFilePath?.trim() ||
        path.join(dir, SanitizeLocalJsonFilename(normalizedMailbox));
    const basePath = GetLocalJsonMailboxBasePath(mailboxFilePath);
    const appendedCount = countAppendItems(items);
    const format = options?.Format ?? 'chunk';

    if (format === 'ndjson') {
        const ndjsonPath = `${basePath}.append.ndjson`;
        fs.mkdirSync(path.dirname(ndjsonPath), { recursive: true });
        fs.appendFileSync(ndjsonPath, `${JSON.stringify(items)}\n`, 'utf8');
        return { FilePath: ndjsonPath, AppendedCount: appendedCount };
    }

    const chunksDir = `${basePath}.chunks`;
    fs.mkdirSync(chunksDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const chunkPath = path.join(chunksDir, `${stamp}-${crypto.randomUUID()}.json`);
    WriteJsonFileAtomically(chunkPath, items);
    return { FilePath: chunkPath, AppendedCount: appendedCount };
}
