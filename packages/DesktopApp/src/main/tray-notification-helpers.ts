/**
 * @fileoverview Pure formatting (icons, accent colors, source/category badges, body previews)
 * and exact target-resource deep-link routing helpers for the Electron Tray Popover.
 *
 * Aligns tray notification richness and click-routing with MJ Explorer's Unified Inbox
 * (`@memberjunction/notifications-core`) and `MJNotificationService` / `NavigationService`
 * contracts while keeping zero Angular or DOM runtime dependencies.
 */

import type { JsonObject } from '@memberjunction/interactive-component-types';
import { ValidateTearOffRelativePath } from '../preload/desktop-preload-bridge.js';
import type { QuickSummonSubmitPayload } from './desktop-app-shell.js';
import type { CompanionRecentItem } from './desktop-companion-windows.js';
import { ParseMjDeepLink } from './notifications-and-deeplinks.js';

/** Default character ceiling for compact two-line preview snippets inside the 380px tray popover. */
export const DEFAULT_TRAY_PREVIEW_MAX_CHARS = 120; // Keeps preview copy concise across 2 clamped lines in 380px popover

/** Visual tone for a compact tray notification metadata pill. */
export type TrayNotificationBadgeTone = 'neutral' | 'info' | 'warning' | 'danger' | 'success';

/** Compact pill badge rendered beneath a tray notification title (priority, source/channel, category). */
export interface TrayNotificationBadge {
    readonly Label: string;
    readonly Tone: TrayNotificationBadgeTone;
    readonly IconClass?: string;
}

const SAFE_HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_ICON_TOKEN_PATTERN = /^[a-z0-9-]+$/i;
const FA_FREE_STYLE_PREFIXES: ReadonlySet<string> = new Set([
    'fa-solid',
    'fa-regular',
    'fa-brands',
    'fas',
    'far',
    'fab',
]);
const FA_PRO_STYLE_PREFIXES: ReadonlySet<string> = new Set([
    'fa-light',
    'fa-thin',
    'fa-duotone',
    'fa-sharp',
    'fal',
    'fat',
    'fad',
]);
const FA_COMPOUND_PRO_STYLE_PATTERN =
    /^fa-(?:sharp|duotone|light|thin)(?:-(?:solid|regular|light|thin|duotone))+$/i;

const COMMENT_ANCHOR_KEYS: ReadonlyArray<{ readonly Param: string; readonly Keys: readonly string[] }> = [
    { Param: 'conversationId', Keys: ['conversationId', 'ConversationID'] },
    { Param: 'conversationDetailId', Keys: ['conversationDetailId', 'ConversationDetailID'] },
    { Param: 'anchorType', Keys: ['anchorType', 'AnchorType'] },
    { Param: 'anchorKey', Keys: ['anchorKey', 'AnchorKey'] },
    { Param: 'suggestionId', Keys: ['suggestionId', 'SuggestionID'] },
];

/**
 * Validates and normalizes a notification type hex accent color (`#RGB` or `#RRGGBB`).
 * Returns `null` when absent or unsafe so callers fall back cleanly to semantic `--mj-*` tokens.
 */
export function SanitizeTrayAccentColor(rawColor: string | null | undefined): string | null {
    if (typeof rawColor !== 'string') {
        return null;
    }
    const trimmed = rawColor.trim();
    return SAFE_HEX_COLOR_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Normalizes a Font Awesome icon class for Font Awesome Free rendering inside the Electron tray:
 * rejects unsafe characters, downgrades FA Pro style prefixes (`fa-light`, `fa-duotone`, etc.)
 * to `fa-solid`, prepends `fa-solid` for bare glyphs (`fa-robot`), and falls back safely.
 */
export function NormalizeTrayNotificationIconClass(
    rawIcon: string | null | undefined,
    fallback: string = 'fa-solid fa-bell'
): string {
    const trimmed = typeof rawIcon === 'string' ? rawIcon.trim() : '';
    if (!trimmed) {
        return fallback;
    }
    const rawTokens = trimmed.split(/\s+/).filter(Boolean);
    if (rawTokens.length === 0 || rawTokens.some((token) => !SAFE_ICON_TOKEN_PATTERN.test(token))) {
        return fallback;
    }

    let styleToken: string | null = null;
    const glyphTokens: string[] = [];
    for (const token of rawTokens) {
        const lower = token.toLowerCase();
        if (FA_FREE_STYLE_PREFIXES.has(lower)) {
            styleToken = lower;
        } else if (
            FA_PRO_STYLE_PREFIXES.has(lower) ||
            FA_COMPOUND_PRO_STYLE_PATTERN.test(lower) ||
            lower === 'fa'
        ) {
            styleToken = styleToken ?? 'fa-solid';
        } else if (lower.startsWith('fa-')) {
            glyphTokens.push(lower);
        }
    }

    if (glyphTokens.length === 0) {
        return fallback;
    }
    return `${styleToken ?? 'fa-solid'} ${glyphTokens.join(' ')}`;
}

/**
 * Resolves the Font Awesome Free icon class for a tray notification item using explicit
 * `IconClass` first, then structured `ResourceConfiguration` / `ResourceTypeName` / target
 * hints, then category/channel/kind semantics.
 */
export function ResolveTrayNotificationIcon(item: CompanionRecentItem): string {
    if (typeof item.IconClass === 'string' && item.IconClass.trim().length > 0) {
        return NormalizeTrayNotificationIconClass(item.IconClass, fallbackIconForItem(item));
    }

    const config = parseConfigObject(item.ResourceConfiguration);
    const configIcon = inferIconFromConfig(config);
    if (configIcon) {
        return configIcon;
    }

    const resourceIcon = inferIconFromResourceType(item.ResourceTypeName);
    if (resourceIcon) {
        return resourceIcon;
    }

    const targetIcon = inferIconFromDirectTargets(item);
    if (targetIcon) {
        return targetIcon;
    }

    const labelIcon = inferIconFromLabels(item.CategoryLabel, item.ChannelLabel);
    if (labelIcon) {
        return labelIcon;
    }

    return fallbackIconForItem(item);
}

/**
 * Builds compact metadata pills (priority, source/channel, category) matching Unified Inbox
 * notification rows while avoiding duplicate or overly noisy labels.
 */
export function ResolveTrayNotificationBadges(item: CompanionRecentItem): readonly TrayNotificationBadge[] {
    const badges: TrayNotificationBadge[] = [];
    const seenLabels = new Set<string>();
    const titleLower = item.Title.trim().toLowerCase();

    if (item.Priority === 'High') {
        badges.push({ Label: 'High', Tone: 'danger', IconClass: 'fa-solid fa-arrow-up' });
        seenLabels.add('high');
    }

    const source = readTrimmed(item.SourceLabel);
    if (source && !seenLabels.has(source.toLowerCase())) {
        badges.push({ Label: source, Tone: 'info' });
        seenLabels.add(source.toLowerCase());
    }

    const channel = readTrimmed(item.ChannelLabel);
    if (channel && !seenLabels.has(channel.toLowerCase()) && channel.toLowerCase() !== titleLower) {
        badges.push({ Label: channel, Tone: 'neutral' });
        seenLabels.add(channel.toLowerCase());
    }

    const category = readTrimmed(item.CategoryLabel);
    if (
        category &&
        badges.length < 3 &&
        !seenLabels.has(category.toLowerCase()) &&
        category.toLowerCase() !== titleLower
    ) {
        badges.push({ Label: category, Tone: 'neutral' });
        seenLabels.add(category.toLowerCase());
    }

    if (badges.length === 0 && item.EntityName && !seenLabels.has(item.EntityName.trim().toLowerCase())) {
        badges.push({ Label: item.EntityName.trim(), Tone: 'neutral' });
    }

    return badges;
}

/**
 * Strips basic HTML/Markdown markup, collapses whitespace, and truncates a tray notification
 * body snippet cleanly at a word boundary.
 */
export function FormatTrayNotificationPreview(
    rawText: string | null | undefined,
    maxLength: number = DEFAULT_TRAY_PREVIEW_MAX_CHARS
): string {
    if (typeof rawText !== 'string') {
        return '';
    }
    const stripped = rawText
        .replace(/<[^<>]*>/g, ' ')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[`*_~#>]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!stripped) {
        return '';
    }
    const effectiveLimit = Math.max(16, Math.floor(Number.isFinite(maxLength) ? maxLength : DEFAULT_TRAY_PREVIEW_MAX_CHARS));
    if (stripped.length <= effectiveLimit) {
        return stripped;
    }
    const slice = stripped.slice(0, effectiveLimit - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cutoff = lastSpace >= Math.floor(effectiveLimit * 0.6) ? slice.slice(0, lastSpace) : slice;
    return `${cutoff.trimEnd()}…`;
}

/**
 * Projects a {@link CompanionRecentItem} into a plain {@link JsonObject} for companion summary IPC
 * without dropping rich visual metadata (`IconClass`, `AccentColor`, `SourceLabel`, `CategoryLabel`,
 * `ChannelLabel`, `Priority`) or exact target routing fields (`ResourceConfiguration`, `ResourceTypeName`,
 * `TargetWebPath`, etc.).
 */
export function ProjectCompanionRecentNotification(item: CompanionRecentItem): JsonObject {
    return {
        Id: item.Id,
        Kind: item.Kind,
        Title: item.Title,
        ...(item.Subtitle ? { Subtitle: item.Subtitle } : {}),
        ...(item.EntityName ? { EntityName: item.EntityName } : {}),
        ...(item.RecordKey ? { RecordKey: item.RecordKey } : {}),
        ...(item.ConversationId ? { ConversationId: item.ConversationId } : {}),
        ...(item.MessageId ? { MessageId: item.MessageId } : {}),
        ...(item.DashboardId ? { DashboardId: item.DashboardId } : {}),
        ...(item.ApprovalId ? { ApprovalId: item.ApprovalId } : {}),
        ...(item.AppSlug ? { AppSlug: item.AppSlug } : {}),
        ...(item.InboxThreadKey ? { InboxThreadKey: item.InboxThreadKey } : {}),
        ...(item.DeepLinkUrl ? { DeepLinkUrl: item.DeepLinkUrl } : {}),
        ...(item.NotificationId ? { NotificationId: item.NotificationId } : {}),
        ...(typeof item.NeedsAction === 'boolean' ? { NeedsAction: item.NeedsAction } : {}),
        ...(item.Priority ? { Priority: item.Priority } : {}),
        ...(typeof item.IsUnread === 'boolean' ? { IsUnread: item.IsUnread } : {}),
        ...(item.CreatedAt ? { CreatedAt: item.CreatedAt } : {}),
        ...(item.InboxPath ? { InboxPath: item.InboxPath } : {}),
        ...(item.TargetWebPath ? { TargetWebPath: item.TargetWebPath } : {}),
        ...(item.IconClass ? { IconClass: item.IconClass } : {}),
        ...(item.AccentColor ? { AccentColor: item.AccentColor } : {}),
        ...(item.CategoryLabel ? { CategoryLabel: item.CategoryLabel } : {}),
        ...(item.SourceLabel ? { SourceLabel: item.SourceLabel } : {}),
        ...(item.ChannelLabel ? { ChannelLabel: item.ChannelLabel } : {}),
        ...(item.ResourceTypeId ? { ResourceTypeId: item.ResourceTypeId } : {}),
        ...(item.ResourceTypeName ? { ResourceTypeName: item.ResourceTypeName } : {}),
        ...(item.ResourceRecordId ? { ResourceRecordId: item.ResourceRecordId } : {}),
        ...(item.ResourceConfiguration ? { ResourceConfiguration: item.ResourceConfiguration } : {}),
    };
}

/**
 * Resolves the exact {@link QuickSummonSubmitPayload} for clicking a notification item in the
 * Electron Tray Popover so the main window focuses and navigates straight to the target resource
 * (Conversation + Message, Entity Record, Agent Request/Approval, Dashboard, View/Artifact/Query,
 * Routine, Meeting, App, or Inbox Thread) — falling back to Unified Inbox ONLY when no specific
 * resource target exists.
 */
export function ResolveTrayNotificationNavigation(item: CompanionRecentItem): QuickSummonSubmitPayload {
    const notificationId = readTrimmed(item.NotificationId) ?? (item.Kind === 'notification' ? readTrimmed(item.Id) : undefined);
    const config = parseConfigObject(item.ResourceConfiguration);

    // Check approval / agent-request targets BEFORE TargetWebPath so mapped agent-request
    // notifications carrying both ApprovalId and TargetWebPath always preserve ApprovalId
    // and invoke Explorer's OpenApprovalRequest handler (with AI -> Chat -> record fallbacks).
    const fromApproval = resolveApprovalOrAgentRequestTarget(item, config, notificationId);
    if (fromApproval) {
        return fromApproval;
    }

    const fromTargetWebPath = resolveFromTargetWebPath(item.TargetWebPath, notificationId);
    if (fromTargetWebPath) {
        return fromTargetWebPath;
    }

    const fromDeepLink = resolveFromDeepLinkUrl(item.DeepLinkUrl, notificationId);
    if (fromDeepLink) {
        return fromDeepLink;
    }

    // Check specialized resource handlers BEFORE generic entity record resolution so
    // Conversations, Agent Requests/Approvals, Dashboards, Artifacts, Meetings, User Views,
    // Queries, User Routines, and Inbox Threads are never intercepted as generic records.
    const fromConversation = resolveConversationTarget(item, config, notificationId);
    if (fromConversation) {
        return fromConversation;
    }

    const fromDashboard = resolveDashboardTarget(item, config, notificationId);
    if (fromDashboard) {
        return fromDashboard;
    }

    const fromSpecializedResource = resolveSpecializedResourceTarget(item, config, notificationId);
    if (fromSpecializedResource) {
        return fromSpecializedResource;
    }

    const fromInboxThread = resolveInboxThreadTarget(item, config, notificationId);
    if (fromInboxThread) {
        return fromInboxThread;
    }

    const fromRecord = resolveEntityRecordTarget(item, config, notificationId);
    if (fromRecord) {
        return fromRecord;
    }

    const fromFallbackConversation = resolveFallbackConversationTarget(config, notificationId);
    if (fromFallbackConversation) {
        return fromFallbackConversation;
    }

    const appSlug = readTrimmed(item.AppSlug);
    if (appSlug && appSlug.toLowerCase() !== 'inbox') {
        return {
            Route: 'explorer',
            AppSlug: appSlug,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    return buildInboxFallbackPayload(item.InboxPath, notificationId);
}

function resolveFromTargetWebPath(
    rawTargetWebPath: string | undefined,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const safePath = validateSafeRelativePath(rawTargetWebPath);
    if (!safePath || isGenericInboxNotificationFallbackPath(safePath)) {
        return null;
    }
    const agentRequestId = extractAgentRequestIdFromPath(safePath);
    if (agentRequestId) {
        return {
            Route: 'explorer',
            AppSlug: 'ai',
            ApprovalId: agentRequestId,
            WebPath: safePath,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }
    return {
        Route: 'explorer',
        WebPath: safePath,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function extractAgentRequestIdFromPath(path: string): string | undefined {
    try {
        const parsed = new URL(path, 'https://mj-local.invalid');
        const normalizedPath = decodeURIComponent(parsed.pathname).replace(/\/+$/, '').toLowerCase();
        if (normalizedPath !== '/app/ai/agent requests') {
            return undefined;
        }
        return readTrimmed(parsed.searchParams.get('requestId'));
    } catch {
        return undefined;
    }
}

function resolveFromDeepLinkUrl(
    rawDeepLink: string | undefined,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const trimmed = readTrimmed(rawDeepLink);
    if (!trimmed) {
        return null;
    }
    const parsed = ParseMjDeepLink(trimmed);
    if (!parsed) {
        return null;
    }
    switch (parsed.Kind) {
        case 'chat':
            return {
                Route: 'chat',
                ConversationId: parsed.ConversationId,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'dashboard':
            return {
                Route: 'dashboards',
                DashboardId: parsed.DashboardId,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'record':
            return {
                Route: 'explorer',
                EntityName: parsed.EntityName,
                RecordKey: parsed.RecordId,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'approval':
            return {
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: parsed.ApprovalId,
                WebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(parsed.ApprovalId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'notetaker':
            return {
                Route: 'explorer',
                EntityName: 'MJ: Notetaker Sessions',
                RecordKey: parsed.SessionId,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'app':
            if (parsed.AppSlug.toLowerCase() === 'inbox') {
                return null;
            }
            return {
                Route: 'explorer',
                AppSlug: parsed.AppSlug,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'inbox':
            if (parsed.ThreadKey) {
                return buildInboxThreadPayload(parsed.ThreadKey, undefined, notificationId);
            }
            return null;
        case 'open':
            if (isGenericInboxNotificationFallbackPath(parsed.WebPath)) {
                return null;
            }
            return {
                Route: 'explorer',
                WebPath: parsed.WebPath,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        case 'auth':
            return null;
    }
}

function resolveConversationTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const typeKey = (readConfigString(config, 'type') ?? '').toLowerCase();
    const rtKey = (readTrimmed(item.ResourceTypeName) ?? readConfigString(config, 'ResourceTypeName') ?? '').toLowerCase();
    const isConversationType = typeKey === 'conversation' || rtKey === 'conversations' || rtKey === 'conversation';
    const isUserRoutine = typeKey === 'userroutine';

    const directConversationId = readTrimmed(item.ConversationId);
    const configConversationId = readConfigString(config, 'conversationId', 'ConversationID');
    const fallbackRecordId = isConversationType ? (readTrimmed(item.ResourceRecordId) ?? readTrimmed(item.RecordKey)) : undefined;

    const conversationId = directConversationId ?? (isConversationType || isUserRoutine ? configConversationId : undefined) ?? fallbackRecordId;
    if (!conversationId) {
        return null;
    }
    const messageId =
        readTrimmed(item.MessageId) ??
        readConfigString(config, 'messageId', 'ConversationDetailID', 'conversationDetailId');

    return {
        Route: 'chat',
        ConversationId: conversationId,
        ...(messageId ? { MessageId: messageId } : {}),
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function resolveApprovalOrAgentRequestTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const typeKey = (readConfigString(config, 'type') ?? '').toLowerCase();
    if (typeKey === 'agent-request') {
        const requestId =
            readConfigString(config, 'requestId', 'RequestID', 'AgentRequestID', 'ResourceRecordID') ??
            readTrimmed(item.ApprovalId) ??
            readTrimmed(item.ResourceRecordId) ??
            readTrimmed(item.RecordKey);
        if (requestId) {
            return {
                Route: 'explorer',
                AppSlug: 'ai',
                ApprovalId: requestId,
                WebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(requestId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }
    const approvalId =
        readTrimmed(item.ApprovalId) ??
        (item.Kind === 'approval' ? (readTrimmed(item.ResourceRecordId) ?? readTrimmed(item.RecordKey)) : undefined);
    if (!approvalId) {
        return null;
    }
    return {
        Route: 'explorer',
        AppSlug: 'ai',
        ApprovalId: approvalId,
        WebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(approvalId)}`,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function resolveDashboardTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const rtKey = (readTrimmed(item.ResourceTypeName) ?? readConfigString(config, 'ResourceTypeName') ?? '').toLowerCase();
    const isDashboardType = rtKey === 'dashboards' || rtKey === 'dashboard';
    const dashboardId =
        readTrimmed(item.DashboardId) ??
        readConfigString(config, 'DashboardID', 'dashboardId') ??
        (isDashboardType ? (readTrimmed(item.ResourceRecordId) ?? readTrimmed(item.RecordKey)) : undefined);
    if (!dashboardId) {
        return null;
    }
    return {
        Route: 'dashboards',
        DashboardId: dashboardId,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function resolveEntityRecordTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const typeKey = (readConfigString(config, 'type') ?? '').toLowerCase();
    const rtKey = (readTrimmed(item.ResourceTypeName) ?? readConfigString(config, 'ResourceTypeName') ?? '').toLowerCase();
    const recordId =
        readTrimmed(item.RecordKey) ??
        readTrimmed(item.ResourceRecordId) ??
        readConfigString(config, 'ResourceRecordID', 'RecordID', 'recordId');

    const rawEntityName = readTrimmed(item.EntityName);
    let entityName =
        rawEntityName && rawEntityName.toLowerCase() !== 'records' && rawEntityName.toLowerCase() !== 'record'
            ? rawEntityName
            : undefined;
    let resolvedRecordId = recordId;

    if (!entityName) {
        const linkedEntity = readConfigString(config, 'linkedEntityName', 'LinkedEntityName');
        const linkedRecord = readConfigString(config, 'linkedRecordId', 'LinkedRecordID');
        if (linkedEntity && linkedRecord) {
            entityName = linkedEntity;
            resolvedRecordId = linkedRecord;
        }
    }
    if (!entityName) {
        entityName = readConfigString(config, 'Entity', 'EntityName', 'entityName', 'entity');
    }
    if (!entityName && typeKey === 'scheduledjob') {
        const runId = readConfigString(config, 'scheduledJobRunId', 'ScheduledJobRunID') ?? recordId;
        if (runId) {
            entityName = 'MJ: Scheduled Job Runs';
            resolvedRecordId = runId;
        } else {
            const jobId = readConfigString(config, 'scheduledJobId', 'ScheduledJobID');
            if (jobId) {
                entityName = 'MJ: Scheduled Jobs';
                resolvedRecordId = jobId;
            }
        }
    }
    if (!entityName && resolvedRecordId) {
        entityName = mapWellKnownResourceTypeToEntity(rtKey);
    }

    if (!entityName || !resolvedRecordId) {
        return null;
    }

    const anchorParams = extractCommentAnchorQueryParams(config);
    if (anchorParams.length > 0) {
        const query = new URLSearchParams(anchorParams).toString();
        return {
            Route: 'explorer',
            EntityName: entityName,
            RecordKey: resolvedRecordId,
            WebPath: `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(resolvedRecordId)}?${query}`,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    return {
        Route: 'explorer',
        EntityName: entityName,
        RecordKey: resolvedRecordId,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function resolveSpecializedResourceTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const typeKey = (readConfigString(config, 'type') ?? '').toLowerCase();
    const rtKey = (readTrimmed(item.ResourceTypeName) ?? readConfigString(config, 'ResourceTypeName') ?? '').toLowerCase();
    const entityKey = (readTrimmed(item.EntityName) ?? readConfigString(config, 'Entity', 'EntityName', 'entityName', 'entity') ?? '').toLowerCase();
    const categoryKey = (readTrimmed(item.CategoryLabel) ?? '').toLowerCase();
    const recordId =
        readTrimmed(item.ResourceRecordId) ??
        readTrimmed(item.RecordKey) ??
        readConfigString(config, 'ResourceRecordID', 'RecordID', 'recordId');

    if (
        rtKey === 'artifacts' ||
        rtKey === 'artifact' ||
        entityKey === 'mj: artifacts' ||
        entityKey === 'artifacts' ||
        entityKey === 'artifact'
    ) {
        const artifactId = readConfigString(config, 'artifactId', 'ArtifactID') ?? recordId;
        if (artifactId) {
            const anchorParams = extractCommentAnchorQueryParams(config);
            const suffix = anchorParams.length > 0 ? `?${new URLSearchParams(anchorParams).toString()}` : '';
            return {
                Route: 'explorer',
                WebPath: `/resource/artifact/${encodeURIComponent(artifactId)}${suffix}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (typeKey === 'meet-room') {
        const room = readConfigString(config, 'room');
        const suffix = room ? `?room=${encodeURIComponent(room)}` : '';
        return {
            Route: 'explorer',
            AppSlug: 'meet',
            WebPath: `/app/Meet/Live%20Room${suffix}`,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    if (
        typeKey === 'meeting' ||
        typeKey === 'meeting-invitation' ||
        rtKey === 'meetings' ||
        rtKey === 'meeting' ||
        rtKey === 'mj: meetings' ||
        entityKey === 'mj: meetings' ||
        entityKey === 'meetings' ||
        entityKey === 'meeting' ||
        categoryKey === 'meeting invitation'
    ) {
        const meetingId = readConfigString(config, 'meetingId', 'MeetingID') ?? recordId;
        const suffix = meetingId ? `?meetingId=${encodeURIComponent(meetingId)}` : '';
        return {
            Route: 'explorer',
            AppSlug: 'meet',
            WebPath: `/app/Meet/Meetings${suffix}`,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    if (
        typeKey === 'user-view' ||
        rtKey === 'user views' ||
        rtKey === 'mj: user views' ||
        rtKey === 'views' ||
        entityKey === 'mj: user views' ||
        entityKey === 'user views'
    ) {
        const viewId = readConfigString(config, 'viewId', 'ViewID') ?? recordId;
        if (viewId) {
            return {
                Route: 'explorer',
                WebPath: `/resource/view/${encodeURIComponent(viewId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (rtKey === 'queries' || rtKey === 'query' || entityKey === 'mj: queries' || entityKey === 'queries') {
        const queryId = readConfigString(config, 'queryId', 'QueryID') ?? recordId;
        if (queryId) {
            return {
                Route: 'explorer',
                WebPath: `/resource/query/${encodeURIComponent(queryId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (
        typeKey === 'userroutine' ||
        rtKey === 'user routines' ||
        rtKey === 'mj: user routines' ||
        entityKey === 'mj: user routines'
    ) {
        const routineId = readConfigString(config, 'routineId', 'RoutineID') ?? recordId;
        if (routineId) {
            return {
                Route: 'explorer',
                AppSlug: 'routines',
                WebPath: `/app/Routines/My%20Routines?routine=${encodeURIComponent(routineId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (
        rtKey === 'inbox threads' ||
        rtKey === 'mj: inbox threads' ||
        entityKey === 'mj: inbox threads' ||
        entityKey === 'inbox threads'
    ) {
        const threadId = readTrimmed(item.InboxThreadKey) ?? readConfigString(config, 'threadId', 'ThreadID') ?? recordId;
        if (threadId) {
            const messageId = readTrimmed(item.MessageId) ?? readConfigString(config, 'messageId', 'MessageID');
            return buildInboxThreadPayload(threadId, messageId, notificationId);
        }
    }

    return null;
}

function resolveInboxThreadTarget(
    item: CompanionRecentItem,
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const threadKey = readTrimmed(item.InboxThreadKey) ?? readConfigString(config, 'threadId', 'ThreadID');
    if (!threadKey) {
        return null;
    }
    const messageId = readTrimmed(item.MessageId) ?? readConfigString(config, 'messageId', 'MessageID');
    return buildInboxThreadPayload(threadKey, messageId, notificationId);
}

function buildInboxThreadPayload(
    threadId: string,
    messageId: string | undefined,
    notificationId: string | undefined
): QuickSummonSubmitPayload {
    const params = new URLSearchParams();
    params.set('thread', threadId);
    if (messageId) {
        params.set('message', messageId);
    }
    return {
        Route: 'explorer',
        AppSlug: 'inbox',
        InboxThreadKey: threadId,
        ...(messageId ? { MessageId: messageId } : {}),
        WebPath: `/app/inbox?${params.toString()}`,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function resolveFallbackConversationTarget(
    config: Record<string, unknown>,
    notificationId: string | undefined
): QuickSummonSubmitPayload | null {
    const fallbackConversationId = readConfigString(config, 'conversationId', 'ConversationID');
    if (!fallbackConversationId) {
        return null;
    }
    const messageId = readConfigString(config, 'messageId', 'ConversationDetailID', 'conversationDetailId');
    return {
        Route: 'chat',
        ConversationId: fallbackConversationId,
        ...(messageId ? { MessageId: messageId } : {}),
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
}

function buildInboxFallbackPayload(
    rawInboxPath: string | undefined,
    notificationId: string | undefined
): QuickSummonSubmitPayload {
    const safeInboxPath = validateSafeRelativePath(rawInboxPath);
    if (safeInboxPath) {
        return {
            Route: 'explorer',
            AppSlug: 'inbox',
            WebPath: safeInboxPath,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }
    if (notificationId) {
        return {
            Route: 'explorer',
            AppSlug: 'inbox',
            NotificationId: notificationId,
            WebPath: `/app/inbox?notification=${encodeURIComponent(notificationId)}`,
        };
    }
    return {
        Route: 'explorer',
        AppSlug: 'inbox',
        WebPath: '/app/inbox',
    };
}

function mapWellKnownResourceTypeToEntity(rtKey: string): string | undefined {
    switch (rtKey) {
        case 'projects':
        case 'project':
            return 'MJ: Projects';
        case 'space':
        case 'spaces':
            return 'MJ_BizApps_Collaboration: Spaces';
        default:
            return undefined;
    }
}

function inferIconFromConfig(config: Record<string, unknown>): string | null {
    const typeKey = (readConfigString(config, 'type') ?? '').toLowerCase();
    switch (typeKey) {
        case 'conversation':
            return 'fa-solid fa-comments';
        case 'agent-request':
            return 'fa-solid fa-robot';
        case 'userroutine':
            return 'fa-solid fa-clock';
        case 'meet-room':
        case 'meeting':
        case 'meeting-invitation':
            return 'fa-solid fa-video';
        case 'handoff-offer':
            return 'fa-solid fa-headset';
        case 'tour':
            return 'fa-solid fa-compass';
        case 'user-view':
            return 'fa-solid fa-table-list';
        case 'scheduledjob':
            return 'fa-solid fa-gears';
        default:
            return null;
    }
}

function inferIconFromResourceType(rawResourceType: string | undefined): string | null {
    const key = (readTrimmed(rawResourceType) ?? '').toLowerCase();
    switch (key) {
        case 'conversations':
        case 'conversation':
            return 'fa-solid fa-comments';
        case 'records':
        case 'record':
            return 'fa-solid fa-file-lines';
        case 'dashboards':
        case 'dashboard':
            return 'fa-solid fa-table-columns';
        case 'user views':
        case 'mj: user views':
        case 'views':
            return 'fa-solid fa-table-list';
        case 'artifacts':
        case 'artifact':
            return 'fa-solid fa-wand-magic-sparkles';
        case 'queries':
        case 'query':
            return 'fa-solid fa-database';
        case 'projects':
        case 'project':
            return 'fa-solid fa-folder-open';
        case 'meetings':
        case 'meeting':
        case 'mj: meetings':
            return 'fa-solid fa-video';
        default:
            return null;
    }
}

function inferIconFromDirectTargets(item: CompanionRecentItem): string | null {
    if (item.ApprovalId || item.Kind === 'approval') {
        return 'fa-solid fa-check-double';
    }
    if (item.ConversationId) {
        return 'fa-solid fa-comments';
    }
    if (item.DashboardId) {
        return 'fa-solid fa-table-columns';
    }
    if (item.InboxThreadKey || item.Kind === 'thread') {
        return 'fa-solid fa-envelope-open-text';
    }
    if (item.EntityName || item.Kind === 'record') {
        return 'fa-solid fa-file-lines';
    }
    return null;
}

function inferIconFromLabels(categoryLabel?: string, channelLabel?: string): string | null {
    const combined = `${categoryLabel ?? ''} ${channelLabel ?? ''}`.trim().toLowerCase();
    if (!combined) {
        return null;
    }
    if (combined.includes('approval') || combined.includes('request')) {
        return 'fa-solid fa-check-double';
    }
    if (combined.includes('share')) {
        return 'fa-solid fa-share-nodes';
    }
    if (combined.includes('mention')) {
        return 'fa-solid fa-at';
    }
    if (combined.includes('meeting') || combined.includes('call') || combined.includes('meet')) {
        return 'fa-solid fa-video';
    }
    if (combined.includes('agent') || combined.includes('ai')) {
        return 'fa-solid fa-robot';
    }
    if (combined.includes('routine') || combined.includes('schedule')) {
        return 'fa-solid fa-clock';
    }
    if (combined.includes('chat') || combined.includes('message') || combined.includes('comment')) {
        return 'fa-solid fa-comments';
    }
    return null;
}

function fallbackIconForItem(item: CompanionRecentItem): string {
    if (item.Kind === 'approval') {
        return 'fa-solid fa-check-double';
    }
    if (item.NeedsAction === true) {
        return 'fa-solid fa-circle-exclamation';
    }
    return 'fa-solid fa-bell';
}

function parseConfigObject(raw: string | undefined): Record<string, unknown> {
    if (typeof raw !== 'string' || !raw.trim()) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return {};
    } catch {
        return {};
    }
}

function readConfigString(config: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const key of keys) {
        const value = config[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

function extractCommentAnchorQueryParams(config: Record<string, unknown>): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const entry of COMMENT_ANCHOR_KEYS) {
        const value = readConfigString(config, ...entry.Keys);
        if (value) {
            out.push([entry.Param, value]);
        }
    }
    return out;
}

function readTrimmed(value: string | null | undefined): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function validateSafeRelativePath(rawPath: string | undefined): string | null {
    const trimmed = readTrimmed(rawPath);
    if (!trimmed) {
        return null;
    }
    try {
        return ValidateTearOffRelativePath(trimmed);
    } catch {
        return null;
    }
}

function isGenericInboxNotificationFallbackPath(path: string): boolean {
    try {
        const parsed = new URL(path, 'https://mj-local.invalid');
        if (parsed.pathname.replace(/\/+$/, '').toLowerCase() !== '/app/inbox') {
            return false;
        }
        return !parsed.searchParams.has('thread') && !parsed.searchParams.has('message');
    } catch {
        const lower = path.toLowerCase();
        return lower === '/app/inbox' || (lower.startsWith('/app/inbox?') && !lower.includes('thread=') && !lower.includes('message='));
    }
}
