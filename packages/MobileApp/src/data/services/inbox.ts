/**
 * @fileoverview Real MemberJunction data service for Mobile Unified Inbox backed by
 * `'MJ: User Notifications'` (`MJUserNotificationEntity`).
 *
 * Loads live notifications scoped to the signed-in user via `RunView` (`ResultType: 'simple'`),
 * excludes archived and actively-snoozed rows, and commits 1-tap Archive / Snooze triage actions
 * via `BaseEntity.Save()` (checking boolean return value and `LatestResult?.CompleteMessage`).
 */

import {
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    DEFAULT_INBOX_SNOOZE_HOURS,
    type InboxChannel,
    type InboxLinkedEntity,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';

/** Canonical MJ entity backing mobile Unified Inbox items. */
export const MJ_INBOX_ENTITY_NAME = 'MJ: User Notifications';

const TARGET_VISIBLE_INBOX_ROWS = 50; // Bounds visible untriaged mobile inbox threads returned per load
const INBOX_FETCH_PAGE_SIZE = 50; // RunView batch size per page when scanning past snoozed/archived rows
const MAX_INBOX_SCAN_PAGES = 20; // Bounds pagination scan against unbounded notification histories
const MS_PER_HOUR = 60 * 60 * 1000; // Standard 1-hour millisecond conversion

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

/**
 * Maps a real `'MJ: User Notifications'` row into an {@link InboxThreadItem}, or returns
 * `null` if the row has been archived or is still inside an active snooze window.
 */
export function MapUserNotificationToInboxThread(
    row: UserNotificationInboxRow,
    nowMs: number = Date.now(),
): InboxThreadItem | null {
    const config = parseConfigJson(row.ResourceConfiguration);
    const triageState = typeof config['triageState'] === 'string' ? config['triageState'].toLowerCase() : '';
    if (triageState === 'archived') {
        return null;
    }
    if (triageState === 'snoozed') {
        const untilRaw = typeof config['snoozedUntil'] === 'string' ? config['snoozedUntil'] : '';
        const untilMs = untilRaw ? Date.parse(untilRaw) : NaN;
        if (Number.isFinite(untilMs) && untilMs > nowMs) {
            return null;
        }
    }

    const senderName =
        (typeof config['senderName'] === 'string' && config['senderName'].trim()) ||
        row.NotificationType?.trim() ||
        'Workspace Notification';
    const subject = row.Title?.trim() || 'Notification';
    const preview = row.Message?.trim() || 'Open for details';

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
    };
}

/**
 * Builds the `RunView` `ExtraFilter` for Unified Inbox notifications, excluding already-archived
 * rows in SQL so archived notifications never crowd out older untriaged items.
 */
export function BuildInboxExtraFilter(userId: string): string {
    const clauses: string[] = [];
    if (userId) {
        clauses.push(`UserID='${EscapeSQLString(userId)}'`);
    }
    clauses.push(
        `(ResourceConfiguration IS NULL OR ResourceConfiguration NOT LIKE '%"triageState":"archived"%')`,
    );
    return clauses.join(' AND ');
}

/**
 * Loads live Unified Inbox threads for the current user from `'MJ: User Notifications'`.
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
    const extraFilter = BuildInboxExtraFilter(userId);
    const rv = new RunView(provider as IRunViewProvider | undefined);

    const visibleThreads: InboxThreadItem[] = [];
    const seenKeys = new Set<string>();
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
            const mapped = MapUserNotificationToInboxThread(row, nowMs);
            if (!mapped || seenKeys.has(mapped.ThreadKey)) continue;
            seenKeys.add(mapped.ThreadKey);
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

    const mapped = MapUserNotificationToInboxThread(row, nowMs);
    if (mapped) {
        return { Status: 'found', Thread: mapped };
    }

    const config = parseConfigJson(row.ResourceConfiguration);
    const triageState =
        typeof config['triageState'] === 'string' ? config['triageState'].toLowerCase() : '';
    if (triageState === 'archived') {
        return { Status: 'archived' };
    }
    if (triageState === 'snoozed') {
        return { Status: 'snoozed' };
    }
    return { Status: 'not_found' };
}

/**
 * Persists a finalized 1-tap Archive or Snooze triage action onto `'MJ: User Notifications'`
 * via `BaseEntity.Save()`. Throws with `LatestResult?.CompleteMessage` when Load or Save fails.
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

    const entity = await md.GetEntityObject<MJUserNotificationEntity>(MJ_INBOX_ENTITY_NAME, contextUser);
    const loaded = await entity.Load(cleanId);
    if (!loaded) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || `Inbox item "${cleanId}" could not be loaded.`,
        );
    }

    const existingConfig = parseConfigJson(entity.ResourceConfiguration);
    const nextConfig: Record<string, unknown> = {
        ...existingConfig,
        triageState: kind === 'archive' ? 'archived' : 'snoozed',
        ...(kind === 'archive'
            ? { archivedAt: new Date(nowMs).toISOString() }
            : {
                  snoozedUntil: new Date(
                      nowMs + DEFAULT_INBOX_SNOOZE_HOURS * MS_PER_HOUR,
                  ).toISOString(),
              }),
    };

    entity.ResourceConfiguration = JSON.stringify(nextConfig);
    if (kind === 'archive') {
        entity.Unread = false;
        entity.ReadAt = new Date(nowMs);
    }

    const saved = await entity.Save();
    if (!saved) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || 'Failed to save inbox triage action.',
        );
    }
}
