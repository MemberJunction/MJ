/**
 * @fileoverview Real MemberJunction data service for Mobile Unified Inbox backed by
 * `'MJ: User Notifications'` (`MJUserNotificationEntity`) and per-user triage state stored
 * in `'MJ: User Settings'` (`MJUserSettingEntity`, key {@link MOBILE_INBOX_TRIAGE_SETTING_KEY}).
 *
 * Loads live notifications scoped to the signed-in user via `RunView` (`ResultType: 'simple'`),
 * excludes archived and actively-snoozed rows, and commits 1-tap Archive / Snooze triage actions
 * via `BaseEntity.Save()` (checking boolean return value and `LatestResult?.CompleteMessage`).
 *
 * Keeping triage state in `'MJ: User Settings'` leaves `MJ: User Notifications.ResourceConfiguration`
 * completely untouched so producer-owned dedupe keys and record-link payloads (such as Predictive
 * Studio's `PublishNotifications.AlreadySent()`) remain intact.
 */

import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    InboxGetNotificationOperation,
    InboxListFeedOperation,
    type MJUserNotificationEntity,
    type MJUserSettingEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDSet } from '@memberjunction/global';
import {
    ClassifyNotificationMessage,
    FormatRelativeNotificationTime,
    type InboxFeedItem,
    type InboxNotificationFeedItem,
} from '@memberjunction/notifications-core';
import {
    DEFAULT_INBOX_SNOOZE_HOURS,
    type InboxChannel,
    type InboxLinkedEntity,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';

/** Canonical MJ entity backing mobile Unified Inbox items. */
export const MJ_INBOX_ENTITY_NAME = 'MJ: User Notifications';

/** Canonical MJ entity persisting per-user mobile inbox triage state. */
export const MJ_USER_SETTINGS_ENTITY_NAME = 'MJ: User Settings';

/** `MJ: User Settings` key storing this user's mobile inbox archive/snooze map. */
export const MOBILE_INBOX_TRIAGE_SETTING_KEY = 'mobile.inbox.triageState';

const TARGET_VISIBLE_INBOX_ROWS = 50; // Bounds visible untriaged mobile inbox threads returned per load
const INBOX_FETCH_PAGE_SIZE = 50; // RunView batch size per page when scanning past snoozed/archived rows
const MAX_INBOX_SCAN_PAGES = 20; // Bounds pagination scan against unbounded notification histories
const MAX_SQL_EXCLUDED_INBOX_IDS = 200; // Caps SQL NOT IN clause length; pagination scans past any remainder
const MS_PER_HOUR = 60 * 60 * 1000; // Standard 1-hour millisecond conversion
const ARCHIVED_TRIAGE_RETENTION_DAYS = 90; // Retains explicit archived IDs for 90 days until the SQL/row read-age cutoff takes over
const ARCHIVED_TRIAGE_RETENTION_MS = ARCHIVED_TRIAGE_RETENTION_DAYS * 24 * MS_PER_HOUR; // 90-day retention window in ms matching BuildInboxExtraFilter

/** Persisted per-notification triage state stored in `'MJ: User Settings'`. */
export interface InboxTriageEntry {
    readonly State: 'archived' | 'snoozed';
    readonly ArchivedAt?: string;
    readonly SnoozedUntil?: string;
}

/** Map of normalized notification ID -> {@link InboxTriageEntry}. */
export type InboxTriageMap = Record<string, InboxTriageEntry>;

/** Narrow `RunView` simple-row projection of `MJ: User Notifications`. */
export interface UserNotificationInboxRow {
    readonly ID: string;
    readonly UserID?: string | null;
    readonly Title?: string | null;
    readonly Message?: string | null;
    readonly Unread?: boolean | null;
    readonly ReadAt?: Date | string | null;
    readonly ResourceType?: string | null;
    readonly ResourceRecordID?: string | null;
    readonly ResourceConfiguration?: string | null;
    readonly NotificationType?: string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

/** Result returned by {@link LoadInboxThreadByIdFromMJ}. */
export type LoadInboxThreadByIdResult =
    | { readonly Status: 'found'; readonly Thread: InboxThreadItem }
    | { readonly Status: 'archived' }
    | { readonly Status: 'snoozed' }
    | { readonly Status: 'not_found' }
    | { readonly Status: 'unavailable'; readonly Error: string | null };

/** Result returned by {@link LoadInboxThreadsFromMJ}. */
export interface LoadInboxThreadsResult {
    readonly Available: boolean;
    readonly Threads: readonly InboxThreadItem[];
    readonly Error: string | null;
}

interface UserSettingValueRow {
    readonly ID: string;
    readonly Value?: string | null;
}

const triageWriteQueues = new Map<string, Promise<void>>();

/**
 * Serializes read-modify-write updates to a user's `MJ: User Settings` triage map so rapid
 * back-to-back Archive/Snooze commits never overwrite each other.
 */
async function enqueueInboxTriageWrite<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const queueKey = NormalizeUUID(userId);
    const previous = triageWriteQueues.get(queueKey) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.then(
        () => undefined,
        () => undefined,
    );
    triageWriteQueues.set(queueKey, tail);
    try {
        return await run;
    } finally {
        if (triageWriteQueues.get(queueKey) === tail) {
            triageWriteQueues.delete(queueKey);
        }
    }
}

function parseConfigJson(raw: string | null | undefined): Record<string, unknown> {
    if (!raw || !raw.trim().startsWith('{')) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        // Ignore malformed JSON configuration
    }
    return {};
}

function parseTriageEntry(rawValue: unknown): InboxTriageEntry | null {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
        return null;
    }
    const obj = rawValue as Record<string, unknown>;
    const rawState =
        typeof obj['State'] === 'string'
            ? obj['State'].trim().toLowerCase()
            : typeof obj['state'] === 'string'
              ? obj['state'].trim().toLowerCase()
              : '';
    if (rawState === 'archived') {
        const archivedAt =
            typeof obj['ArchivedAt'] === 'string'
                ? obj['ArchivedAt']
                : typeof obj['archivedAt'] === 'string'
                  ? obj['archivedAt']
                  : undefined;
        return archivedAt ? { State: 'archived', ArchivedAt: archivedAt } : { State: 'archived' };
    }
    if (rawState === 'snoozed') {
        const snoozedUntil =
            typeof obj['SnoozedUntil'] === 'string'
                ? obj['SnoozedUntil']
                : typeof obj['snoozedUntil'] === 'string'
                  ? obj['snoozedUntil']
                  : undefined;
        return snoozedUntil
            ? { State: 'snoozed', SnoozedUntil: snoozedUntil }
            : { State: 'snoozed' };
    }
    return null;
}

/** Parses a persisted JSON triage map from `'MJ: User Settings'`, normalizing all keys. */
export function ParseInboxTriageMap(raw: string | null | undefined): InboxTriageMap {
    const parsed = parseConfigJson(raw);
    const result: InboxTriageMap = {};
    for (const [rawKey, rawValue] of Object.entries(parsed)) {
        const key = NormalizeUUID(rawKey);
        if (!key) continue;
        const entry = parseTriageEntry(rawValue);
        if (entry) {
            result[key] = entry;
        }
    }
    return result;
}

function parseTimestampMs(raw: Date | string | null | undefined): number | null {
    if (!raw) return null;
    const ts = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
    return Number.isFinite(ts) ? ts : null;
}

/**
 * Returns true when a read notification predates the 90-day archived triage retention cutoff.
 * Because archiving always saves `Unread = false` (and `ReadAt`), any archived notification
 * whose triage-map entry is pruned after {@link ARCHIVED_TRIAGE_RETENTION_DAYS} days stays
 * hidden in both {@link BuildInboxExtraFilter} and {@link LoadInboxThreadByIdFromMJ}.
 */
function isAgedOutReadNotification(
    row: Pick<UserNotificationInboxRow, 'Unread' | 'ReadAt' | '__mj_CreatedAt'>,
    nowMs: number,
): boolean {
    if (row.Unread !== false) {
        return false;
    }
    const rowTimestampMs = parseTimestampMs(row.__mj_CreatedAt) ?? parseTimestampMs(row.ReadAt);
    return rowTimestampMs !== null && rowTimestampMs < nowMs - ARCHIVED_TRIAGE_RETENTION_MS;
}

/**
 * Removes expired snooze entries AND prunes archived entries older than
 * {@link ARCHIVED_TRIAGE_RETENTION_DAYS} days. Archived entries within the 90-day retention
 * window are never evicted by an arbitrary count cap so archived notifications never reappear
 * before the 90-day read-age cutoff in {@link BuildInboxExtraFilter} and
 * {@link LoadInboxThreadByIdFromMJ} takes over hiding them.
 */
export function PruneExpiredInboxTriageEntries(
    triageMap: Readonly<InboxTriageMap>,
    nowMs: number = Date.now(),
): InboxTriageMap {
    const pruned: InboxTriageMap = {};
    const retentionCutoffMs = nowMs - ARCHIVED_TRIAGE_RETENTION_MS;

    for (const [rawKey, entry] of Object.entries(triageMap)) {
        const key = NormalizeUUID(rawKey);
        if (!key) continue;
        if (entry.State === 'archived') {
            const archivedMs = entry.ArchivedAt ? Date.parse(entry.ArchivedAt) : NaN;
            if (Number.isFinite(archivedMs) && archivedMs < retentionCutoffMs) {
                continue;
            }
            pruned[key] = entry;
            continue;
        }
        const untilMs = entry.SnoozedUntil ? Date.parse(entry.SnoozedUntil) : NaN;
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
            pruned[key] = entry;
        }
    }

    return pruned;
}

function resolveRowTriageStatus(
    row: Pick<
        UserNotificationInboxRow,
        'ID' | 'ResourceConfiguration' | 'Unread' | 'ReadAt' | '__mj_CreatedAt'
    >,
    triageMap: Readonly<InboxTriageMap> | undefined,
    nowMs: number,
): 'active' | 'archived' | 'snoozed' {
    const entry = triageMap?.[NormalizeUUID(row.ID)];
    if (entry) {
        if (entry.State === 'archived') {
            return 'archived';
        }
        const untilMs = entry.SnoozedUntil ? Date.parse(entry.SnoozedUntil) : NaN;
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
            return 'snoozed';
        }
        return isAgedOutReadNotification(row, nowMs) ? 'archived' : 'active';
    }

    // Legacy read-only fallback for notifications triaged before triage state moved to MJ: User Settings.
    const config = parseConfigJson(row.ResourceConfiguration);
    const legacyState =
        typeof config['triageState'] === 'string' ? config['triageState'].toLowerCase() : '';
    if (legacyState === 'archived') {
        return 'archived';
    }
    if (legacyState === 'snoozed') {
        const untilRaw = typeof config['snoozedUntil'] === 'string' ? config['snoozedUntil'] : '';
        const untilMs = untilRaw ? Date.parse(untilRaw) : NaN;
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
            return 'snoozed';
        }
    }
    return isAgedOutReadNotification(row, nowMs) ? 'archived' : 'active';
}

function collectActiveHiddenIds(triageMap: Readonly<InboxTriageMap>, nowMs: number): string[] {
    const candidates: Array<{ Id: string; SortMs: number }> = [];
    for (const [rawKey, entry] of Object.entries(triageMap)) {
        const id = NormalizeUUID(rawKey);
        if (!id || !IsValidUUID(id)) continue;
        if (entry.State === 'archived') {
            const archivedMs = entry.ArchivedAt ? Date.parse(entry.ArchivedAt) : 0;
            candidates.push({ Id: id, SortMs: Number.isFinite(archivedMs) ? archivedMs : 0 });
            continue;
        }
        const untilMs = entry.SnoozedUntil ? Date.parse(entry.SnoozedUntil) : NaN;
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
            candidates.push({ Id: id, SortMs: untilMs });
        }
    }
    candidates.sort((a, b) => b.SortMs - a.SortMs);
    return candidates.slice(0, MAX_SQL_EXCLUDED_INBOX_IDS).map((c) => c.Id);
}

function parseChannel(config: Record<string, unknown>): InboxChannel {
    const raw = typeof config['channel'] === 'string' ? config['channel'].trim().toLowerCase() : '';
    if (raw === 'email' || raw === 'slack' || raw === 'teams' || raw === 'sms' || raw === 'in-app') {
        return raw;
    }
    return 'in-app';
}

function formatRelativeAge(rawDate: Date | string | null | undefined, nowMs: number): string {
    if (!rawDate) return 'now';
    const ts = rawDate instanceof Date ? rawDate.getTime() : Date.parse(String(rawDate));
    if (!Number.isFinite(ts)) return 'now';
    const deltaMin = Math.max(0, Math.floor((nowMs - ts) / 60_000));
    if (deltaMin < 1) return 'now';
    if (deltaMin < 60) return `${deltaMin}m`;
    const deltaHours = Math.floor(deltaMin / 60);
    if (deltaHours < 24) return `${deltaHours}h`;
    return `${Math.floor(deltaHours / 24)}d`;
}

function resolveLinkedEntities(row: UserNotificationInboxRow, config: Record<string, unknown>): InboxLinkedEntity[] {
    const recordId = row.ResourceRecordID?.trim() || '';
    if (!recordId) return [];

    const configEntity =
        (typeof config['Entity'] === 'string' && config['Entity'].trim()) ||
        (typeof config['EntityName'] === 'string' && config['EntityName'].trim()) ||
        (typeof config['entityName'] === 'string' && config['entityName'].trim()) ||
        '';
    const resourceType = row.ResourceType?.trim() || '';
    let entityName = configEntity;
    if (!entityName && resourceType) {
        const lower = resourceType.toLowerCase();
        if (lower === 'dashboards' || lower === 'dashboard') entityName = 'MJ: Dashboards';
        else if (lower === 'conversations' || lower === 'conversation') entityName = 'MJ: Conversations';
        else if (lower === 'lists' || lower === 'list') entityName = 'MJ: Lists';
        else if (lower === 'collections' || lower === 'collection') entityName = 'MJ: Collections';
        else if (lower === 'applications' || lower === 'application') entityName = 'MJ: Applications';
    }
    if (!entityName) return [];

    const shortEntity = entityName.replace(/^MJ:\s*/i, '');
    return [
        {
            EntityName: entityName,
            RecordID: recordId,
            Label: `${shortEntity} · ${recordId.slice(0, 8)}`,
        },
    ];
}

function buildUserSettingExtraFilter(userId: string): string {
    return `UserID='${EscapeSQLString(userId)}' AND Setting='${EscapeSQLString(MOBILE_INBOX_TRIAGE_SETTING_KEY)}'`;
}

interface LoadInboxTriageMapResult {
    readonly Success: boolean;
    readonly TriageMap: InboxTriageMap;
    readonly Error: string | null;
}

async function loadInboxTriageMap(
    md: IMetadataProvider,
    userId: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<LoadInboxTriageMapResult> {
    if (!userId || !md.EntityByName(MJ_USER_SETTINGS_ENTITY_NAME)) {
        return { Success: true, TriageMap: {}, Error: null };
    }
    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<UserSettingValueRow>(
        {
            EntityName: MJ_USER_SETTINGS_ENTITY_NAME,
            Fields: ['ID', 'Value'],
            ExtraFilter: buildUserSettingExtraFilter(userId),
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!result.Success) {
        return {
            Success: false,
            TriageMap: {},
            Error: result.ErrorMessage?.trim() || 'Could not load inbox triage settings.',
        };
    }
    if (!result.Results?.[0]) {
        return { Success: true, TriageMap: {}, Error: null };
    }
    return {
        Success: true,
        TriageMap: ParseInboxTriageMap(result.Results[0].Value),
        Error: null,
    };
}

async function persistInboxTriageEntry(
    md: IMetadataProvider,
    userId: string,
    threadKey: string,
    entry: InboxTriageEntry,
    nowMs: number,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    if (!md.EntityByName(MJ_USER_SETTINGS_ENTITY_NAME)) {
        throw new Error(
            `User settings entity "${MJ_USER_SETTINGS_ENTITY_NAME}" is not available on this workspace.`,
        );
    }

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const lookup = await rv.RunView<MJUserSettingEntity>(
        {
            EntityName: MJ_USER_SETTINGS_ENTITY_NAME,
            ExtraFilter: buildUserSettingExtraFilter(userId),
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!lookup.Success) {
        throw new Error(lookup.ErrorMessage?.trim() || 'Could not load inbox triage settings.');
    }

    const existing = lookup.Results?.[0];
    const currentMap = existing
        ? PruneExpiredInboxTriageEntries(ParseInboxTriageMap(existing.Value), nowMs)
        : {};
    const nextMap: InboxTriageMap = {
        ...currentMap,
        [NormalizeUUID(threadKey)]: entry,
    };

    const setting =
        existing ??
        (await md.GetEntityObject<MJUserSettingEntity>(MJ_USER_SETTINGS_ENTITY_NAME, contextUser));
    if (!existing) {
        setting.NewRecord();
        setting.UserID = userId;
        setting.Setting = MOBILE_INBOX_TRIAGE_SETTING_KEY;
    }
    setting.Value = JSON.stringify(nextMap);

    const saved = await setting.Save();
    if (!saved) {
        throw new Error(
            setting.LatestResult?.CompleteMessage || 'Failed to save inbox triage state.',
        );
    }
}

/**
 * Maps an authoritative server `Inbox.ListFeed` / `Inbox.GetNotification`
 * {@link InboxNotificationFeedItem} into MobileApp's {@link InboxThreadItem} view model
 * using `@memberjunction/notifications-core` L0 helpers (retiring the legacy
 * `MapUserNotificationToInboxThread` adapter).
 */
export function MapFeedNotificationToInboxThread(
    item: InboxNotificationFeedItem,
    nowMs: number = Date.now(),
): InboxThreadItem {
    const rec = item.Notification;
    const config = parseConfigJson(rec.ResourceConfiguration);
    const classified = ClassifyNotificationMessage(rec.Message);
    const senderName =
        (typeof config['senderName'] === 'string' && config['senderName'].trim()) ||
        rec.SourceAgentName?.trim() ||
        rec.SourceApplicationName?.trim() ||
        rec.NotificationTypeName?.trim() ||
        'Workspace Notification';
    const subject = item.Title?.trim() || rec.Title?.trim() || 'Notification';
    const preview = classified.Preview || item.Snippet?.trim() || 'Open for details';

    return {
        ThreadKey: item.ID,
        Subject: subject,
        Preview: preview,
        SenderName: senderName,
        Channel: parseChannel(config),
        ReceivedLabel: FormatRelativeNotificationTime(item.SortTimestamp || rec.CreatedAt, nowMs),
        IsUnread: item.IsUnread,
        IsShared: config['isShared'] === true,
        IsExternal: config['isExternal'] === true,
        LinkedEntities: resolveLinkedEntities(
            {
                ID: rec.ID,
                ResourceType: rec.ResourceTypeName,
                ResourceRecordID: rec.ResourceRecordID,
                ResourceConfiguration: rec.ResourceConfiguration,
            },
            config,
        ),
        Source: 'notifications',
    };
}

function mapLegacyNotificationRow(
    row: UserNotificationInboxRow,
    nowMs: number = Date.now(),
    triageMap?: Readonly<InboxTriageMap>,
): InboxThreadItem | null {
    if (resolveRowTriageStatus(row, triageMap, nowMs) !== 'active') {
        return null;
    }

    const config = parseConfigJson(row.ResourceConfiguration);
    const classified = ClassifyNotificationMessage(row.Message);
    const senderName =
        (typeof config['senderName'] === 'string' && config['senderName'].trim()) ||
        row.NotificationType?.trim() ||
        'Workspace Notification';
    const subject = row.Title?.trim() || 'Notification';
    const preview = classified.Preview || row.Message?.trim() || 'Open for details';

    return {
        ThreadKey: row.ID,
        Subject: subject,
        Preview: preview,
        SenderName: senderName,
        Channel: parseChannel(config),
        ReceivedLabel: formatRelativeAge(row.__mj_CreatedAt, nowMs),
        IsUnread: row.Unread === true,
        IsShared: config['isShared'] === true,
        IsExternal: config['isExternal'] === true,
        LinkedEntities: resolveLinkedEntities(row, config),
        Source: 'notifications',
    };
}

function supportsRemoteOperations(
    provider: IMetadataProvider | undefined,
): provider is IMetadataProvider & IRemoteOperationProvider {
    return Boolean(
        provider &&
            typeof (provider as Partial<IRemoteOperationProvider>).RouteOperation === 'function',
    );
}

/**
 * Builds the `RunView` `ExtraFilter` for Unified Inbox notifications, excluding:
 * - Read notifications created before the {@link ARCHIVED_TRIAGE_RETENTION_DAYS}-day cutoff
 *   (so pruned archived notifications stay hidden forever while unread items remain visible)
 * - Archived/snoozed UUIDs from `'MJ: User Settings'`
 * - Any legacy archived rows in SQL so archived notifications never crowd out older untriaged items.
 */
export function BuildInboxExtraFilter(
    userId: string,
    excludedIds: readonly string[] = [],
    nowMs: number = Date.now(),
): string {
    const clauses: string[] = [];
    if (userId) {
        clauses.push(`UserID='${EscapeSQLString(userId)}'`);
    }
    const cutoffIso = EscapeSQLString(new Date(nowMs - ARCHIVED_TRIAGE_RETENTION_MS).toISOString());
    clauses.push(`(Unread = 1 OR __mj_CreatedAt >= '${cutoffIso}')`);
    clauses.push(
        `(ResourceConfiguration IS NULL OR ResourceConfiguration NOT LIKE '%"triageState":"archived"%')`,
    );
    const validExcluded = excludedIds
        .map((id) => NormalizeUUID(id))
        .filter((id) => id.length > 0 && IsValidUUID(id))
        .slice(0, MAX_SQL_EXCLUDED_INBOX_IDS);
    if (validExcluded.length > 0) {
        const quoted = validExcluded.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        clauses.push(`ID NOT IN (${quoted})`);
    }
    return clauses.join(' AND ');
}

/**
 * Loads live Unified Inbox threads for the current user from `'MJ: User Notifications'`,
 * applying per-user triage state stored in `'MJ: User Settings'` (`mobile.inbox.triageState`).
 * Excludes archived rows in SQL and paginates across pages if a batch is filled with
 * snoozed/archived rows so older untriaged notifications remain reachable.
 */
export async function LoadInboxThreadsFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<LoadInboxThreadsResult> {
    const md = provider ?? Metadata.Provider;
    const entityInfo = md?.EntityByName(MJ_INBOX_ENTITY_NAME);
    if (!md || !entityInfo) {
        return { Available: false, Threads: [], Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Available: true, Threads: [], Error: null };
    }

    const triageLoad = await loadInboxTriageMap(md, userId, provider, user);
    if (!triageLoad.Success) {
        return {
            Available: false,
            Threads: [],
            Error: triageLoad.Error || 'Could not load inbox triage settings.',
        };
    }
    const triageMap = triageLoad.TriageMap;

    // Prefer unified server feed (`Inbox.ListFeed`) when the connected provider supports RO-3,
    // while still honoring per-user mobile archive/snooze triage entries.
    if (supportsRemoteOperations(md)) {
        try {
            const feedRes = await new InboxListFeedOperation().Execute(
                {
                    View: 'notifications',
                    Scope: 'notifications',
                    GroupByNeedsAction: false,
                    Limit: TARGET_VISIBLE_INBOX_ROWS,
                },
                { provider: md },
            );
            if (feedRes.Success && feedRes.Output?.ItemsJSON) {
                const parsed = JSON.parse(feedRes.Output.ItemsJSON) as InboxFeedItem[];
                if (Array.isArray(parsed)) {
                    const mapped = parsed
                        .filter((item): item is InboxNotificationFeedItem => {
                            if (item?.Kind !== 'notification') return false;
                            const status = resolveRowTriageStatus(
                                {
                                    ID: item.Notification.ID,
                                    ResourceConfiguration: item.Notification.ResourceConfiguration,
                                    Unread: item.Notification.Unread,
                                    ReadAt: item.Notification.ReadAt,
                                    __mj_CreatedAt: item.Notification.CreatedAt,
                                },
                                triageMap,
                                nowMs,
                            );
                            return status === 'active';
                        })
                        .map((item) => MapFeedNotificationToInboxThread(item, nowMs));
                    return { Available: true, Threads: mapped, Error: null };
                }
            }
        } catch (err) {
            LogError(
                `MobileApp LoadInboxThreadsFromMJ: Inbox.ListFeed failed, falling back to RunView: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    const excludedIds = collectActiveHiddenIds(triageMap, nowMs);
    const extraFilter = BuildInboxExtraFilter(userId, excludedIds, nowMs);
    const rv = new RunView(provider as IRunViewProvider | undefined);

    const visibleThreads: InboxThreadItem[] = [];
    const seenKeys = new UUIDSet();
    let startRow = 0;

    for (
        let page = 0;
        page < MAX_INBOX_SCAN_PAGES && visibleThreads.length < TARGET_VISIBLE_INBOX_ROWS;
        page += 1
    ) {
        const result = await rv.RunView<UserNotificationInboxRow>(
            {
                EntityName: MJ_INBOX_ENTITY_NAME,
                Fields: [
                    'ID',
                    'UserID',
                    'Title',
                    'Message',
                    'Unread',
                    'ReadAt',
                    'ResourceType',
                    'ResourceRecordID',
                    'ResourceConfiguration',
                    'NotificationType',
                    '__mj_CreatedAt',
                ],
                ExtraFilter: extraFilter,
                OrderBy: '__mj_CreatedAt DESC',
                StartRow: startRow,
                MaxRows: INBOX_FETCH_PAGE_SIZE,
                ResultType: 'simple',
            },
            contextUser,
        );

        if (!result.Success) {
            const errMsg = result.ErrorMessage?.trim() || 'Could not load inbox items.';
            if (page === 0) {
                return { Available: false, Threads: [], Error: errMsg };
            }
            return { Available: true, Threads: visibleThreads, Error: errMsg };
        }

        const batch = result.Results ?? [];
        for (const row of batch) {
            const mapped = mapLegacyNotificationRow(row, nowMs, triageMap);
            if (!mapped || seenKeys.Has(mapped.ThreadKey)) continue;
            seenKeys.Add(mapped.ThreadKey);
            visibleThreads.push(mapped);
            if (visibleThreads.length >= TARGET_VISIBLE_INBOX_ROWS) {
                break;
            }
        }

        if (batch.length < INBOX_FETCH_PAGE_SIZE) {
            break;
        }
        startRow += batch.length;
    }

    return {
        Available: true,
        Threads: visibleThreads,
        Error: null,
    };
}

/**
 * Looks up a single `'MJ: User Notifications'` row by ID scoped to the current user so
 * warm deep links (`inbox/:threadKey`) can load threads beyond the 50-row window or explain
 * why an archived/snoozed/deleted item is no longer in the inbox.
 */
export async function LoadInboxThreadByIdFromMJ(
    threadKey: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<LoadInboxThreadByIdResult> {
    const cleanId = threadKey.trim();
    if (!cleanId) {
        return { Status: 'not_found' };
    }

    const md = provider ?? Metadata.Provider;
    const entityInfo = md?.EntityByName(MJ_INBOX_ENTITY_NAME);
    if (!md || !entityInfo) {
        return { Status: 'unavailable', Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Status: 'unavailable', Error: null };
    }

    const triageLoad = await loadInboxTriageMap(md, userId, provider, user);
    if (!triageLoad.Success) {
        return {
            Status: 'unavailable',
            Error: triageLoad.Error || 'Could not load inbox triage settings.',
        };
    }
    const triageMap = triageLoad.TriageMap;

    // Prefer owner-only server deep-link (`Inbox.GetNotification`) when available,
    // preserving mobile archive/snooze triage state.
    if (supportsRemoteOperations(md)) {
        try {
            const opRes = await new InboxGetNotificationOperation().Execute(
                { NotificationID: cleanId },
                { provider: md },
            );
            if (opRes.Success && opRes.Output) {
                if (!opRes.Output.Found || !opRes.Output.ItemJSON) {
                    return { Status: 'not_found' };
                }
                const parsed = JSON.parse(opRes.Output.ItemJSON) as InboxNotificationFeedItem;
                const triageStatus = resolveRowTriageStatus(
                    {
                        ID: parsed.Notification.ID,
                        ResourceConfiguration: parsed.Notification.ResourceConfiguration,
                        Unread: parsed.Notification.Unread,
                        ReadAt: parsed.Notification.ReadAt,
                        __mj_CreatedAt: parsed.Notification.CreatedAt,
                    },
                    triageMap,
                    nowMs,
                );
                if (triageStatus === 'archived') return { Status: 'archived' };
                if (triageStatus === 'snoozed') return { Status: 'snoozed' };
                return { Status: 'found', Thread: MapFeedNotificationToInboxThread(parsed, nowMs) };
            }
        } catch (err) {
            LogError(
                `MobileApp LoadInboxThreadByIdFromMJ: Inbox.GetNotification failed, falling back to RunView: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<UserNotificationInboxRow>(
        {
            EntityName: MJ_INBOX_ENTITY_NAME,
            Fields: [
                'ID',
                'UserID',
                'Title',
                'Message',
                'Unread',
                'ReadAt',
                'ResourceType',
                'ResourceRecordID',
                'ResourceConfiguration',
                'NotificationType',
                '__mj_CreatedAt',
            ],
            ExtraFilter: `ID='${EscapeSQLString(cleanId)}' AND UserID='${EscapeSQLString(userId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!result.Success) {
        return {
            Status: 'unavailable',
            Error: result.ErrorMessage?.trim() || 'Could not load inbox item.',
        };
    }

    const row = result.Results?.[0];
    if (!row) {
        return { Status: 'not_found' };
    }

    const status = resolveRowTriageStatus(row, triageMap, nowMs);
    if (status === 'archived') {
        return { Status: 'archived' };
    }
    if (status === 'snoozed') {
        return { Status: 'snoozed' };
    }

    const mapped = mapLegacyNotificationRow(row, nowMs, triageMap);
    return mapped ? { Status: 'found', Thread: mapped } : { Status: 'not_found' };
}

/**
 * Persists a finalized 1-tap Archive or Snooze triage action for `'MJ: User Notifications'`
 * without modifying `ResourceConfiguration`:
 * - Loads the notification to verify access; on `'archive'`, marks `Unread = false` and sets
 *   `ReadAt` via `BaseEntity.Save()` while leaving `ResourceConfiguration` untouched.
 * - On `'snooze'`, leaves the `'MJ: User Notifications'` row completely unmodified so unread
 *   state and producer-owned `ResourceConfiguration` remain intact.
 * - Persists the per-user triage state into `'MJ: User Settings'` under
 *   {@link MOBILE_INBOX_TRIAGE_SETTING_KEY} inside a per-user serialized write queue.
 */
export async function CommitInboxTriageActionToMJ(
    threadKey: string,
    kind: 'archive' | 'snooze',
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<void> {
    const cleanId = threadKey.trim();
    if (!cleanId) {
        throw new Error('Inbox thread key is required.');
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_ENTITY_NAME)) {
        throw new Error(`Inbox entity "${MJ_INBOX_ENTITY_NAME}" is not available on this workspace.`);
    }
    if (!md.EntityByName(MJ_USER_SETTINGS_ENTITY_NAME)) {
        throw new Error(
            `User settings entity "${MJ_USER_SETTINGS_ENTITY_NAME}" is not available on this workspace.`,
        );
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        throw new Error('A signed-in user is required to save inbox triage actions.');
    }

    // notification-writer-ok: mobile client read-state update on caller's own notification
    const entity = await md.GetEntityObject<MJUserNotificationEntity>(MJ_INBOX_ENTITY_NAME, user);
    const loaded = await entity.Load(cleanId);
    if (!loaded) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || `Inbox item "${cleanId}" could not be loaded.`,
        );
    }

    if (kind === 'archive' && (entity.Unread !== false || !entity.ReadAt)) {
        entity.Unread = false;
        entity.ReadAt = new Date(nowMs);
        const savedNotification = await entity.Save();
        if (!savedNotification) {
            throw new Error(
                entity.LatestResult?.CompleteMessage || 'Failed to save inbox triage action.',
            );
        }
    }

    const createdAtMs = parseTimestampMs(entity.__mj_CreatedAt);
    const effectiveArchivedMs =
        createdAtMs !== null && createdAtMs > nowMs ? createdAtMs : nowMs;
    const entry: InboxTriageEntry =
        kind === 'archive'
            ? { State: 'archived', ArchivedAt: new Date(effectiveArchivedMs).toISOString() }
            : {
                  State: 'snoozed',
                  SnoozedUntil: new Date(
                      nowMs + DEFAULT_INBOX_SNOOZE_HOURS * MS_PER_HOUR,
                  ).toISOString(),
              };

    await enqueueInboxTriageWrite(userId, () =>
        persistInboxTriageEntry(md, userId, cleanId, entry, nowMs, provider, user),
    );
}

/**
 * Returns the signed-in user's authoritative unread notification count via a lightweight
 * `count_only` `RunView` on `'MJ: User Notifications'` (`UserID=... AND Unread=1`),
 * matching the server's `NotificationEngine.loadUnreadNotificationCount` filter exactly so
 * client and server app icon badges never disagree. Returns `null` when unavailable/offline.
 */
export async function CountUnreadNotificationsFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<number | null> {
    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_ENTITY_NAME)) {
        return null;
    }
    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return null;
    }
    try {
        const rv = new RunView(provider as IRunViewProvider | undefined);
        const result = await rv.RunView(
            {
                EntityName: MJ_INBOX_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Unread=1`,
                ResultType: 'count_only',
            },
            user,
        );
        if (result.Success && typeof result.TotalRowCount === 'number' && Number.isFinite(result.TotalRowCount)) {
            return Math.max(0, Math.floor(result.TotalRowCount));
        }
    } catch (err) {
        LogError(
            `MobileApp CountUnreadNotificationsFromMJ failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return null;
}

/**
 * Marks a single `'MJ: User Notifications'` row read or unread via `BaseEntity.Save()`.
 */
export async function MarkNotificationReadInMJ(
    notificationId: string,
    isRead: boolean,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<void> {
    const cleanId = notificationId.trim();
    if (!cleanId) {
        throw new Error('Notification ID is required.');
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_ENTITY_NAME)) {
        throw new Error(`Inbox entity "${MJ_INBOX_ENTITY_NAME}" is not available on this workspace.`);
    }

    const user = contextUser ?? md.CurrentUser;
    // notification-writer-ok: mobile client read-state update on caller's own notification
    const entity = await md.GetEntityObject<MJUserNotificationEntity>(MJ_INBOX_ENTITY_NAME, user);
    const loaded = await entity.Load(cleanId);
    if (!loaded) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || `Inbox item "${cleanId}" could not be loaded.`,
        );
    }

    entity.Unread = !isRead;
    entity.ReadAt = isRead ? new Date(nowMs) : null;
    const saved = await entity.Save();
    if (!saved) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || 'Failed to update notification read status.',
        );
    }
}
