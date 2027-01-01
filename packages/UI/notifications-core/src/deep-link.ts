import type { NotificationNavigationIntent } from './types.js';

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

  const entityName = readStr(cfg, 'Entity', 'EntityName', 'entityName', 'entity');
  if (entityName && recordId) {
    return { Kind: 'record', EntityName: entityName, RecordID: recordId };
  }

  const appName = readStr(cfg, 'AppName', 'appName');
  if (appName) {
    return {
      Kind: 'app',
      AppName: appName,
      NavItemName: readStr(cfg, 'NavItemName', 'navItemName', 'ResourceName', 'resourceName') ?? undefined,
    };
  }

  const externalUrl = readStr(cfg, 'URL', 'url');
  if (externalUrl && /^https:\/\//i.test(externalUrl)) {
    return { Kind: 'external', Url: externalUrl };
  }

  return null;
}
