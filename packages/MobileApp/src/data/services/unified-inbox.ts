/**
 * @fileoverview Real MemberJunction Unified Inbox data service backed by
 * `'MJ: Inbox Threads'` and `'MJ: Inbox Messages'` (plus optional `'MJ: Inbox Accounts'`
 * enrichment and Remote Operations `Inbox.QueueReply` / `Inbox.ReplyToThread` /
 * `Inbox.SendMessage` / `Inbox.MarkRead` / `Inbox.ArchiveOrSnooze`).
 *
 * Performs a graceful metadata capability check via `EntityByName('MJ: Inbox Threads')`
 * so workspaces without Unified Inbox installed fall back seamlessly to
 * `'MJ: User Notifications'` without throwing or issuing failed queries.
 */

import {
    BaseEntity,
    CompositeKey,
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type IRunViewProvider,
    type RemoteOpResult,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    ExtractInboxExternalOpenMetaFromMetadataObject,
    MergeInboxExternalOpenMeta,
    ParseInboxChannelTypeConfiguration,
    ValidateSafeInboxClientOpenUrl,
    type InboxChannelTypeConfiguration,
    type InboxThreadExternalOpenMeta,
} from '@memberjunction/inbox-core';
import {
    SanitizeInboxMessageBody,
    SanitizeInboxSnippet,
    StripHtmlToCleanPlainText,
} from '@/inbox/inbox-text-sanitizer';
import {
    DEFAULT_INBOX_SNOOZE_HOURS,
    DeduplicateInboxParticipants,
    NormalizeInboxChannel,
    NormalizeInboxPriority,
    ResolveSafeMobileThreadIconUrl,
    type InboxChannel,
    type InboxMessageItem,
    type InboxThreadCapabilities,
    type InboxThreadItem,
    type InboxThreadParticipant,
} from '@/inbox/inbox-triage-state';
import {
    MJ_INBOX_ENTITY_NAME,
    type LoadInboxThreadByIdResult,
    type LoadInboxThreadsResult,
} from '@/data/services/inbox';

/** Canonical MJ entity for Unified Inbox threads. */
export const MJ_INBOX_THREADS_ENTITY_NAME = 'MJ: Inbox Threads';

/** Canonical MJ entity for Unified Inbox messages within a thread. */
export const MJ_INBOX_MESSAGES_ENTITY_NAME = 'MJ: Inbox Messages';

/** Canonical MJ entity for connected Unified Inbox accounts (optional channel/scope enrichment). */
export const MJ_INBOX_ACCOUNTS_ENTITY_NAME = 'MJ: Inbox Accounts';

/** Canonical MJ entity for Inbox channel type capability metadata. */
export const MJ_INBOX_CHANNEL_TYPES_ENTITY_NAME = 'MJ: Inbox Channel Types';

/** Remote operation keys used by Unified Inbox mutations and replies. */
export const INBOX_REMOTE_OPS = {
    ListChannels: 'Inbox.ListChannels',
    QueueReply: 'Inbox.QueueReply',
    ReplyToThread: 'Inbox.ReplyToThread',
    SendMessage: 'Inbox.SendMessage',
    MarkRead: 'Inbox.MarkRead',
    ArchiveOrSnooze: 'Inbox.ArchiveOrSnooze',
    DeleteThread: 'Inbox.DeleteThread',
    RestoreThread: 'Inbox.RestoreThread',
    PermanentDeleteThread: 'Inbox.PermanentDeleteThread',
    EmptyTrash: 'Inbox.EmptyTrash',
} as const;

const TARGET_VISIBLE_UNIFIED_THREADS = 50; // Bounds mobile Unified Inbox thread list fetch size
const MAX_THREAD_MESSAGES = 200; // Bounds single-thread message timeline fetch size on mobile
const MAX_ENRICHMENT_MESSAGES = 250; // Bounds batch sender/channel lookup across loaded thread headers
const MS_PER_HOUR = 60 * 60 * 1000; // Standard 1-hour millisecond conversion

/** Result of inspecting connected-tenant metadata for Inbox capabilities. */
export interface InboxCapabilities {
    readonly HasUnifiedInbox: boolean;
    readonly HasNotifications: boolean;
}

/** Narrow `RunView` simple-row projection of `MJ: Inbox Threads`. */
export interface UnifiedInboxThreadRow {
    readonly ID: string;
    readonly AccountID?: string | null;
    readonly OwnerUserID?: string | null;
    readonly ProviderThreadID?: string | null;
    readonly Subject?: string | null;
    readonly Snippet?: string | null;
    readonly LastMessageAt?: Date | string | null;
    readonly UnreadCount?: number | null;
    readonly MessageCount?: number | null;
    readonly IsRead?: boolean | null;
    readonly IsArchived?: boolean | null;
    readonly IsStarred?: boolean | null;
    readonly NeedsReply?: boolean | null;
    readonly SnoozedUntil?: Date | string | null;
    readonly IsExternalAudience?: boolean | null;
    readonly TriagePriority?: string | null;
    readonly TriageSummary?: string | null;
    readonly TriageCategory?: string | null;
    readonly Status?: string | null;
    readonly DeletionState?: string | null;
    /** Optional projected sender/channel columns if exposed on a custom/extended view. */
    readonly SenderName?: string | null;
    readonly SenderAddress?: string | null;
    readonly SourceChannelKind?: string | null;
    readonly ChannelDisplayName?: string | null;
}

/** Narrow `RunView` simple-row projection of `MJ: Inbox Messages`. */
export interface UnifiedInboxMessageRow {
    readonly ID: string;
    readonly ThreadID: string;
    readonly ProviderMessageID?: string | null;
    readonly AccountID?: string | null;
    readonly OwnerUserID?: string | null;
    readonly Direction?: string | null;
    readonly MessageKind?: string | null;
    readonly SourceChannelKind?: string | null;
    readonly SenderName?: string | null;
    readonly SenderAddress?: string | null;
    readonly RecipientsJSON?: string | null;
    readonly Subject?: string | null;
    readonly BodyPlainText?: string | null;
    readonly BodyHTML?: string | null;
    readonly SentAt?: Date | string | null;
    readonly ReceivedAt?: Date | string | null;
    readonly IsRead?: boolean | null;
    readonly IsDraft?: boolean | null;
    readonly OutboxState?: string | null;
    readonly MetadataJSON?: string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

/** Narrow `RunView` simple-row projection of `MJ: Inbox Accounts`. */
export interface UnifiedInboxAccountRow {
    readonly ID: string;
    readonly ChannelTypeID?: string | null;
    readonly AccountScope?: string | null;
    readonly DisplayLabel?: string | null;
    readonly AddressOrHandle?: string | null;
    readonly ChannelType?: string | null;
}

/** Narrow projection of `MJ: Inbox Channel Types` capability metadata. */
export interface UnifiedInboxChannelTypeRow {
    readonly ID: string;
    readonly Name?: string | null;
    readonly DisplayName?: string | null;
    readonly DriverClass?: string | null;
    readonly CapabilitiesJSON?: string | null;
    readonly Configuration?: string | null;
}

/** Optional sender, channel, capability, icon, and participant enrichment resolved from messages/accounts/summaries. */
export interface UnifiedInboxThreadEnrichment {
    readonly RawSourceChannelKind?: string | null;
    readonly SenderName?: string | null;
    readonly Channel?: InboxChannel | null;
    readonly IsShared?: boolean;
    readonly Capabilities?: InboxThreadCapabilities;
    readonly ChannelIconUrl?: string | null;
    readonly ThreadAvatarUrl?: string | null;
    readonly Participants?: readonly InboxThreadParticipant[];
    readonly ContainerName?: string | null;
    readonly SubContainerName?: string | null;
    readonly ProviderThreadID?: string | null;
    readonly ChannelDriverClass?: string | null;
    readonly ChannelDisplayName?: string | null;
    readonly ChannelTypeConfiguration?: InboxChannelTypeConfiguration | null;
    readonly WebUrl?: string | null;
    readonly ExternalOpenMeta?: InboxThreadExternalOpenMeta | null;
    readonly AccountAddress?: string | null;
}

/** Result returned by {@link LoadInboxThreadMessagesFromMJ}. */
export interface LoadInboxMessagesResult {
    readonly Available: boolean;
    readonly Messages: readonly InboxMessageItem[];
    readonly Error: string | null;
}

/** Parameters for {@link SendInboxThreadReplyToMJ}. */
export interface SendInboxReplyParams {
    readonly ThreadID: string;
    readonly AccountID?: string | null;
    readonly Subject?: string | null;
    readonly BodyPlainText: string;
    readonly RecipientsJSON?: string;
    readonly ExternalAcknowledged?: boolean;
}

/** Result returned by {@link SendInboxThreadReplyToMJ}. */
export interface SendInboxReplyResult {
    readonly Success: boolean;
    readonly MessageID: string | null;
    readonly OutboxState: string | null;
    readonly OperationUsed: string | null;
    readonly Error: string | null;
}

interface InboxSendOpOutput {
    readonly Success?: boolean;
    readonly ThreadID?: string;
    readonly MessageID?: string;
    readonly OutboxState?: string;
    readonly ErrorMessage?: string;
}

interface InboxSimpleOpOutput {
    readonly Success?: boolean;
    readonly ErrorMessage?: string;
}

interface UnifiedInboxThreadMutationPatch {
    readonly Status?: 'Open' | 'Archived' | 'Snoozed';
    readonly IsArchived?: boolean;
    readonly IsRead?: boolean;
    readonly UnreadCount?: number;
    readonly SnoozedUntil?: Date | null;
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

function toIsoTimestamp(rawDate: Date | string | null | undefined): string | null {
    if (!rawDate) return null;
    const ts = rawDate instanceof Date ? rawDate.getTime() : Date.parse(String(rawDate));
    return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

function resolveRemoteOperationProvider(
    md: IMetadataProvider | undefined,
): IRemoteOperationProvider | null {
    if (!md || typeof md !== 'object') return null;
    const candidate = md as Partial<IRemoteOperationProvider>;
    return typeof candidate.RouteOperation === 'function'
        ? (candidate as IRemoteOperationProvider)
        : null;
}

function isUnknownOperationResult<T>(res: RemoteOpResult<T>): boolean {
    if (res.Success) return false;
    const code = (res.ResultCode ?? '').trim().toUpperCase();
    return (
        code === 'UNKNOWN_OPERATION' ||
        code === 'NOT_FOUND' ||
        code === 'OPERATION_NOT_FOUND' ||
        code === 'NOT_REGISTERED' ||
        code === 'NOT_SUPPORTED'
    );
}

/**
 * Strips HTML markup cleanly into readable plain text for messages that only carry `BodyHTML`.
 */
export function StripHtmlToPlainText(html: string | null | undefined): string {
    return StripHtmlToCleanPlainText(html);
}

/**
 * Inspects metadata on the active provider to detect whether Unified Inbox
 * (`MJ: Inbox Threads`) and/or system notifications (`MJ: User Notifications`) are installed.
 */
export function DetectInboxCapabilities(provider?: IMetadataProvider): InboxCapabilities {
    const md = provider ?? Metadata.Provider;
    return {
        HasUnifiedInbox: Boolean(md?.EntityByName(MJ_INBOX_THREADS_ENTITY_NAME)),
        HasNotifications: Boolean(md?.EntityByName(MJ_INBOX_ENTITY_NAME)),
    };
}

/**
 * Builds the principal-scoped SQL `ExtraFilter` for active open `MJ: Inbox Threads` rows.
 */
export function BuildUnifiedInboxThreadsExtraFilter(userId: string): string {
    return [
        `OwnerUserID='${EscapeSQLString(userId)}'`,
        "Status='Open'",
        "DeletionState='Active'",
    ].join(' AND ');
}

/**
 * Builds the principal-scoped SQL `ExtraFilter` for `MJ: Inbox Messages` within a thread.
 */
export function BuildUnifiedInboxMessagesExtraFilter(threadId: string, userId: string): string {
    return [
        `ThreadID='${EscapeSQLString(threadId)}'`,
        `OwnerUserID='${EscapeSQLString(userId)}'`,
    ].join(' AND ');
}

/** Short TTL cache for channel capabilities from `Inbox.ListChannels` per user to avoid redundant RPCs on list refresh. */
const MOBILE_CHANNEL_CAPS_CACHE_TTL_MS = 60_000; // 60s avoids per-refresh RPC chatter while picking up newly connected channels promptly
const mobileChannelCapsCache = new Map<
    string,
    {
        readonly ExpiresAtMs: number;
        readonly CapsByTypeId: UUIDMap<InboxThreadCapabilities>;
        readonly DriverByTypeId: UUIDMap<string>;
        readonly ConfigByTypeId: UUIDMap<InboxChannelTypeConfiguration>;
        readonly DisplayNameByTypeId: UUIDMap<string>;
    }
>();

/**
 * Parses `CapabilitiesJSON` from `MJ: Inbox Channel Types` / `Inbox.ListChannels` into
 * strongly-typed mobile {@link InboxThreadCapabilities} with zero hardcoded provider names.
 */
export function ParseMobileChannelCapabilities(
    capabilitiesJson: string | null | undefined,
): InboxThreadCapabilities | undefined {
    if (!capabilitiesJson || !capabilitiesJson.trim()) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(capabilitiesJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return undefined;
        }
        const obj = parsed as Record<string, unknown>;
        const shape = typeof obj['Shape'] === 'string' ? obj['Shape'] : undefined;
        const supportsArchive =
            typeof obj['SupportsArchive'] === 'boolean'
                ? obj['SupportsArchive']
                : shape === 'Conversation'
                  ? false
                  : true;
        const supportsDelete = typeof obj['SupportsDelete'] === 'boolean' ? obj['SupportsDelete'] : false;
        const supportsTrash = typeof obj['SupportsTrash'] === 'boolean' ? obj['SupportsTrash'] : false;
        const supportsRestoreFromTrash =
            typeof obj['SupportsRestoreFromTrash'] === 'boolean'
                ? obj['SupportsRestoreFromTrash']
                : supportsTrash;
        const supportsEmptyTrash =
            typeof obj['SupportsEmptyTrash'] === 'boolean' ? obj['SupportsEmptyTrash'] : false;
        return {
            SupportsArchive: supportsArchive,
            SupportsDelete: supportsDelete,
            SupportsTrash: supportsTrash,
            SupportsRestoreFromTrash: supportsRestoreFromTrash,
            SupportsEmptyTrash: supportsEmptyTrash,
        };
    } catch {
        return undefined;
    }
}

/**
 * Maps a real `MJ: Inbox Threads` row (plus optional latest-message/account enrichment)
 * into a mobile {@link InboxThreadItem}.
 */
export function MapUnifiedInboxThreadRow(
    row: UnifiedInboxThreadRow,
    enrichment?: UnifiedInboxThreadEnrichment,
    nowMs: number = Date.now(),
): InboxThreadItem {
    const senderName =
        enrichment?.SenderName?.trim() ||
        row.SenderName?.trim() ||
        row.SenderAddress?.trim() ||
        'Inbox';
    const channel =
        enrichment?.Channel ??
        NormalizeInboxChannel(row.ChannelDisplayName ?? row.SourceChannelKind ?? 'email');
    const unreadCount = typeof row.UnreadCount === 'number' ? Math.max(0, row.UnreadCount) : 0;
    const isUnread = row.IsRead === false || unreadCount > 0;

    return {
        ThreadKey: row.ID,
        Subject: row.Subject?.trim() || '(No subject)',
        Preview:
            SanitizeInboxSnippet(row.Snippet) ||
            SanitizeInboxSnippet(row.TriageSummary) ||
            'Tap to view thread',
        SenderName: senderName,
        Channel: channel,
        RawSourceChannelKind: enrichment?.RawSourceChannelKind?.trim() || row.SourceChannelKind?.trim() || null,
        ReceivedLabel: formatRelativeAge(row.LastMessageAt, nowMs),
        IsUnread: isUnread,
        IsShared: enrichment?.IsShared === true,
        IsExternal: row.IsExternalAudience === true,
        LinkedEntities: [],
        Source: 'inbox',
        Priority: NormalizeInboxPriority(row.TriagePriority),
        AccountID: row.AccountID ?? null,
        MessageCount: typeof row.MessageCount === 'number' ? row.MessageCount : undefined,
        UnreadCount: unreadCount,
        NeedsReply: row.NeedsReply === true,
        IsStarred: row.IsStarred === true,
        TriageSummary: row.TriageSummary?.trim() || null,
        TriageCategory: row.TriageCategory?.trim() || null,
        ...(enrichment?.Capabilities ? { Capabilities: enrichment.Capabilities } : {}),
        ...(enrichment?.ChannelIconUrl
            ? {
                  ChannelIconUrl: enrichment.ChannelIconUrl,
                  ThreadAvatarUrl: enrichment.ThreadAvatarUrl ?? enrichment.ChannelIconUrl,
              }
            : {}),
        ...(enrichment?.Participants && enrichment.Participants.length > 0
            ? { Participants: enrichment.Participants }
            : {}),
        ...(enrichment?.ContainerName ? { ContainerName: enrichment.ContainerName } : {}),
        ...(enrichment?.SubContainerName ? { SubContainerName: enrichment.SubContainerName } : {}),
        ...(row.ProviderThreadID?.trim() || enrichment?.ProviderThreadID?.trim()
            ? { ProviderThreadID: (row.ProviderThreadID ?? enrichment?.ProviderThreadID ?? '').trim() }
            : {}),
        ...(enrichment?.ChannelDriverClass ? { ChannelDriverClass: enrichment.ChannelDriverClass } : {}),
        ...(enrichment?.ChannelDisplayName ? { ChannelDisplayName: enrichment.ChannelDisplayName } : {}),
        ...(enrichment?.ChannelTypeConfiguration
            ? { ChannelTypeConfiguration: enrichment.ChannelTypeConfiguration }
            : {}),
        ...(enrichment?.WebUrl ? { WebUrl: enrichment.WebUrl } : {}),
        ...(enrichment?.ExternalOpenMeta ? { ExternalOpenMeta: enrichment.ExternalOpenMeta } : {}),
        ...(enrichment?.AccountAddress ? { AccountAddress: enrichment.AccountAddress } : {}),
    };
}

/**
 * Maps a real `MJ: Inbox Messages` row into a mobile {@link InboxMessageItem}.
 */
export function MapUnifiedInboxMessageRow(
    row: UnifiedInboxMessageRow,
    nowMs: number = Date.now(),
): InboxMessageItem {
    const direction =
        (row.Direction ?? '').trim().toLowerCase() === 'outbound' ? 'Outbound' : 'Inbound';
    const rawTime = row.ReceivedAt ?? row.SentAt ?? row.__mj_CreatedAt;
    const rawPlain = (row.BodyPlainText ?? '').replace(/\r\n?/g, '\n').trim();
    const plainBody =
        direction === 'Outbound' && rawPlain.length > 0
            ? rawPlain
            : SanitizeInboxMessageBody(row.BodyPlainText, row.BodyHTML);

    const trimmedHtml = row.BodyHTML?.trim() || null;
    const rawSourceKind = row.SourceChannelKind?.trim() || null;
    const msgMeta = parseMessageMetadataObject(row.MetadataJSON);
    const extractedMsgOpen = ExtractInboxExternalOpenMetaFromMetadataObject(msgMeta, row.ProviderMessageID);

    return {
        ID: row.ID,
        ThreadID: row.ThreadID,
        ...(row.ProviderMessageID?.trim() ? { ProviderMessageID: row.ProviderMessageID.trim() } : {}),
        ...(extractedMsgOpen.WebUrl ? { WebUrl: extractedMsgOpen.WebUrl } : {}),
        Direction: direction,
        MessageKind: row.MessageKind?.trim() || 'Original',
        SourceChannelKind: NormalizeInboxChannel(row.SourceChannelKind),
        ...(rawSourceKind ? { RawSourceChannelKind: rawSourceKind } : {}),
        SenderName:
            row.SenderName?.trim() ||
            row.SenderAddress?.trim() ||
            (direction === 'Outbound' ? 'You' : 'Sender'),
        SenderAddress: row.SenderAddress?.trim() || null,
        Subject: row.Subject?.trim() || '',
        BodyText: plainBody || '(Empty message)',
        ...(trimmedHtml ? { BodyHTML: trimmedHtml } : {}),
        ReceivedAtIso: toIsoTimestamp(rawTime),
        ReceivedLabel: formatRelativeAge(rawTime, nowMs),
        IsRead: row.IsRead === true,
        IsDraft: row.IsDraft === true,
        OutboxState: row.OutboxState?.trim() || null,
    };
}

function parseMessageMetadataObject(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'string') return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

function parseParticipantsFromRawArray(raw: unknown): InboxThreadParticipant[] {
    if (!Array.isArray(raw)) return [];
    const out: InboxThreadParticipant[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = String(rec['Name'] ?? '').trim();
        const addr = String(rec['Address'] ?? '').trim();
        const ext = String(rec['ExternalUserID'] ?? '').trim();
        if (!name && !addr && !ext) continue;
        out.push({
            Name: name || addr || ext,
            Address: addr || null,
            ExternalUserID: ext || null,
            IsSelf: rec['IsSelf'] === true,
            IsExternal: rec['IsExternal'] === true,
        });
    }
    return DeduplicateInboxParticipants(out);
}

interface RawServerThreadSummary {
    readonly ThreadID?: string;
    readonly SenderName?: string;
    readonly ChannelIconUrl?: string | null;
    readonly ThreadAvatarUrl?: string | null;
    readonly ContainerName?: string | null;
    readonly SubContainerName?: string | null;
    readonly ContainerDeepLinkUrl?: string | null;
    readonly ProviderThreadID?: string | null;
    readonly ChannelDriverClass?: string | null;
    readonly ChannelDisplayName?: string | null;
    readonly WebUrl?: string | null;
    readonly ExternalOpenMeta?: InboxThreadExternalOpenMeta | null;
    readonly Participants?: unknown;
}

async function fetchServerThreadSummariesMap(
    md: IMetadataProvider,
    limit: number,
    contextUser?: UserInfo,
): Promise<UUIDMap<RawServerThreadSummary>> {
    const map = new UUIDMap<RawServerThreadSummary>();
    const opProvider = resolveRemoteOperationProvider(md);
    if (!opProvider) return map;
    try {
        const res = await opProvider.RouteOperation<
            { View: string; Limit: number },
            { ThreadSummariesJSON?: string }
        >('Inbox.ListThreads', { View: 'inbox', Limit: limit }, contextUser ? { user: contextUser } : {});
        if (!res.Success || typeof res.Output?.ThreadSummariesJSON !== 'string') {
            return map;
        }
        const parsed: unknown = JSON.parse(res.Output.ThreadSummariesJSON);
        if (!Array.isArray(parsed)) return map;
        for (const item of parsed) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const summary = item as RawServerThreadSummary;
            if (typeof summary.ThreadID === 'string' && summary.ThreadID.trim()) {
                map.Set(summary.ThreadID, summary);
            }
        }
    } catch {
        // Fail soft cleanly when Inbox.ListThreads is unavailable; RunView metadata enrichment still applies.
    }
    return map;
}

async function loadThreadEnrichmentMap(
    md: IMetadataProvider,
    rv: RunView,
    rows: readonly UnifiedInboxThreadRow[],
    userId: string,
    contextUser?: UserInfo,
    options?: { readonly IncludeServerSummaries?: boolean },
): Promise<UUIDMap<UnifiedInboxThreadEnrichment>> {
    const enrichmentMap = new UUIDMap<UnifiedInboxThreadEnrichment>();
    if (rows.length === 0) return enrichmentMap;

    const threadIds = rows
        .map((r) => NormalizeUUID(r.ID))
        .filter((id) => id.length > 0 && IsValidUUID(id));
    const accountIds = Array.from(
        new Set(
            rows
                .map((r) => (r.AccountID ? NormalizeUUID(r.AccountID) : ''))
                .filter((id) => id.length > 0 && IsValidUUID(id)),
        ),
    );

    const accountMap = new UUIDMap<UnifiedInboxAccountRow>();
    const channelCapsByTypeId = new UUIDMap<InboxThreadCapabilities>();
    const driverByTypeId = new UUIDMap<string>();
    const configByTypeId = new UUIDMap<InboxChannelTypeConfiguration>();
    const displayNameByTypeId = new UUIDMap<string>();
    const cacheKey = NormalizeUUID(userId) || 'anon';
    const cachedCaps = mobileChannelCapsCache.get(cacheKey);
    const nowMs = Date.now();
    if (cachedCaps && cachedCaps.ExpiresAtMs > nowMs && cachedCaps.CapsByTypeId.Size > 0) {
        for (const [k, v] of cachedCaps.CapsByTypeId) {
            channelCapsByTypeId.Set(k, v);
        }
        for (const [k, v] of cachedCaps.DriverByTypeId) {
            driverByTypeId.Set(k, v);
        }
        for (const [k, v] of cachedCaps.ConfigByTypeId) {
            configByTypeId.Set(k, v);
        }
        for (const [k, v] of cachedCaps.DisplayNameByTypeId) {
            displayNameByTypeId.Set(k, v);
        }
    } else {
        const opProvider = resolveRemoteOperationProvider(md);
        if (opProvider && accountIds.length > 0) {
            try {
                const listChannelsRes = await opProvider.RouteOperation<
                    { IncludeInactive?: boolean },
                    { ChannelTypesJSON?: string; AccountsJSON?: string }
                >(INBOX_REMOTE_OPS.ListChannels, { IncludeInactive: false }, contextUser ? { user: contextUser } : {});
                if (listChannelsRes.Success && listChannelsRes.Output?.ChannelTypesJSON) {
                    const parsedTypes = JSON.parse(listChannelsRes.Output.ChannelTypesJSON) as Array<
                        UnifiedInboxChannelTypeRow & { DriverClass?: string | null }
                    >;
                    if (Array.isArray(parsedTypes)) {
                        for (const ct of parsedTypes) {
                            if (!ct?.ID) continue;
                            const caps = ParseMobileChannelCapabilities(ct.CapabilitiesJSON);
                            if (caps) channelCapsByTypeId.Set(ct.ID, caps);
                            if (ct.DriverClass) driverByTypeId.Set(ct.ID, ct.DriverClass);
                            const parsedCfg = ParseInboxChannelTypeConfiguration(ct.Configuration);
                            if (parsedCfg) configByTypeId.Set(ct.ID, parsedCfg);
                            const dispName = (ct.DisplayName ?? ct.Name ?? '').trim();
                            if (dispName) displayNameByTypeId.Set(ct.ID, dispName);
                        }
                        if (channelCapsByTypeId.Size > 0) {
                            mobileChannelCapsCache.set(cacheKey, {
                                ExpiresAtMs: nowMs + MOBILE_CHANNEL_CAPS_CACHE_TTL_MS,
                                CapsByTypeId: channelCapsByTypeId,
                                DriverByTypeId: driverByTypeId,
                                ConfigByTypeId: configByTypeId,
                                DisplayNameByTypeId: displayNameByTypeId,
                            });
                        }
                    }
                }
            } catch {
                // Fall back cleanly to entity RunView lookup below.
            }
        }
    }

    if (accountIds.length > 0 && md.EntityByName(MJ_INBOX_ACCOUNTS_ENTITY_NAME)) {
        const inClause = accountIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const acctRes = await rv.RunView<UnifiedInboxAccountRow>(
            {
                EntityName: MJ_INBOX_ACCOUNTS_ENTITY_NAME,
                Fields: ['ID', 'ChannelTypeID', 'AccountScope', 'DisplayLabel', 'AddressOrHandle', 'ChannelType'],
                ExtraFilter: `ID IN (${inClause})`,
                MaxRows: accountIds.length,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (acctRes.Success && acctRes.Results) {
            for (const acct of acctRes.Results) {
                accountMap.Set(acct.ID, acct);
            }
        }
    }

    if (channelCapsByTypeId.Size === 0 && accountMap.Size > 0 && md.EntityByName(MJ_INBOX_CHANNEL_TYPES_ENTITY_NAME)) {
        const typeIds = Array.from(
            new Set(
                [...accountMap.Values()]
                    .map((a) => (a.ChannelTypeID ? NormalizeUUID(a.ChannelTypeID) : ''))
                    .filter((id) => id.length > 0 && IsValidUUID(id)),
            ),
        );
        if (typeIds.length > 0) {
            const inClause = typeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const ctRes = await rv.RunView<UnifiedInboxChannelTypeRow>(
                {
                    EntityName: MJ_INBOX_CHANNEL_TYPES_ENTITY_NAME,
                    Fields: ['ID', 'Name', 'DisplayName', 'DriverClass', 'CapabilitiesJSON', 'Configuration'],
                    ExtraFilter: `ID IN (${inClause})`,
                    MaxRows: typeIds.length,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (ctRes.Success && ctRes.Results) {
                for (const ct of ctRes.Results) {
                    const caps = ParseMobileChannelCapabilities(ct.CapabilitiesJSON);
                    if (caps) channelCapsByTypeId.Set(ct.ID, caps);
                    if (ct.DriverClass) driverByTypeId.Set(ct.ID, ct.DriverClass);
                    const parsedCfg = ParseInboxChannelTypeConfiguration(ct.Configuration);
                    if (parsedCfg) configByTypeId.Set(ct.ID, parsedCfg);
                    const dispName = (ct.DisplayName ?? ct.Name ?? '').trim();
                    if (dispName) displayNameByTypeId.Set(ct.ID, dispName);
                }
            }
        }
    }

    const latestMessageByThread = new UUIDMap<UnifiedInboxMessageRow>();
    if (threadIds.length > 0 && md.EntityByName(MJ_INBOX_MESSAGES_ENTITY_NAME)) {
        const inClause = threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const msgRes = await rv.RunView<UnifiedInboxMessageRow>(
            {
                EntityName: MJ_INBOX_MESSAGES_ENTITY_NAME,
                Fields: ['ID', 'ThreadID', 'ProviderMessageID', 'SenderName', 'SenderAddress', 'SourceChannelKind', 'MetadataJSON', 'ReceivedAt'],
                ExtraFilter: `ThreadID IN (${inClause}) AND OwnerUserID='${EscapeSQLString(userId)}'`,
                OrderBy: 'ReceivedAt DESC, __mj_CreatedAt DESC',
                MaxRows: MAX_ENRICHMENT_MESSAGES,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (msgRes.Success && msgRes.Results) {
            for (const msg of msgRes.Results) {
                if (!latestMessageByThread.Has(msg.ThreadID)) {
                    latestMessageByThread.Set(msg.ThreadID, msg);
                }
            }
        }
    }

    const hasChannelOrChatThread = rows.some((row) => {
        const acct = row.AccountID ? accountMap.Get(row.AccountID) : undefined;
        const msg = latestMessageByThread.Get(row.ID);
        const channelSource = acct?.ChannelType ?? msg?.SourceChannelKind ?? row.ChannelDisplayName ?? row.SourceChannelKind;
        const normalized = channelSource ? NormalizeInboxChannel(channelSource) : null;
        return normalized === 'teams' || normalized === 'slack';
    });
    const serverSummariesByThread =
        options?.IncludeServerSummaries === true && hasChannelOrChatThread
            ? await fetchServerThreadSummariesMap(md, rows.length, contextUser)
            : new UUIDMap<RawServerThreadSummary>();

    for (const row of rows) {
        const acct = row.AccountID ? accountMap.Get(row.AccountID) : undefined;
        const msg = latestMessageByThread.Get(row.ID);
        const serverSummary = serverSummariesByThread.Get(row.ID);
        const meta = parseMessageMetadataObject(msg?.MetadataJSON);
        const rawMetaIcon =
            typeof meta?.['channelIconUrl'] === 'string'
                ? meta['channelIconUrl']
                : typeof meta?.['chatIconUrl'] === 'string'
                  ? meta['chatIconUrl']
                  : typeof meta?.['threadAvatarUrl'] === 'string'
                    ? meta['threadAvatarUrl']
                    : null;
        const resolvedIconUrl = ResolveSafeMobileThreadIconUrl({
            ChannelIconUrl: serverSummary?.ChannelIconUrl ?? serverSummary?.ThreadAvatarUrl ?? rawMetaIcon,
        });
        const summaryParticipants = parseParticipantsFromRawArray(serverSummary?.Participants);
        const metaParticipants = parseParticipantsFromRawArray(meta?.['chatParticipants']);
        const participants = summaryParticipants.length > 0 ? summaryParticipants : metaParticipants;
        const containerName =
            (typeof serverSummary?.ContainerName === 'string' && serverSummary.ContainerName.trim()) ||
            (typeof meta?.['containerName'] === 'string' && meta['containerName'].trim()) ||
            (typeof meta?.['teamsTeamName'] === 'string' && meta['teamsTeamName'].trim()) ||
            null;
        const subContainerName =
            (typeof serverSummary?.SubContainerName === 'string' && serverSummary.SubContainerName.trim()) ||
            (typeof meta?.['subContainerName'] === 'string' && meta['subContainerName'].trim()) ||
            (typeof meta?.['teamsChannelName'] === 'string' && meta['teamsChannelName'].trim()) ||
            null;
        const channelSource = acct?.ChannelType ?? msg?.SourceChannelKind ?? row.ChannelDisplayName ?? row.SourceChannelKind;
        let resolvedCaps = acct?.ChannelTypeID ? channelCapsByTypeId.Get(acct.ChannelTypeID) : undefined;
        const driverClass =
            (acct?.ChannelTypeID ? driverByTypeId.Get(acct.ChannelTypeID) : undefined) ??
            serverSummary?.ChannelDriverClass ??
            undefined;
        const channelTypeConfig = acct?.ChannelTypeID ? configByTypeId.Get(acct.ChannelTypeID) : undefined;
        const channelDisplayName =
            (acct?.ChannelTypeID ? displayNameByTypeId.Get(acct.ChannelTypeID) : undefined) ??
            serverSummary?.ChannelDisplayName ??
            acct?.ChannelType ??
            null;
        const extractedFromMeta = ExtractInboxExternalOpenMetaFromMetadataObject(meta, msg?.ProviderMessageID);
        const resolvedWebUrl =
            ValidateSafeInboxClientOpenUrl(serverSummary?.WebUrl, { RequireHttps: true }) ??
            ValidateSafeInboxClientOpenUrl(serverSummary?.ContainerDeepLinkUrl, { RequireHttps: true }) ??
            extractedFromMeta.WebUrl ??
            null;
        const resolvedExternalOpenMeta = MergeInboxExternalOpenMeta(
            serverSummary?.ExternalOpenMeta,
            extractedFromMeta.Meta,
        );
        const rawSourceKind = (msg?.SourceChannelKind ?? row.SourceChannelKind ?? '').trim().toLowerCase();
        // Multi-source synthetic container (LocalJsonMultiSource) carries mixed Email + Chat threads under one channel type;
        // chat-kind threads must not inherit mail Archive/Delete/Trash capabilities.
        if (
            resolvedCaps &&
            driverClass === 'LocalJsonMultiSource' &&
            (rawSourceKind === 'teams' || rawSourceKind === 'slack' || rawSourceKind === 'collaboration')
        ) {
            resolvedCaps = {
                SupportsArchive: false,
                SupportsDelete: false,
                SupportsTrash: false,
                SupportsRestoreFromTrash: false,
                SupportsEmptyTrash: false,
            };
        }
        enrichmentMap.Set(row.ID, {
            SenderName:
                serverSummary?.SenderName?.trim() ||
                msg?.SenderName ||
                msg?.SenderAddress ||
                acct?.DisplayLabel ||
                null,
            RawSourceChannelKind: msg?.SourceChannelKind,
            Channel: channelSource ? NormalizeInboxChannel(channelSource) : null,
            IsShared: (acct?.AccountScope ?? '').trim().toLowerCase() === 'org shared',
            ...(resolvedCaps ? { Capabilities: resolvedCaps } : {}),
            ChannelIconUrl: resolvedIconUrl,
            ThreadAvatarUrl: resolvedIconUrl,
            ...(participants.length > 0 ? { Participants: participants } : {}),
            ...(containerName ? { ContainerName: containerName } : {}),
            ...(subContainerName ? { SubContainerName: subContainerName } : {}),
            ...(serverSummary?.ProviderThreadID ? { ProviderThreadID: serverSummary.ProviderThreadID } : {}),
            ...(driverClass ? { ChannelDriverClass: driverClass } : {}),
            ...(channelDisplayName ? { ChannelDisplayName: channelDisplayName } : {}),
            ...(channelTypeConfig ? { ChannelTypeConfiguration: channelTypeConfig } : {}),
            ...(resolvedWebUrl ? { WebUrl: resolvedWebUrl } : {}),
            ...(resolvedExternalOpenMeta ? { ExternalOpenMeta: resolvedExternalOpenMeta } : {}),
            ...(acct?.AddressOrHandle?.trim() ? { AccountAddress: acct.AddressOrHandle.trim() } : {}),
        });
    }

    return enrichmentMap;
}

/**
 * Loads the signed-in user's real Unified Inbox threads from `'MJ: Inbox Threads'`
 * (`Status = 'Open' AND DeletionState = 'Active'`, ordered by `LastMessageAt DESC`, principal-scoped).
 */
export async function LoadUnifiedInboxThreadsFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<LoadInboxThreadsResult> {
    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_THREADS_ENTITY_NAME)) {
        return { Available: false, Threads: [], Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Available: true, Threads: [], Error: null };
    }

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<UnifiedInboxThreadRow>(
        {
            EntityName: MJ_INBOX_THREADS_ENTITY_NAME,
            Fields: [
                'ID',
                'AccountID',
                'OwnerUserID',
                'ProviderThreadID',
                'Subject',
                'Snippet',
                'LastMessageAt',
                'UnreadCount',
                'MessageCount',
                'IsRead',
                'IsArchived',
                'IsStarred',
                'NeedsReply',
                'SnoozedUntil',
                'IsExternalAudience',
                'TriagePriority',
                'TriageSummary',
                'TriageCategory',
                'Status',
                'DeletionState',
            ],
            ExtraFilter: BuildUnifiedInboxThreadsExtraFilter(userId),
            OrderBy: 'LastMessageAt DESC',
            MaxRows: TARGET_VISIBLE_UNIFIED_THREADS,
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!result.Success) {
        return {
            Available: false,
            Threads: [],
            Error: result.ErrorMessage?.trim() || 'Could not load Unified Inbox threads.',
        };
    }

    const rows = result.Results ?? [];
    const enrichmentMap = await loadThreadEnrichmentMap(md, rv, rows, userId, contextUser, {
        IncludeServerSummaries: true,
    });
    const seen = new UUIDSet();
    const mapped: InboxThreadItem[] = [];
    for (const row of rows) {
        if (seen.Has(row.ID)) continue;
        seen.Add(row.ID);
        mapped.push(MapUnifiedInboxThreadRow(row, enrichmentMap.Get(row.ID), nowMs));
    }

    return {
        Available: true,
        Threads: mapped,
        Error: null,
    };
}

/**
 * Looks up a single `'MJ: Inbox Threads'` row by ID scoped to the signed-in user for deep links.
 */
export async function LoadUnifiedInboxThreadByIdFromMJ(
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
    if (!md?.EntityByName(MJ_INBOX_THREADS_ENTITY_NAME)) {
        return { Status: 'unavailable', Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Status: 'unavailable', Error: null };
    }

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<UnifiedInboxThreadRow>(
        {
            EntityName: MJ_INBOX_THREADS_ENTITY_NAME,
            Fields: [
                'ID',
                'AccountID',
                'OwnerUserID',
                'ProviderThreadID',
                'Subject',
                'Snippet',
                'LastMessageAt',
                'UnreadCount',
                'MessageCount',
                'IsRead',
                'IsArchived',
                'IsStarred',
                'NeedsReply',
                'SnoozedUntil',
                'IsExternalAudience',
                'TriagePriority',
                'TriageSummary',
                'TriageCategory',
                'Status',
                'DeletionState',
            ],
            ExtraFilter: `ID='${EscapeSQLString(cleanId)}' AND OwnerUserID='${EscapeSQLString(userId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!result.Success) {
        return {
            Status: 'unavailable',
            Error: result.ErrorMessage?.trim() || 'Could not load inbox thread.',
        };
    }

    const row = result.Results?.[0];
    if (!row) {
        return { Status: 'not_found' };
    }

    const deletionState = (row.DeletionState ?? 'Active').trim().toLowerCase();
    if (deletionState !== 'active') {
        return { Status: 'not_found' };
    }
    const status = (row.Status ?? 'Open').trim().toLowerCase();
    if (status === 'archived' || row.IsArchived === true) {
        return { Status: 'archived' };
    }
    if (status === 'snoozed') {
        return { Status: 'snoozed' };
    }

    const enrichmentMap = await loadThreadEnrichmentMap(md, rv, [row], userId, contextUser);
    return {
        Status: 'found',
        Thread: MapUnifiedInboxThreadRow(row, enrichmentMap.Get(row.ID), nowMs),
    };
}

/**
 * Loads messages for a Unified Inbox thread from `'MJ: Inbox Messages'` ordered by `ReceivedAt ASC`,
 * strictly scoped to the signed-in user.
 */
export async function LoadInboxThreadMessagesFromMJ(
    threadId: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<LoadInboxMessagesResult> {
    const cleanThreadId = threadId.trim();
    if (!cleanThreadId) {
        return { Available: false, Messages: [], Error: 'Thread ID is required.' };
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_MESSAGES_ENTITY_NAME)) {
        return { Available: false, Messages: [], Error: null };
    }

    const user = contextUser ?? md.CurrentUser;
    const userId = user?.ID?.trim() || '';
    if (!userId) {
        return { Available: true, Messages: [], Error: null };
    }

    const rv = new RunView(provider as IRunViewProvider | undefined);
    const result = await rv.RunView<UnifiedInboxMessageRow>(
        {
            EntityName: MJ_INBOX_MESSAGES_ENTITY_NAME,
            Fields: [
                'ID',
                'ThreadID',
                'ProviderMessageID',
                'AccountID',
                'OwnerUserID',
                'Direction',
                'MessageKind',
                'SourceChannelKind',
                'SenderName',
                'SenderAddress',
                'RecipientsJSON',
                'Subject',
                'BodyPlainText',
                'BodyHTML',
                'SentAt',
                'ReceivedAt',
                'IsRead',
                'IsDraft',
                'OutboxState',
                'MetadataJSON',
                '__mj_CreatedAt',
            ],
            ExtraFilter: BuildUnifiedInboxMessagesExtraFilter(cleanThreadId, userId),
            OrderBy: 'ReceivedAt ASC, __mj_CreatedAt ASC',
            MaxRows: MAX_THREAD_MESSAGES,
            ResultType: 'simple',
        },
        contextUser,
    );

    if (!result.Success) {
        return {
            Available: false,
            Messages: [],
            Error: result.ErrorMessage?.trim() || 'Could not load thread messages.',
        };
    }

    const messages = (result.Results ?? []).map((row) => MapUnifiedInboxMessageRow(row, nowMs));
    return {
        Available: true,
        Messages: messages,
        Error: null,
    };
}

/**
 * Sends a quick reply on a Unified Inbox thread via Remote Operations:
 * invokes `Inbox.QueueReply`, falling back cleanly to `Inbox.ReplyToThread` and `Inbox.SendMessage`
 * only when an operation key is not registered on the target tenant.
 */
export async function SendInboxThreadReplyToMJ(
    params: SendInboxReplyParams,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<SendInboxReplyResult> {
    const cleanThreadId = params.ThreadID.trim();
    const cleanBody = params.BodyPlainText.trim();
    if (!cleanThreadId) {
        return {
            Success: false,
            MessageID: null,
            OutboxState: null,
            OperationUsed: null,
            Error: 'Thread ID is required to send a reply.',
        };
    }
    if (!cleanBody) {
        return {
            Success: false,
            MessageID: null,
            OutboxState: null,
            OperationUsed: null,
            Error: 'Reply message cannot be empty.',
        };
    }

    const md = provider ?? Metadata.Provider;
    const opProvider = resolveRemoteOperationProvider(md);
    if (!opProvider) {
        return {
            Success: false,
            MessageID: null,
            OutboxState: null,
            OperationUsed: null,
            Error: 'Reply delivery is not supported by the active workspace provider.',
        };
    }

    const invokeOpts = contextUser ? { user: contextUser } : {};
    const replyPayload = {
        ThreadID: cleanThreadId,
        MessageKind: 'Reply',
        Subject: params.Subject?.trim() || undefined,
        BodyPlainText: cleanBody,
        RecipientsJSON: params.RecipientsJSON,
        ExternalAcknowledged: params.ExternalAcknowledged,
    };

    const attempts: Array<{ readonly Key: string; readonly Input: Record<string, unknown> }> = [
        { Key: INBOX_REMOTE_OPS.QueueReply, Input: { ...replyPayload, AccountID: params.AccountID ?? undefined } },
        { Key: INBOX_REMOTE_OPS.ReplyToThread, Input: replyPayload },
    ];
    if (params.AccountID?.trim()) {
        attempts.push({
            Key: INBOX_REMOTE_OPS.SendMessage,
            Input: {
                AccountID: params.AccountID.trim(),
                ThreadID: cleanThreadId,
                Subject: params.Subject?.trim() || 'Re:',
                BodyPlainText: cleanBody,
                RecipientsJSON: params.RecipientsJSON,
                ExternalAcknowledged: params.ExternalAcknowledged,
            },
        });
    }

    let lastError = 'Could not send reply.';
    for (const attempt of attempts) {
        const res = await opProvider.RouteOperation<Record<string, unknown>, InboxSendOpOutput>(
            attempt.Key,
            attempt.Input,
            invokeOpts,
        );
        if (isUnknownOperationResult(res)) {
            lastError = res.ErrorMessage?.trim() || lastError;
            continue;
        }
        if (!res.Success) {
            return {
                Success: false,
                MessageID: null,
                OutboxState: null,
                OperationUsed: attempt.Key,
                Error: res.ErrorMessage?.trim() || 'Could not send reply.',
            };
        }
        const output = res.Output;
        if (output && output.Success === false) {
            return {
                Success: false,
                MessageID: output.MessageID ?? null,
                OutboxState: output.OutboxState ?? null,
                OperationUsed: attempt.Key,
                Error: output.ErrorMessage?.trim() || 'Reply was rejected by server.',
            };
        }
        return {
            Success: true,
            MessageID: output?.MessageID ?? null,
            OutboxState: output?.OutboxState ?? 'Queued',
            OperationUsed: attempt.Key,
            Error: null,
        };
    }

    return {
        Success: false,
        MessageID: null,
        OutboxState: null,
        OperationUsed: null,
        Error: lastError,
    };
}

async function applyUnifiedThreadPatchFallback(
    md: IMetadataProvider,
    threadId: string,
    patch: UnifiedInboxThreadMutationPatch,
    contextUser?: UserInfo,
): Promise<void> {
    const entity = await md.GetEntityObject<BaseEntity>('MJ: Inbox Threads', contextUser);
    const loaded = await entity.InnerLoad(CompositeKey.FromID(threadId));
    if (!loaded) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || `Inbox thread "${threadId}" could not be loaded.`,
        );
    }
    entity.SetMany(patch, true);
    const saved = await entity.Save();
    if (!saved) {
        throw new Error(
            entity.LatestResult?.CompleteMessage || 'Failed to save inbox thread update.',
        );
    }
}

/**
 * Marks a Unified Inbox thread read or unread via `Inbox.MarkRead` (falling back to
 * updating the `'MJ: Inbox Threads'` entity when the remote operation is not registered).
 */
export async function MarkUnifiedInboxThreadReadInMJ(
    threadId: string,
    isRead: boolean,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const cleanId = threadId.trim();
    if (!cleanId) {
        throw new Error('Inbox thread ID is required.');
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_THREADS_ENTITY_NAME)) {
        throw new Error(`Inbox entity "${MJ_INBOX_THREADS_ENTITY_NAME}" is not available on this workspace.`);
    }

    const user = contextUser ?? md.CurrentUser;
    const opProvider = resolveRemoteOperationProvider(md);
    if (opProvider) {
        const res = await opProvider.RouteOperation<{ ThreadID: string; IsRead: boolean }, InboxSimpleOpOutput>(
            INBOX_REMOTE_OPS.MarkRead,
            { ThreadID: cleanId, IsRead: isRead },
            user ? { user } : {},
        );
        if (!isUnknownOperationResult(res)) {
            if (!res.Success || res.Output?.Success === false) {
                throw new Error(
                    res.Output?.ErrorMessage?.trim() ||
                        res.ErrorMessage?.trim() ||
                        'Failed to update read status.',
                );
            }
            return;
        }
    }

    await applyUnifiedThreadPatchFallback(
        md,
        cleanId,
        { IsRead: isRead, UnreadCount: isRead ? 0 : 1 },
        user,
    );
}

/**
 * Persists Archive or Snooze on a Unified Inbox thread via `Inbox.ArchiveOrSnooze`
 * (falling back to updating the `'MJ: Inbox Threads'` entity when the remote op is absent).
 */
export async function CommitUnifiedInboxTriageActionToMJ(
    threadId: string,
    kind: 'archive' | 'snooze',
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    nowMs: number = Date.now(),
): Promise<void> {
    const cleanId = threadId.trim();
    if (!cleanId) {
        throw new Error('Inbox thread ID is required.');
    }

    const md = provider ?? Metadata.Provider;
    if (!md?.EntityByName(MJ_INBOX_THREADS_ENTITY_NAME)) {
        throw new Error(`Inbox entity "${MJ_INBOX_THREADS_ENTITY_NAME}" is not available on this workspace.`);
    }

    const user = contextUser ?? md.CurrentUser;
    const snoozedUntilDate = new Date(nowMs + DEFAULT_INBOX_SNOOZE_HOURS * MS_PER_HOUR);
    const opProvider = resolveRemoteOperationProvider(md);
    if (opProvider) {
        const input =
            kind === 'archive'
                ? { ThreadID: cleanId, Operation: 'Archive' }
                : { ThreadID: cleanId, Operation: 'Snooze', SnoozedUntil: snoozedUntilDate.toISOString() };
        const res = await opProvider.RouteOperation<typeof input, InboxSimpleOpOutput>(
            INBOX_REMOTE_OPS.ArchiveOrSnooze,
            input,
            user ? { user } : {},
        );
        if (!isUnknownOperationResult(res)) {
            if (!res.Success || res.Output?.Success === false) {
                throw new Error(
                    res.Output?.ErrorMessage?.trim() ||
                        res.ErrorMessage?.trim() ||
                        'Failed to save inbox triage action.',
                );
            }
            return;
        }
    }

    const patch: UnifiedInboxThreadMutationPatch =
        kind === 'archive'
            ? { Status: 'Archived', IsArchived: true, IsRead: true, UnreadCount: 0, SnoozedUntil: null }
            : { Status: 'Snoozed', IsArchived: false, SnoozedUntil: snoozedUntilDate };
    await applyUnifiedThreadPatchFallback(md, cleanId, patch, user);
}

/**
 * Deletes a Unified Inbox thread via `Inbox.DeleteThread` (falling back to `Inbox.ArchiveOrSnooze`
 * with `Operation: 'Delete'`).
 */
export async function DeleteUnifiedInboxThreadInMJ(
    threadId: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const cleanId = threadId.trim();
    if (!cleanId) {
        throw new Error('Inbox thread ID is required.');
    }

    const md = provider ?? Metadata.Provider;
    const user = contextUser ?? md?.CurrentUser;
    const opProvider = resolveRemoteOperationProvider(md);
    if (!opProvider) {
        throw new Error('Deleting threads requires an active workspace remote operation provider.');
    }
    const res = await opProvider.RouteOperation<{ ThreadID: string }, InboxSimpleOpOutput>(
        INBOX_REMOTE_OPS.DeleteThread,
        { ThreadID: cleanId },
        user ? { user } : {},
    );
    if (!isUnknownOperationResult(res)) {
        if (!res.Success || res.Output?.Success === false) {
            throw new Error(
                res.Output?.ErrorMessage?.trim() ||
                    res.ErrorMessage?.trim() ||
                    'Failed to delete inbox thread.',
            );
        }
        return;
    }
    const fallback = await opProvider.RouteOperation<
        { ThreadID: string; Operation: string },
        InboxSimpleOpOutput
    >(
        INBOX_REMOTE_OPS.ArchiveOrSnooze,
        { ThreadID: cleanId, Operation: 'Delete' },
        user ? { user } : {},
    );
    if (!fallback.Success || fallback.Output?.Success === false) {
        throw new Error(
            fallback.Output?.ErrorMessage?.trim() ||
                fallback.ErrorMessage?.trim() ||
                'Failed to delete inbox thread.',
        );
    }
}
