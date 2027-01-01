import type {
  NotificationFeedRecord,
  NotificationNavigationIntent,
  PrimaryNotificationNavigationTarget,
} from './types.js';

/** Well-known Application ID for Unified Inbox (`metadata/applications/.inbox-application.json`). */
export const INBOX_APPLICATION_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

/** Parsed query parameters from a deep link targeting the Unified Inbox. */
export interface ParsedNotificationDeepLink {
  NotificationID: string | null;
  View: string | null;
  ThreadID: string | null;
}

/** Parsed payload from a Share notification's `ResourceConfiguration`. */
export interface ParsedShareConfig {
  DomainName: string;
  ResourceTypeName: string | null;
  ResourceRecordID: string | null;
  EntityName: string | null;
  PermissionLevel: string | null;
  GrantorName: string | null;
  ResourceName: string | null;
  TargetUrl: string | null;
}

/** Parsed payload from an Agent Request notification's `ResourceConfiguration`. */
export interface ParsedAgentRequestConfig {
  RequestID: string | null;
  AgentID: string | null;
  AgentName: string | null;
  ConversationID: string | null;
  OriginatingAgentRunID: string | null;
}

/** Parsed payload from a User Routine notification's `ResourceConfiguration`. */
export interface ParsedRoutineConfig {
  RoutineID: string | null;
  RunID: string | null;
  ConversationID: string | null;
}

/** Parsed payload from a Tour notification's `ResourceConfiguration`. */
export interface ParsedTourConfig {
  TourKey: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_HEX_COLOR_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_ICON_TOKEN_PATTERN = /^[a-z0-9-]+$/i;
const FA_FREE_STYLE_PREFIXES = new Set(['fa-solid', 'fa-regular', 'fa-brands', 'fas', 'far', 'fab']);
const FA_PRO_STYLE_PREFIXES = new Set(['fa-light', 'fa-thin', 'fa-duotone', 'fa-sharp', 'fal', 'fat', 'fad']);
const FA_COMPOUND_PRO_STYLE_PATTERN = /^fa-(?:sharp|duotone|light|thin)(?:-(?:solid|regular|light|thin|duotone))+$/i;

/**
 * Validates and normalizes a notification type hex color (`#RGB` or `#RRGGBB`).
 * Returns `null` when absent or invalid so callers fall back cleanly to design tokens.
 */
export function SanitizeNotificationHexColor(rawColor: string | null | undefined): string | null {
  if (!rawColor || typeof rawColor !== 'string') {
    return null;
  }
  const trimmed = rawColor.trim();
  return SAFE_HEX_COLOR_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Normalizes a Font Awesome icon class for Font Awesome Free rendering:
 * - Rejects unsafe characters outside `[a-z0-9 -]`.
 * - Replaces Pro-only style prefixes (`fa-light`, `fa-thin`, `fa-duotone`, `fa-sharp`,
 *   compound `fa-sharp-duotone-solid`, etc.) with `fa-solid`.
 * - Prepends `fa-solid` when a bare glyph (`fa-bell`) omits its style prefix.
 * - Falls back to `fa-solid fa-bell` when empty or containing no valid `fa-*` glyph token.
 */
export function NormalizeNotificationIconClass(
  rawIcon: string | null | undefined,
  fallback = 'fa-solid fa-bell',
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
    } else if (FA_PRO_STYLE_PREFIXES.has(lower) || FA_COMPOUND_PRO_STYLE_PATTERN.test(lower) || lower === 'fa') {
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

/** Builds the canonical in-app relative path for opening a specific notification inside Unified Inbox. */
export function BuildNotificationInboxPath(notificationId: string): string {
  return `/app/inbox?notification=${encodeURIComponent(notificationId.trim())}`;
}

/** Builds the canonical in-app relative path for opening the Notifications view inside Unified Inbox. */
export function BuildNotificationsViewPath(): string {
  return '/app/inbox?view=notifications';
}

/**
 * Parses `?notification=`, `?view=`, and `?thread=` query parameters from a full URL,
 * relative URL, or query string (works identically across Web, Desktop Electron, and Mobile).
 */
export function ParseNotificationDeepLink(rawUrlOrSearch: string): ParsedNotificationDeepLink {
  if (!rawUrlOrSearch || !rawUrlOrSearch.trim()) {
    return { NotificationID: null, View: null, ThreadID: null };
  }
  const trimmed = rawUrlOrSearch.trim();
  let search = '';
  const qIndex = trimmed.indexOf('?');
  if (qIndex >= 0) {
    const hashIdx = trimmed.indexOf('#', qIndex);
    search = hashIdx >= 0 ? trimmed.slice(qIndex + 1, hashIdx) : trimmed.slice(qIndex + 1);
  } else if (!trimmed.includes('/') && trimmed.includes('=')) {
    search = trimmed;
  }
  const params = new URLSearchParams(search);
  const rawNotification = params.get('notification')?.trim() ?? '';
  const rawView = params.get('view')?.trim() ?? '';
  const rawThread = params.get('thread')?.trim() ?? '';

  return {
    NotificationID: rawNotification.length > 0 && UUID_PATTERN.test(rawNotification) ? rawNotification : null,
    View: rawView.length > 0 ? rawView : null,
    ThreadID: rawThread.length > 0 ? rawThread : null,
  };
}

/**
 * Validates that a post-login return URL is strictly a safe same-origin relative path
 * (must begin with a single `/`, never `//`, never carry a scheme or backslashes).
 * Prevents open-redirect vulnerabilities across OAuth login round-trips.
 */
export function ValidateSafeReturnUrl(candidate: string | null | undefined): string | null {
  if (!candidate || typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }
  // Reject control characters (including tab, which browsers strip during URL parsing) and any backslash.
  if (/[\r\n\t\0]/.test(trimmed) || trimmed.includes('\\')) {
    return null;
  }
  // Reject any scheme before the first query/hash delimiter and block OAuth callback loops.
  const pathOnly = trimmed.split(/[?#]/)[0] ?? '';
  if (pathOnly.includes(':')) {
    return null;
  }
  if (pathOnly.startsWith('/oauth/callback') || pathOnly.startsWith('/auth/callback')) {
    return null;
  }
  return trimmed;
}

/** Safely parses `ResourceConfiguration` JSON into a plain key-value record. */
export function ParseNotificationConfigJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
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

function readStr(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

export function ParseShareConfig(rawConfig: string | null | undefined, fallbackRecordId?: string | null): ParsedShareConfig {
  const cfg = ParseNotificationConfigJson(rawConfig);
  return {
    DomainName: readStr(cfg, 'DomainName', 'domainName', 'ResourceTypeLabel') ?? 'Resource',
    ResourceTypeName: readStr(cfg, 'ResourceTypeName', 'resourceTypeName'),
    ResourceRecordID: readStr(cfg, 'ResourceRecordID', 'resourceRecordId', 'RecordID', 'recordId') ?? fallbackRecordId ?? null,
    EntityName: readStr(cfg, 'Entity', 'EntityName', 'entityName', 'entity'),
    PermissionLevel: readStr(cfg, 'PermissionLevel', 'permissionLevel', 'ActionsSummary'),
    GrantorName: readStr(cfg, 'GrantorName', 'grantorName'),
    ResourceName: readStr(cfg, 'ResourceName', 'resourceName'),
    TargetUrl: readStr(cfg, 'ResourceUrl', 'resourceUrl', 'URL', 'url'),
  };
}

export function ParseAgentRequestConfig(
  rawConfig: string | null | undefined,
  fallbackRecordId?: string | null,
): ParsedAgentRequestConfig {
  const cfg = ParseNotificationConfigJson(rawConfig);
  return {
    RequestID: readStr(cfg, 'requestId', 'RequestID', 'AgentRequestID', 'ResourceRecordID') ?? fallbackRecordId ?? null,
    AgentID: readStr(cfg, 'agentId', 'AgentID'),
    AgentName: readStr(cfg, 'agentName', 'AgentName'),
    ConversationID: readStr(cfg, 'conversationId', 'ConversationID'),
    OriginatingAgentRunID: readStr(cfg, 'originatingAgentRunId', 'OriginatingAgentRunID', 'agentRunId'),
  };
}

export function ParseRoutineConfig(rawConfig: string | null | undefined): ParsedRoutineConfig {
  const cfg = ParseNotificationConfigJson(rawConfig);
  return {
    RoutineID: readStr(cfg, 'routineId', 'RoutineID'),
    RunID: readStr(cfg, 'runId', 'RunID'),
    ConversationID: readStr(cfg, 'conversationId', 'ConversationID'),
  };
}

export function ParseTourConfig(rawConfig: string | null | undefined): ParsedTourConfig {
  const cfg = ParseNotificationConfigJson(rawConfig);
  return {
    TourKey: readStr(cfg, 'tourKey', 'TourKey'),
  };
}

/**
 * Resolves a declarative {@link NotificationNavigationIntent} from a notification's
 * `ResourceConfiguration` and resource columns so any host surface (Explorer, React, Mobile)
 * can navigate without coupling notification logic to Angular Router.
 */
export function BuildNavigationIntentFromConfig(
  rawConfig: string | null | undefined,
  resourceTypeName?: string | null,
  resourceRecordId?: string | null,
): NotificationNavigationIntent | null {
  const cfg = ParseNotificationConfigJson(rawConfig);
  const typeKey = (readStr(cfg, 'type') ?? '').toLowerCase();
  const rtKey = (resourceTypeName ?? readStr(cfg, 'ResourceTypeName', 'DomainName') ?? '').toLowerCase();
  const recordId = resourceRecordId?.trim() || readStr(cfg, 'ResourceRecordID', 'RecordID', 'recordId');

  const tourKey = readStr(cfg, 'tourKey', 'TourKey');
  if (typeKey === 'tour' && tourKey) {
    return { Kind: 'tour', TourKey: tourKey };
  }

  const conversationId = readStr(cfg, 'conversationId', 'ConversationID');
  if (typeKey === 'conversation' || rtKey === 'conversations' || rtKey === 'conversation') {
    const targetConvId = conversationId ?? recordId;
    if (targetConvId) {
      return {
        Kind: 'conversation',
        ConversationID: targetConvId,
        MessageID: readStr(cfg, 'messageId', 'ConversationDetailID') ?? undefined,
        ArtifactID: readStr(cfg, 'artifactId', 'ArtifactID') ?? undefined,
      };
    }
  }

  if (rtKey === 'dashboards' || rtKey === 'dashboard' || readStr(cfg, 'DashboardID', 'dashboardId')) {
    const dashboardId = readStr(cfg, 'DashboardID', 'dashboardId') ?? recordId;
    if (dashboardId) {
      return { Kind: 'dashboard', DashboardID: dashboardId };
    }
  }

  if (rtKey === 'user views' || rtKey === 'mj: user views' || rtKey === 'views' || readStr(cfg, 'ViewID', 'viewId')) {
    const viewId = readStr(cfg, 'ViewID', 'viewId') ?? recordId;
    if (viewId) {
      return { Kind: 'view', ViewID: viewId };
    }
  }

  if (rtKey === 'queries' || readStr(cfg, 'QueryID', 'queryId')) {
    const queryId = readStr(cfg, 'QueryID', 'queryId') ?? recordId;
    if (queryId) {
      return { Kind: 'query', QueryID: queryId };
    }
  }

  if (rtKey === 'projects' || rtKey === 'project') {
    if (recordId) {
      return { Kind: 'record', EntityName: 'MJ: Projects', RecordID: recordId };
    }
  }

  if (rtKey === 'artifacts' || rtKey === 'artifact') {
    if (recordId) {
      return { Kind: 'record', EntityName: 'MJ: Artifacts', RecordID: recordId };
    }
  }

  if (rtKey === 'mj: meetings' || rtKey === 'meetings' || rtKey === 'meeting') {
    if (recordId) {
      return { Kind: 'record', EntityName: 'MJ: Meetings', RecordID: recordId };
    }
  }

  if (rtKey === 'space' || rtKey === 'spaces') {
    if (recordId) {
      return { Kind: 'record', EntityName: 'MJ_BizApps_Collaboration: Spaces', RecordID: recordId };
    }
  }

  if (typeKey === 'scheduledjob') {
    const scheduledJobRunId = readStr(cfg, 'scheduledJobRunId', 'ScheduledJobRunID') ?? recordId;
    if (scheduledJobRunId) {
      return { Kind: 'record', EntityName: 'MJ: Scheduled Job Runs', RecordID: scheduledJobRunId };
    }
    const scheduledJobId = readStr(cfg, 'scheduledJobId', 'ScheduledJobID');
    if (scheduledJobId) {
      return { Kind: 'record', EntityName: 'MJ: Scheduled Jobs', RecordID: scheduledJobId };
    }
  }

  const linkedEntityName = readStr(cfg, 'linkedEntityName', 'LinkedEntityName');
  const linkedRecordId = readStr(cfg, 'linkedRecordId', 'LinkedRecordID');
  if (linkedEntityName && linkedRecordId) {
    return { Kind: 'record', EntityName: linkedEntityName, RecordID: linkedRecordId };
  }

  const entityName = readStr(cfg, 'Entity', 'EntityName', 'entityName', 'entity');
  if (entityName && recordId) {
    return { Kind: 'record', EntityName: entityName, RecordID: recordId };
  }

  if (conversationId) {
    return {
      Kind: 'conversation',
      ConversationID: conversationId,
      MessageID: readStr(cfg, 'messageId', 'ConversationDetailID') ?? undefined,
      ArtifactID: readStr(cfg, 'artifactId', 'ArtifactID') ?? undefined,
    };
  }

  const appName = readStr(cfg, 'AppName', 'appName');
  const appId = readStr(cfg, 'AppID', 'appId');
  if (appName || appId) {
    return {
      Kind: 'app',
      ...(appId ? { AppID: appId } : {}),
      ...(appName ? { AppName: appName } : {}),
      NavItemName: readStr(cfg, 'NavItemName', 'navItemName', 'ResourceName', 'resourceName') ?? undefined,
    };
  }

  const externalUrl = readStr(cfg, 'ResourceUrl', 'resourceUrl', 'URL', 'url');
  if (externalUrl && /^https:\/\//i.test(externalUrl)) {
    return { Kind: 'external', Url: externalUrl };
  }

  return null;
}

/**
 * Formats a declarative {@link NotificationNavigationIntent} into a concise, consistent
 * header jump button label and Font Awesome Free icon class.
 */
export function FormatPrimaryNavigationTarget(
  intent: NotificationNavigationIntent,
  fallbackAppName?: string | null,
): PrimaryNotificationNavigationTarget {
  switch (intent.Kind) {
    case 'conversation':
      return {
        Intent: intent,
        Label: 'Open Conversation',
        IconClass: 'fa-solid fa-comments',
      };
    case 'dashboard':
      return {
        Intent: intent,
        Label: 'Open Dashboard',
        IconClass: 'fa-solid fa-table-columns',
      };
    case 'view':
      return {
        Intent: intent,
        Label: 'Open View',
        IconClass: 'fa-solid fa-table-list',
      };
    case 'query':
      return {
        Intent: intent,
        Label: 'Open Query',
        IconClass: 'fa-solid fa-database',
      };
    case 'record':
      return {
        Intent: intent,
        Label: 'Open Record',
        IconClass: 'fa-solid fa-arrow-up-right-from-square',
      };
    case 'app': {
      const appLabel = intent.AppName?.trim() || fallbackAppName?.trim() || '';
      return {
        Intent: intent,
        Label: appLabel ? `Open in ${appLabel}` : 'Open App',
        IconClass: 'fa-solid fa-arrow-up-right-from-square',
      };
    }
    case 'inbox':
      return {
        Intent: intent,
        Label: 'Open Message',
        IconClass: 'fa-solid fa-envelope-open-text',
      };
    case 'tour':
      return {
        Intent: intent,
        Label: 'Start Tour',
        IconClass: 'fa-solid fa-compass',
      };
    case 'external':
      return {
        Intent: intent,
        Label: 'Open Link',
        IconClass: 'fa-solid fa-arrow-up-right-from-square',
      };
  }
}

/**
 * Shared L0 resolver producing the unified primary jump target for ANY notification
 * (Standard cards AND Custom cards alike) from:
 * 1. `ResourceConfiguration` + `ResourceTypeName` + `ResourceRecordID`
 * 2. `SourceConversationDetailID`
 * 3. `SourceInboxMessageID`
 * 4. `SourceApplicationID` / `SourceApplicationName`
 */
export function ResolvePrimaryNotificationNavigationIntent(
  notification: Pick<
    NotificationFeedRecord,
    | 'ResourceConfiguration'
    | 'ResourceTypeName'
    | 'ResourceRecordID'
    | 'SourceConversationDetailID'
    | 'SourceInboxMessageID'
    | 'SourceApplicationID'
    | 'SourceApplicationName'
  > | null | undefined,
): PrimaryNotificationNavigationTarget | null {
  if (!notification) {
    return null;
  }

  const configIntent = BuildNavigationIntentFromConfig(
    notification.ResourceConfiguration,
    notification.ResourceTypeName,
    notification.ResourceRecordID,
  );
  if (configIntent) {
    return FormatPrimaryNavigationTarget(configIntent, notification.SourceApplicationName);
  }

  const conversationDetailId = notification.SourceConversationDetailID?.trim();
  if (conversationDetailId) {
    return FormatPrimaryNavigationTarget({
      Kind: 'conversation',
      MessageID: conversationDetailId,
    });
  }

  const inboxMessageId = notification.SourceInboxMessageID?.trim();
  if (inboxMessageId) {
    return FormatPrimaryNavigationTarget({
      Kind: 'inbox',
      MessageID: inboxMessageId,
    });
  }

  const sourceAppId = notification.SourceApplicationID?.trim();
  const sourceAppName = notification.SourceApplicationName?.trim();
  if (sourceAppId || sourceAppName) {
    return FormatPrimaryNavigationTarget(
      {
        Kind: 'app',
        ...(sourceAppId ? { AppID: sourceAppId } : {}),
        ...(sourceAppName ? { AppName: sourceAppName } : {}),
      },
      sourceAppName,
    );
  }

  return null;
}
