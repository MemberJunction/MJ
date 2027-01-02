/**
 * @fileoverview Pure formatting (icons, accent colors, source/category badges, body previews)
 * and exact target-resource deep-link routing helpers for the Electron Tray Popover.
 *
 * Aligns tray notification richness and click-routing with MJ Explorer's Unified Inbox
 * (`@memberjunction/notifications-core`) and `MJNotificationService` / `NavigationService`
 * contracts while keeping zero Angular or DOM runtime dependencies.
 */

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
        .replace(/<[^>]*>/g, ' ')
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
 * Resolves the exact {@link QuickSummonSubmitPayload} for clicking a notification item in the
 * Electron Tray Popover so the main window focuses and navigates straight to the target resource
 * (Conversation + Message, Entity Record, Agent Request/Approval, Dashboard, View/Artifact/Query,
 * Routine, Meeting, App, or Inbox Thread) — falling back to Unified Inbox ONLY when no specific
 * resource target exists.
 */
export function ResolveTrayNotificationNavigation(item: CompanionRecentItem): QuickSummonSubmitPayload {
    const notificationId = readTrimmed(item.NotificationId) ?? (item.Kind === 'notification' ? readTrimmed(item.Id) : undefined);

    const fromTargetWebPath = resolveFromTargetWebPath(item.TargetWebPath, notificationId);
    if (fromTargetWebPath) {
        return fromTargetWebPath;
    }

    const fromDeepLink = resolveFromDeepLinkUrl(item.DeepLinkUrl, notificationId);
    if (fromDeepLink) {
        return fromDeepLink;
    }

    const config = parseConfigObject(item.ResourceConfiguration);

    const fromConversation = resolveConversationTarget(item, config, notificationId);
    if (fromConversation) {
        return fromConversation;
    }

    const fromApproval = resolveApprovalOrAgentRequestTarget(item, config, notificationId);
    if (fromApproval) {
        return fromApproval;
    }

    const fromDashboard = resolveDashboardTarget(item, config, notificationId);
    if (fromDashboard) {
        return fromDashboard;
    }

    const fromRecord = resolveEntityRecordTarget(item, config, notificationId);
    if (fromRecord) {
        return fromRecord;
    }

    const fromSpecializedResource = resolveSpecializedResourceTarget(item, config, notificationId);
    if (fromSpecializedResource) {
        return fromSpecializedResource;
    }

    const inboxThreadKey = readTrimmed(item.InboxThreadKey);
    if (inboxThreadKey) {
        return {
            Route: 'explorer',
            AppSlug: 'inbox',
            InboxThreadKey: inboxThreadKey,
            WebPath: `/app/inbox/${encodeURIComponent(inboxThreadKey)}`,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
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
    return {
        Route: 'explorer',
        WebPath: safePath,
        ...(notificationId ? { NotificationId: notificationId } : {}),
    };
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
                ApprovalId: parsed.ApprovalId,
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
                return {
                    Route: 'explorer',
                    AppSlug: 'inbox',
                    InboxThreadKey: parsed.ThreadKey,
                    WebPath: `/app/inbox/${encodeURIComponent(parsed.ThreadKey)}`,
                    ...(notificationId ? { NotificationId: notificationId } : {}),
                };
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
        ApprovalId: approvalId,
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

    let entityName = readTrimmed(item.EntityName);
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
    const recordId =
        readTrimmed(item.ResourceRecordId) ??
        readTrimmed(item.RecordKey) ??
        readConfigString(config, 'ResourceRecordID', 'RecordID', 'recordId');

    if (typeKey === 'user-view' || rtKey === 'user views' || rtKey === 'mj: user views' || rtKey === 'views') {
        const viewId = readConfigString(config, 'viewId', 'ViewID') ?? recordId;
        if (viewId) {
            return {
                Route: 'explorer',
                WebPath: `/resource/view/${encodeURIComponent(viewId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (rtKey === 'artifacts' || rtKey === 'artifact') {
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

    if (rtKey === 'queries' || rtKey === 'query') {
        const queryId = readConfigString(config, 'queryId', 'QueryID') ?? recordId;
        if (queryId) {
            return {
                Route: 'explorer',
                WebPath: `/resource/query/${encodeURIComponent(queryId)}`,
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
    }

    if (typeKey === 'userroutine') {
        const routineId = readConfigString(config, 'routineId', 'RoutineID');
        if (routineId) {
            return {
                Route: 'explorer',
                AppSlug: 'routines',
                WebPath: `/app/Routines/My%20Routines?routine=${encodeURIComponent(routineId)}`,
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

    if (typeKey === 'meeting' || typeKey === 'meeting-invitation') {
        const meetingId = readConfigString(config, 'meetingId', 'MeetingID') ?? recordId;
        const suffix = meetingId ? `?meeting=${encodeURIComponent(meetingId)}` : '';
        return {
            Route: 'explorer',
            AppSlug: 'meet',
            WebPath: `/app/Meet/Meetings${suffix}`,
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    const fallbackConversationId = readConfigString(config, 'conversationId', 'ConversationID');
    if (fallbackConversationId) {
        const messageId = readConfigString(config, 'messageId', 'ConversationDetailID', 'conversationDetailId');
        return {
            Route: 'chat',
            ConversationId: fallbackConversationId,
            ...(messageId ? { MessageId: messageId } : {}),
            ...(notificationId ? { NotificationId: notificationId } : {}),
        };
    }

    return null;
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
        case 'mj: meetings':
        case 'meetings':
        case 'meeting':
            return 'MJ: Meetings';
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
    const lower = path.toLowerCase();
    return lower === '/app/inbox' || lower.startsWith('/app/inbox?');
}
