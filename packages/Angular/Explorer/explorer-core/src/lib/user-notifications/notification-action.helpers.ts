import { CompositeKey, IMetadataProvider, Metadata, TransactionGroupBase } from '@memberjunction/core';
import {
  MJUserNotificationEntity,
  MJUserNotificationTypeEntity,
  MJUserRoutineEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
  IsOSNotificationDeepLink,
  OSNotificationClickEvent,
  OSNotificationDeepLink,
} from '@memberjunction/interactive-component-types';
import { ApplicationManager, NavItem } from '@memberjunction/ng-base-application';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService, SharedService } from '@memberjunction/ng-shared';
import { TourSessionGuideMode, TourSignals } from '@memberjunction/tours-runtime';

/** Configuration for record-type resource navigation. */
export interface RecordResourceConfig {
  Entity?: string;
}

/** Configuration for conversation-type resource navigation. */
export interface ConversationResourceConfig {
  type: 'conversation';
  conversationId?: string;
  messageId?: string;
  artifactId?: string;
  versionNumber?: string;
  taskId?: string;
}

/** Configuration for agent-request-type resource navigation. */
export interface AgentRequestResourceConfig {
  type: 'agent-request';
  requestId: string;
}

/** Configuration written by the User Routine dispatcher for a routine run. */
export interface UserRoutineResourceConfig {
  type: 'UserRoutine';
  routineId: string;
  runId?: string;
  conversationId?: string;
}

/** Configuration written by tour notifications ("What's new" / "Start Tour For User") to launch a tour. */
export interface TourResourceConfig {
  type: 'tour';
  tourKey: string;
  guideMode?: TourSessionGuideMode;
  startAtStepKey?: string;
}

/** Result of parsing a notification URL. */
export interface NotificationUrlInfo {
  urlParts: string[];
  queryString: string;
}

/** Resolved display properties for a notification's type. */
export interface NotificationTypeDisplay {
  Icon: string;
  Color: string;
  Name: string;
}

/** Dependencies required to navigate to a notification target. */
export interface NotificationNavigationDeps {
  SharedService: SharedService;
  NavigationService: NavigationService;
  AppManager: ApplicationManager;
  Provider?: IMetadataProvider;
}

/** Compact "just now / 5m ago / 3h ago / 2d ago" label. Snapshot only — never call from templates (NG0100). */
export function FormatRelativeNotificationTime(value: Date | string | null | undefined): string {
  if (!value) {
    return '';
  }
  const ms = Date.now() - new Date(value).getTime();
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d ago` : '';
}

/** Returns notification types from UserInfoEngine cache sorted by priority then name. */
export function GetSortedNotificationTypes(): MJUserNotificationTypeEntity[] {
  return [...UserInfoEngine.Instance.NotificationTypes].sort((a, b) => {
    const priorityA = a.Priority ?? 999;
    const priorityB = b.Priority ?? 999;
    if (priorityA !== priorityB) {
      return priorityA - priorityB;
    }
    return a.Name.localeCompare(b.Name);
  });
}

/** Looks up the icon, color, and label for a notification's NotificationTypeID. */
export function GetNotificationTypeDisplay(
  typeId: string | null | undefined,
  types: readonly MJUserNotificationTypeEntity[]
): NotificationTypeDisplay {
  const type = typeId ? types.find(t => UUIDsEqual(t.ID, typeId)) ?? null : null;
  return {
    Icon: type?.Icon || 'fa-bell',
    Color: type?.Color || 'var(--mj-text-muted)',
    Name: type ? type.Name : 'Notification',
  };
}

/** Parses a UserRoutine notification ResourceConfiguration, or returns null when it is not one. */
export function ParseUserRoutineNotificationConfig(
  notification: MJUserNotificationEntity
): UserRoutineResourceConfig | null {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return null;
  }
  const config = SafeJSONParse<UserRoutineResourceConfig>(notification.ResourceConfiguration);
  if (!config || config.type?.trim().toLowerCase() !== 'userroutine' || !config.routineId) {
    return null;
  }
  return config;
}

/** Parses a guided tour launch notification ResourceConfiguration, or returns null when it is not one. */
export function ParseTourNotificationConfig(
  notification: MJUserNotificationEntity
): TourResourceConfig | null {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return null;
  }
  const config = SafeJSONParse<TourResourceConfig>(notification.ResourceConfiguration);
  if (!config || config.type?.trim().toLowerCase() !== 'tour' || !config.tourKey) {
    return null;
  }
  return config;
}

const COMMENT_ANCHOR_PARAM_ALIASES: ReadonlyArray<{ param: string; keys: readonly string[] }> = [
  { param: 'conversationId', keys: ['conversationId', 'ConversationID'] },
  { param: 'conversationDetailId', keys: ['conversationDetailId', 'ConversationDetailID'] },
  { param: 'anchorType', keys: ['anchorType', 'AnchorType'] },
  { param: 'anchorKey', keys: ['anchorKey', 'AnchorKey'] },
  { param: 'suggestionId', keys: ['suggestionId', 'SuggestionID'] },
];

function readFirstNonEmptyString(
  config: Record<string, unknown> | null | undefined,
  keys: readonly string[]
): string {
  if (!config) {
    return '';
  }
  for (const key of keys) {
    const raw = config[key];
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return '';
}

/**
 * Extracts canonical comment-anchor query parameters (`conversationId`, `conversationDetailId`,
 * `anchorType`, `anchorKey`, `suggestionId`) from a notification `ResourceConfiguration` or
 * deep-link config bag, accepting either camelCase or PascalCase backend keys.
 */
export function ExtractCommentAnchorQueryParams(
  config: Record<string, unknown> | null | undefined
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!config) {
    return result;
  }
  for (const entry of COMMENT_ANCHOR_PARAM_ALIASES) {
    const value = readFirstNonEmptyString(config, entry.keys);
    if (value) {
      result[entry.param] = value;
    }
  }
  return result;
}

/** Parses a notification into its legacy route segments and query string when applicable. */
export function BuildNotificationUrl(
  notification: MJUserNotificationEntity,
  sharedService: SharedService | null | undefined
): NotificationUrlInfo {
  const url: string[] = [];
  let queryString = '';
  if (
    notification.ResourceRecordID &&
    notification.ResourceRecordID.length > 0 &&
    notification.ResourceTypeID &&
    notification.ResourceTypeID.length > 0
  ) {
    const rt = sharedService?.ResourceTypeByID(notification.ResourceTypeID);
    const routeSegment = rt ? sharedService?.mapResourceTypeNameToRouteSegment(rt.Name) : null;

    if (rt && routeSegment && routeSegment.trim().length > 0) {
      const rtName = rt.Name.trim().toLowerCase();
      if (rtName === 'records') {
        const config = SafeJSONParse<RecordResourceConfig & Record<string, unknown>>(
          notification.ResourceConfiguration || ''
        );
        if (config?.Entity) {
          url.push('resource', routeSegment, notification.ResourceRecordID.toString());
          const params = new URLSearchParams();
          params.set('Entity', config.Entity);
          for (const [key, value] of Object.entries(ExtractCommentAnchorQueryParams(config))) {
            params.set(key, value);
          }
          queryString = params.toString();
        }
      } else if (rtName === 'artifacts') {
        url.push('resource', routeSegment, notification.ResourceRecordID.toString());
        if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
          const config = SafeJSONParse<Record<string, unknown>>(notification.ResourceConfiguration);
          const params = new URLSearchParams(ExtractCommentAnchorQueryParams(config));
          queryString = params.toString();
        }
      } else {
        url.push('resource', routeSegment, notification.ResourceRecordID.toString());
        if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
          queryString = notification.ResourceConfiguration;
        }
      }
    }
  } else if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
    const config = SafeJSONParse<ConversationResourceConfig & Record<string, unknown>>(
      notification.ResourceConfiguration
    );
    if (config && config.type?.trim().toLowerCase() === 'conversation') {
      url.push('chat');
      const queryParams: string[] = [];
      const conversationId = readFirstNonEmptyString(config, ['conversationId', 'ConversationID']);
      const messageId = readFirstNonEmptyString(config, ['messageId', 'ConversationDetailID', 'conversationDetailId']);
      if (conversationId) queryParams.push(`conversationId=${conversationId}`);
      if (messageId) queryParams.push(`messageId=${messageId}`);
      if (config.artifactId) queryParams.push(`artifactId=${config.artifactId}`);
      if (config.versionNumber) queryParams.push(`versionNumber=${config.versionNumber}`);
      if (config.taskId) queryParams.push(`taskId=${config.taskId}`);
      queryString = queryParams.join('&');
    }
  }

  return { urlParts: url, queryString };
}

/**
 * Returns true when clicking a notification can navigate to a destination in Explorer.
 * Covers every handler in {@link NavigateToNotificationTarget}, including agent-request,
 * meet-room, handoff-offer, meeting / meeting-invitation, UserRoutine, conversation,
 * and resource-based notifications.
 */
export function IsNotificationClickable(
  notification: MJUserNotificationEntity,
  sharedService: SharedService | null | undefined
): boolean {
  if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
    const config = SafeJSONParse<{ type?: string; requestId?: string }>(notification.ResourceConfiguration);
    const typeName = config?.type?.trim().toLowerCase();
    if (typeName === 'agent-request' && config?.requestId) {
      return true;
    }
    if (
      typeName === 'meet-room' ||
      typeName === 'handoff-offer' ||
      typeName === 'meeting' ||
      typeName === 'meeting-invitation' ||
      typeName === 'user-view'
    ) {
      return true;
    }
    if (ParseUserRoutineNotificationConfig(notification)) {
      return true;
    }
    if (ParseTourNotificationConfig(notification)) {
      return true;
    }
  }

  if (notification.NotificationType?.trim() === 'Meeting Invitation') {
    return true;
  }

  const info = BuildNotificationUrl(notification, sharedService);
  return info.urlParts.length > 0;
}

/** Persists a single notification's read/unread status (optionally queued in a TransactionGroup). */
export async function MarkNotificationAsRead(
  notification: MJUserNotificationEntity,
  bRead: boolean,
  transGroup: TransactionGroupBase | null,
  provider?: IMetadataProvider
): Promise<boolean> {
  if (!notification) {
    return false;
  }
  const notificationId = notification.ID;
  const previousUnread = notification.Unread;
  notification.Unread = !bRead;
  let notificationEntity: MJUserNotificationEntity;
  if (notification instanceof MJUserNotificationEntity) {
    notificationEntity = notification;
  } else {
    const md = provider ?? Metadata.Provider;
    // notification-writer-ok: client-side read-state toggle on caller's own notification
    notificationEntity = await md.GetEntityObject<MJUserNotificationEntity>('MJ: User Notifications');
    await notificationEntity.Load(notificationId);
    notificationEntity.Unread = !bRead;
  }

  if (transGroup) {
    notificationEntity.TransactionGroup = transGroup;
    await notificationEntity.Save();
    return true;
  }

  // Always detach any stale TransactionGroup left over from an earlier MarkAll batch so
  // this single-record Save() executes immediately rather than enqueuing into a completed group.
  notificationEntity.TransactionGroup = null;
  MJNotificationService.UpdateNotificationObservables();

  try {
    const saved = await notificationEntity.Save();
    if (!saved) {
      notification.Unread = previousUnread;
      if (notificationEntity !== notification) {
        notificationEntity.Unread = previousUnread;
      }
      MJNotificationService.UpdateNotificationObservables();
      return false;
    }
    MJNotificationService.UpdateNotificationObservables();
    return true;
  } catch (error) {
    notification.Unread = previousUnread;
    if (notificationEntity !== notification) {
      notificationEntity.Unread = previousUnread;
    }
    MJNotificationService.UpdateNotificationObservables();
    console.error('[UserNotifications] Failed to update notification read status:', error);
    return false;
  }
}

/**
 * Navigates to the destination described by a notification's ResourceType / ResourceConfiguration.
 * Does NOT mark the notification as read — callers handle read-state updates before or alongside navigation.
 */
export function NavigateToNotificationTarget(
  notification: MJUserNotificationEntity,
  deps: NotificationNavigationDeps
): boolean {
  if (navigateToAgentRequest(notification, deps)) return true;
  if (navigateToConversation(notification, deps)) return true;
  if (navigateToMeetRoom(notification, deps)) return true;
  if (navigateToUserRoutine(notification, deps)) return true;
  if (navigateToTour(notification)) return true;
  if (navigateToHandoffConsole(notification, deps)) return true;
  if (navigateToMeeting(notification, deps)) return true;
  return navigateToResource(notification, deps);
}

/**
 * Handles a click on a live toast created from a `PushStatusUpdates` notification event.
 * Looks up the corresponding `MJ: User Notifications` entity (refreshing once if the toast
 * was clicked before the cache finished refreshing), marks it read, and routes through
 * {@link NavigateToNotificationTarget}. Falls back to direct conversation / routine routing
 * when the entity is not yet in cache.
 */
export async function HandlePushNotificationToastClick(
  statusObj: Record<string, unknown>,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const notificationId = typeof statusObj['notificationId'] === 'string'
    ? statusObj['notificationId'].trim()
    : '';

  if (notificationId.length > 0) {
    let entity = MJNotificationService.UserNotifications.find(n => UUIDsEqual(n.ID, notificationId)) ?? null;
    if (!entity) {
      await MJNotificationService.RefreshUserNotifications();
      entity = MJNotificationService.UserNotifications.find(n => UUIDsEqual(n.ID, notificationId)) ?? null;
    }
    if (entity) {
      void MarkNotificationAsRead(entity, true, null, deps.Provider);
    }
    if (await openInboxNotification(notificationId, deps)) {
      return true;
    }
    if (entity && NavigateToNotificationTarget(entity, deps)) {
      return true;
    }
  }

  const resourceConfig = typeof statusObj['resourceConfiguration'] === 'object'
    && statusObj['resourceConfiguration'] !== null
    && !Array.isArray(statusObj['resourceConfiguration'])
    ? (statusObj['resourceConfiguration'] as Record<string, unknown>)
    : null;

  const conversationId = (typeof statusObj['conversationId'] === 'string' && statusObj['conversationId'].trim())
    || (typeof resourceConfig?.['conversationId'] === 'string' && resourceConfig['conversationId'].trim())
    || '';

  if (conversationId.length > 0) {
    const messageId = (typeof statusObj['messageId'] === 'string' && statusObj['messageId'].trim())
      || (typeof resourceConfig?.['messageId'] === 'string' && resourceConfig['messageId'].trim())
      || '';
    const chatApp = deps.AppManager.GetAppByName('Chat');
    if (chatApp) {
      const navConfig: Record<string, string> = { conversationId };
      if (messageId) {
        navConfig['messageId'] = messageId;
      }
      await deps.NavigationService.OpenNavItemByName('Conversations', navConfig, chatApp.ID, {
        queryParams: { ...navConfig },
      });
      return true;
    }
  }

  const viewId = (typeof statusObj['viewId'] === 'string' && statusObj['viewId'].trim())
    || (typeof resourceConfig?.['viewId'] === 'string' && resourceConfig['viewId'].trim())
    || '';

  if (viewId.length > 0) {
    deps.NavigationService.OpenView(viewId, 'View');
    return true;
  }

  const routineId = (typeof statusObj['routineId'] === 'string' && statusObj['routineId'].trim())
    || (typeof resourceConfig?.['routineId'] === 'string' && resourceConfig['routineId'].trim())
    || '';

  if (routineId.length > 0) {
    const routinesApp = deps.AppManager.GetAppByName('Routines');
    if (routinesApp) {
      await deps.NavigationService.OpenNavItemByName('My Routines', { routine: routineId }, routinesApp.ID);
      return true;
    }
  }

  return false;
}

/**
 * Navigates to the destination described by an {@link OSNotificationClickEvent} emitted by
 * `OSNotificationService` (from a Browser Web Notification, Service Worker notification, or
 * Electron native notification click).
 *
 * Resolution order:
 * 1. Structured push metadata in `DeepLink.Config` / `Payload.Data` via {@link HandlePushNotificationToastClick}.
 * 2. Direct entity record (`DeepLink.EntityName` + `DeepLink.ResourceRecordId`).
 * 3. Resource type + record (`DeepLink.ResourceTypeId` + `DeepLink.ResourceRecordId`).
 * 4. Structured URL (`DeepLink.Url`: `mj://...`, relative path, or same-origin HTTP(S) URL).
 * 5. In-app route (`DeepLink.Route`: `/chat?...`, `/app/...`, `/resource/...`, etc.).
 */
export async function NavigateToOSNotificationDeepLink(
  event: OSNotificationClickEvent,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const deepLink = event.DeepLink ?? event.Payload.DeepLink;
  if (deepLink && !IsOSNotificationDeepLink(deepLink)) {
    return false;
  }

  const pushStatusObj = extractPushStatusObject(event, deepLink);
  if (pushStatusObj && await HandlePushNotificationToastClick(pushStatusObj, deps)) {
    return true;
  }

  if (!deepLink) {
    return false;
  }

  if (deepLink.EntityName && deepLink.ResourceRecordId) {
    return openEntityRecordByDeepLink(deepLink.EntityName, deepLink.ResourceRecordId, deps);
  }

  if (deepLink.ResourceTypeId && deepLink.ResourceRecordId) {
    return openResourceByDeepLink(deepLink, deps);
  }

  if (deepLink.Url && await openStructuredUrlDeepLink(deepLink.Url, deps)) {
    return true;
  }

  if (deepLink.Route) {
    return openRelativeRouteDeepLink(deepLink.Route, deps);
  }

  return false;
}

function extractPushStatusObject(
  event: OSNotificationClickEvent,
  deepLink: OSNotificationDeepLink | undefined
): Record<string, unknown> | null {
  const merged: Record<string, unknown> = {};
  if (event.Payload.Data) {
    Object.assign(merged, event.Payload.Data);
  }
  if (deepLink?.Config) {
    Object.assign(merged, deepLink.Config);
  }
  const hasKnownKey =
    typeof merged['notificationId'] === 'string' ||
    typeof merged['conversationId'] === 'string' ||
    typeof merged['routineId'] === 'string' ||
    typeof merged['viewId'] === 'string' ||
    (typeof merged['resourceConfiguration'] === 'object' && merged['resourceConfiguration'] !== null);
  return hasKnownKey ? merged : null;
}

function openEntityRecordByDeepLink(
  entityName: string,
  recordId: string,
  deps: NotificationNavigationDeps,
  queryParams?: Record<string, string>
): boolean {
  const provider = deps.Provider ?? Metadata.Provider;
  const entityInfo = provider?.EntityByName(entityName);
  if (!entityInfo) {
    return false;
  }
  const key = CompositeKey.FromURLSegment(entityInfo, recordId);
  const navOptions: { ForceEntityForm?: boolean; queryParams?: Record<string, string>; Provider?: IMetadataProvider } = {};
  if (deps.Provider) {
    navOptions.Provider = deps.Provider;
  }
  if (queryParams && Object.keys(queryParams).length > 0) {
    navOptions.ForceEntityForm = true;
    navOptions.queryParams = queryParams;
  }
  if (Object.keys(navOptions).length > 0) {
    deps.NavigationService.OpenEntityRecord(entityInfo.Name, key, navOptions);
  } else {
    deps.NavigationService.OpenEntityRecord(entityInfo.Name, key);
  }
  return true;
}

function openResourceByDeepLink(
  deepLink: OSNotificationDeepLink,
  deps: NotificationNavigationDeps
): boolean {
  if (!deepLink.ResourceTypeId || !deepLink.ResourceRecordId) {
    return false;
  }
  const rt = deps.SharedService?.ResourceTypeByID(deepLink.ResourceTypeId);
  if (!rt) {
    return false;
  }
  const rtName = rt.Name.trim().toLowerCase();
  const queryParams = ExtractCommentAnchorQueryParams(deepLink.Config);
  if (rtName === 'dashboards') {
    deps.NavigationService.OpenDashboard(deepLink.ResourceRecordId, 'Dashboard');
    return true;
  }
  if (rtName === 'user views' || rtName === 'mj: user views') {
    deps.NavigationService.OpenView(deepLink.ResourceRecordId, 'View');
    return true;
  }
  if (rtName === 'artifacts' || rtName === 'artifact') {
    if (Object.keys(queryParams).length > 0) {
      deps.NavigationService.OpenArtifact(deepLink.ResourceRecordId, undefined, { queryParams });
    } else {
      deps.NavigationService.OpenArtifact(deepLink.ResourceRecordId);
    }
    return true;
  }
  if (rtName === 'records') {
    const entityName = deepLink.EntityName
      ?? (typeof deepLink.Config?.['Entity'] === 'string' ? deepLink.Config['Entity'] : undefined);
    if (entityName) {
      return openEntityRecordByDeepLink(entityName, deepLink.ResourceRecordId, deps, queryParams);
    }
  }
  return false;
}

const DEEP_LINK_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const DEEP_LINK_SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function hasUnsafeDeepLinkText(trimmed: string): boolean {
  return (
    !trimmed ||
    DEEP_LINK_CONTROL_CHAR_PATTERN.test(trimmed) ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    /%2e/i.test(trimmed)
  );
}

function decodeSafePathSegments(pathname: string): string[] | null {
  const segments: string[] = [];
  for (const raw of pathname.split('/')) {
    if (!raw) {
      continue;
    }
    try {
      const decoded = decodeURIComponent(raw).trim();
      if (!decoded || decoded.includes('..') || decoded.includes('\0')) {
        return null;
      }
      segments.push(decoded);
    } catch {
      return null;
    }
  }
  return segments;
}

async function openStructuredUrlDeepLink(
  rawUrl: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const trimmed = rawUrl.trim();
  if (hasUnsafeDeepLinkText(trimmed)) {
    return false;
  }
  if (trimmed.toLowerCase().startsWith('mj://')) {
    return openMjSchemeDeepLink(trimmed, deps);
  }
  if (trimmed.startsWith('/') || !DEEP_LINK_SCHEME_PATTERN.test(trimmed)) {
    return openRelativeRouteDeepLink(trimmed, deps);
  }
  if (/^https?:\/\/\S/i.test(trimmed)) {
    return openSameOriginHttpDeepLink(trimmed, deps);
  }
  return false;
}

async function openSameOriginHttpDeepLink(
  trimmed: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const currentOrigin = typeof globalThis.location?.origin === 'string'
    ? globalThis.location.origin
    : '';
  if (!currentOrigin) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin === currentOrigin) {
      return openRelativeRouteDeepLink(`${parsed.pathname}${parsed.search}`, deps);
    }
  } catch {
    return false;
  }
  return false;
}

async function openMjSchemeDeepLink(
  trimmed: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const kind = parsed.hostname.toLowerCase();
  const segments = decodeSafePathSegments(parsed.pathname);
  if (!segments) {
    return false;
  }

  if (kind === 'chat' && segments.length === 1) {
    return openChatConversation(segments[0], parsed.searchParams, deps);
  }
  if (kind === 'dashboard' && segments.length === 1) {
    deps.NavigationService.OpenDashboard(segments[0], 'Dashboard');
    return true;
  }
  if (kind === 'record' && segments.length === 2) {
    return openEntityRecordByDeepLink(segments[0], segments[1], deps);
  }
  if (kind === 'inbox') {
    const notificationId = parsed.searchParams.get('notification') ?? parsed.searchParams.get('notificationId') ?? '';
    return openInboxNotification(notificationId, deps);
  }
  if (kind === 'open' && segments.length > 0) {
    const targetPath = `/${segments.join('/')}${parsed.search}`;
    return openRelativeRouteDeepLink(targetPath, deps);
  }
  if (kind === 'approval' && segments.length === 1) {
    return openApprovalRequest(segments[0], deps);
  }
  return false;
}

async function openInboxNotification(
  notificationId: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const inboxApp = deps.AppManager.GetAppByName('Inbox') ?? deps.AppManager.GetAppByPath?.('inbox');
  if (!inboxApp) {
    return false;
  }
  const trimmedId = notificationId.trim();
  const queryParams: Record<string, string> = trimmedId ? { notification: trimmedId } : {};
  const navItems = await inboxApp.GetNavItems?.();
  const defaultNavName = navItems?.find((n) => n.isDefault)?.Label ?? navItems?.[0]?.Label ?? 'Inbox';
  await deps.NavigationService.OpenNavItemByName(
    defaultNavName,
    queryParams,
    inboxApp.ID,
    Object.keys(queryParams).length > 0 ? { queryParams } : undefined,
  );
  return true;
}

async function openRelativeRouteDeepLink(
  rawRoute: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const trimmed = rawRoute.trim();
  if (hasUnsafeDeepLinkText(trimmed) || DEEP_LINK_SCHEME_PATTERN.test(trimmed)) {
    return false;
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized, 'https://mj-local.invalid');
  } catch {
    return false;
  }
  const segments = decodeSafePathSegments(parsed.pathname);
  if (!segments || segments.length === 0) {
    return false;
  }

  const head = segments[0].toLowerCase();
  if (head === 'chat' || head === 'conversations') {
    return openChatRouteSegments(segments.slice(1), parsed.searchParams, deps);
  }
  if (head === 'resource') {
    return openResourceRouteSegments(segments.slice(1), parsed.searchParams, deps);
  }
  if (head === 'app') {
    return openAppRouteSegments(segments.slice(1), parsed.searchParams, deps);
  }
  return openDomainShorthandRoute(segments, parsed.searchParams, deps);
}

async function openAppRouteSegments(
  segments: string[],
  searchParams: URLSearchParams,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  if (segments.length === 0) {
    return false;
  }
  const section = segments[0].toLowerCase();
  if (section === 'inbox') {
    const notificationId = searchParams.get('notification') ?? searchParams.get('notificationId') ?? '';
    return openInboxNotification(notificationId, deps);
  }
  if (section === 'chat' || section === 'conversations') {
    return openChatRouteSegments(segments.slice(1), searchParams, deps);
  }
  if (await openDomainShorthandRoute(segments, searchParams, deps)) {
    return true;
  }
  const app = deps.AppManager.GetAppByPath?.(segments[0]) ?? deps.AppManager.GetAppByName(segments[0]);
  if (!app || segments.length < 2) {
    return false;
  }
  const queryParams = readSearchParamsRecord(searchParams);
  const options = Object.keys(queryParams).length > 0 ? { queryParams } : undefined;
  await deps.NavigationService.OpenNavItemByName(segments[1], queryParams, app.ID, options);
  return true;
}

async function openDomainShorthandRoute(
  segments: string[],
  searchParams: URLSearchParams,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const section = segments[0].toLowerCase();
  if ((section === 'dashboard' || section === 'dashboards') && segments.length === 2) {
    deps.NavigationService.OpenDashboard(segments[1], 'Dashboard');
    return true;
  }
  if ((section === 'view' || section === 'views' || section === 'user-view' || section === 'user-views') && segments.length === 2) {
    deps.NavigationService.OpenView(segments[1], 'View');
    return true;
  }
  if ((section === 'routine' || section === 'routines') && segments.length === 2) {
    return openRoutineById(segments[1], deps);
  }
  if ((section === 'approval' || section === 'approvals') && segments.length === 2) {
    return openApprovalRequest(segments[1], deps);
  }
  if ((section === 'record' || section === 'records') && segments.length === 3) {
    return openEntityRecordByDeepLink(segments[1], segments[2], deps);
  }
  if ((section === 'record' || section === 'records') && segments.length === 2) {
    const entityName = searchParams.get('Entity') ?? searchParams.get('entity');
    if (entityName) {
      return openEntityRecordByDeepLink(entityName, segments[1], deps);
    }
  }
  return false;
}

async function openResourceRouteSegments(
  segments: string[],
  searchParams: URLSearchParams,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  if (segments.length < 2) {
    return false;
  }
  const routeSegment = segments[0].toLowerCase();
  const recordId = segments[1];
  const commentQueryParams = ExtractCommentAnchorQueryParams(readSearchParamsRecord(searchParams));
  if ((routeSegment === 'record' || routeSegment === 'records') && segments.length === 3) {
    return openEntityRecordByDeepLink(segments[1], segments[2], deps, commentQueryParams);
  }
  if (routeSegment === 'record' || routeSegment === 'records') {
    const entityName = searchParams.get('Entity') ?? searchParams.get('entity');
    return entityName ? openEntityRecordByDeepLink(entityName, recordId, deps, commentQueryParams) : false;
  }
  if (routeSegment === 'dashboard' || routeSegment === 'dashboards') {
    deps.NavigationService.OpenDashboard(recordId, 'Dashboard');
    return true;
  }
  if (routeSegment === 'view' || routeSegment === 'views' || routeSegment === 'user-view' || routeSegment === 'user-views') {
    deps.NavigationService.OpenView(recordId, 'View');
    return true;
  }
  if ((routeSegment === 'query' || routeSegment === 'queries') && typeof deps.NavigationService.OpenQuery === 'function') {
    deps.NavigationService.OpenQuery(recordId, 'Query');
    return true;
  }
  if ((routeSegment === 'artifact' || routeSegment === 'artifacts') && typeof deps.NavigationService.OpenArtifact === 'function') {
    if (Object.keys(commentQueryParams).length > 0) {
      deps.NavigationService.OpenArtifact(recordId, undefined, { queryParams: commentQueryParams });
    } else {
      deps.NavigationService.OpenArtifact(recordId);
    }
    return true;
  }
  return false;
}

async function openChatRouteSegments(
  rest: string[],
  searchParams: URLSearchParams,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const queryConversationId = searchParams.get('conversationId')?.trim() ?? '';
  const pathConversationId = rest.length === 1 && rest[0].toLowerCase() !== 'conversations'
    ? rest[0]
    : '';
  const conversationId = queryConversationId || pathConversationId;
  if (!conversationId) {
    return false;
  }
  return openChatConversation(conversationId, searchParams, deps);
}

async function openChatConversation(
  conversationId: string,
  searchParams: URLSearchParams,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const chatApp = deps.AppManager.GetAppByName('Chat') ?? deps.AppManager.GetAppByPath?.('chat');
  if (!chatApp) {
    return false;
  }
  const navConfig: Record<string, string> = { conversationId };
  for (const param of ['messageId', 'artifactId', 'versionNumber', 'taskId']) {
    const value = searchParams.get(param)?.trim();
    if (value) {
      navConfig[param] = value;
    }
  }
  await deps.NavigationService.OpenNavItemByName('Conversations', navConfig, chatApp.ID, {
    queryParams: { ...navConfig },
  });
  return true;
}

async function openRoutineById(routineId: string, deps: NotificationNavigationDeps): Promise<boolean> {
  const routinesApp = deps.AppManager.GetAppByName('Routines') ?? deps.AppManager.GetAppByPath?.('routines');
  if (!routinesApp) {
    return false;
  }
  await deps.NavigationService.OpenNavItemByName('My Routines', { routine: routineId }, routinesApp.ID);
  return true;
}

/**
 * Navigates to an agent approval / feedback request using Explorer's standard Agent Requests
 * view (AI app -> Agent Requests -> Chat Conversations fallback -> `MJ: AI Agent Requests` record).
 */
export async function NavigateToAgentRequestById(
  requestId: string,
  deps: NotificationNavigationDeps
): Promise<boolean> {
  const trimmed = requestId.trim();
  if (!trimmed) {
    return false;
  }
  if (await openApprovalRequest(trimmed, deps)) {
    return true;
  }
  return openEntityRecordByDeepLink('MJ: AI Agent Requests', trimmed, deps);
}

async function openApprovalRequest(requestId: string, deps: NotificationNavigationDeps): Promise<boolean> {
  const aiApp = deps.AppManager.GetAppByName('AI') ?? deps.AppManager.GetAppByPath?.('ai');
  if (aiApp) {
    await deps.NavigationService.OpenNavItemByName('Agent Requests', { requestId }, aiApp.ID);
    return true;
  }
  const chatApp = deps.AppManager.GetAppByName('Chat') ?? deps.AppManager.GetAppByPath?.('chat');
  if (chatApp) {
    await deps.NavigationService.OpenNavItemByName('Conversations', { requestId }, chatApp.ID);
    return true;
  }
  return false;
}

function readSearchParamsRecord(searchParams: URLSearchParams): Record<string, string> {
  const result: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function navigateToMeetRoom(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return false;
  }
  const config = SafeJSONParse<{ type?: string; room?: string }>(notification.ResourceConfiguration);
  if (!config || config.type?.trim().toLowerCase() !== 'meet-room') {
    return false;
  }
  const meetApp = deps.AppManager.GetAppByName('Meet');
  if (!meetApp) {
    return false;
  }
  const navConfig: Record<string, string> = {};
  if (config.room) {
    navConfig['room'] = config.room;
  }
  deps.NavigationService.OpenNavItemByName('Live Room', navConfig, meetApp.ID);
  return true;
}

function navigateToHandoffConsole(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return false;
  }
  const config = SafeJSONParse<{ type?: string; offerId?: string }>(notification.ResourceConfiguration);
  if (!config || config.type?.trim().toLowerCase() !== 'handoff-offer') {
    return false;
  }
  const app = deps.AppManager.GetAppByName('Meet') ?? deps.AppManager.GetActiveApp();
  if (!app) {
    return false;
  }
  const consoleItem: NavItem = {
    Label: 'Conversation Console',
    Icon: 'fa-solid fa-headset',
    ResourceType: 'Custom',
    DriverClass: 'HumanHandoffConsoleResource',
    Configuration: config.offerId ? { offer: config.offerId } : {},
  };
  deps.NavigationService.OpenNavItem(app.ID, consoleItem, app.GetColor());
  return true;
}

function navigateToMeeting(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  let meetingId: string | undefined;
  let isMeetingConfig = false;
  if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
    const config = SafeJSONParse<{ type?: string; meetingId?: string }>(notification.ResourceConfiguration);
    const typeLower = config?.type?.trim().toLowerCase();
    if (typeLower === 'meeting' || typeLower === 'meeting-invitation') {
      isMeetingConfig = true;
      meetingId = config?.meetingId;
    }
  }
  const typeName = notification.NotificationType?.trim();
  if (!isMeetingConfig && typeName !== 'Meeting Invitation') {
    return false;
  }
  const app = deps.AppManager.GetAppByName('Meet') ?? deps.AppManager.GetActiveApp();
  if (!app) {
    return false;
  }
  const meetingItem: NavItem = {
    Label: 'Meetings',
    Icon: 'fa-solid fa-users',
    ResourceType: 'Custom',
    DriverClass: 'MeetingsResource',
    Configuration: meetingId ? { meeting: meetingId } : {},
  };
  deps.NavigationService.OpenNavItem(app.ID, meetingItem, app.GetColor());
  return true;
}

function navigateToResource(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  if (notification.ResourceConfiguration && notification.ResourceConfiguration.trim().length > 0) {
    const viewConfig = SafeJSONParse<{ type?: string; viewId?: string }>(notification.ResourceConfiguration);
    if (viewConfig?.type?.trim().toLowerCase() === 'user-view' && viewConfig.viewId) {
      deps.NavigationService.OpenView(viewConfig.viewId, 'View');
      return true;
    }
  }
  if (!notification.ResourceRecordID || !notification.ResourceTypeID) {
    return false;
  }
  const rt = deps.SharedService?.ResourceTypeByID(notification.ResourceTypeID);
  if (!rt) {
    return false;
  }
  const recordId = notification.ResourceRecordID.toString();
  const rtName = rt.Name.trim().toLowerCase();

  switch (rtName) {
    case 'records': {
      const config = SafeJSONParse<RecordResourceConfig & Record<string, unknown>>(
        notification.ResourceConfiguration || ''
      );
      if (config?.Entity) {
        const key = new CompositeKey();
        key.SimpleLoadFromURLSegment(recordId);
        const queryParams = ExtractCommentAnchorQueryParams(config);
        const navOptions: { ForceEntityForm?: boolean; queryParams?: Record<string, string>; Provider?: IMetadataProvider } = {};
        if (deps.Provider) {
          navOptions.Provider = deps.Provider;
        }
        if (Object.keys(queryParams).length > 0) {
          navOptions.ForceEntityForm = true;
          navOptions.queryParams = queryParams;
        }
        deps.NavigationService.OpenEntityRecord(
          config.Entity,
          key,
          Object.keys(navOptions).length > 0 ? navOptions : undefined
        );
        return true;
      }
      return false;
    }
    case 'artifacts': {
      const config = SafeJSONParse<Record<string, unknown>>(notification.ResourceConfiguration || '');
      const queryParams = ExtractCommentAnchorQueryParams(config);
      deps.NavigationService.OpenArtifact(
        recordId,
        undefined,
        Object.keys(queryParams).length > 0 ? { queryParams } : undefined
      );
      return true;
    }
    case 'conversations': {
      const config = SafeJSONParse<Record<string, unknown>>(notification.ResourceConfiguration || '');
      return openConversationFromConfig(config, recordId, deps);
    }
    case 'user views':
    case 'mj: user views':
      deps.NavigationService.OpenView(recordId, 'View');
      return true;
    case 'dashboards':
      deps.NavigationService.OpenDashboard(recordId, 'Dashboard');
      return true;
    default:
      console.warn(`[UserNotifications] Unhandled resource type for navigation: ${rt.Name}`);
      return false;
  }
}

function navigateToAgentRequest(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return false;
  }
  const config = SafeJSONParse<AgentRequestResourceConfig>(notification.ResourceConfiguration);
  if (!config || config.type?.trim().toLowerCase() !== 'agent-request' || !config.requestId) {
    return false;
  }
  const aiApp = deps.AppManager.GetAppByName('AI');
  if (aiApp) {
    deps.NavigationService.OpenNavItemByName('Agent Requests', { requestId: config.requestId }, aiApp.ID);
    return true;
  }
  const chatApp = deps.AppManager.GetAppByName('Chat');
  if (chatApp) {
    deps.NavigationService.OpenNavItemByName('Conversations', { requestId: config.requestId }, chatApp.ID);
    return true;
  }
  return false;
}

function navigateToConversation(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  if (!notification.ResourceConfiguration || notification.ResourceConfiguration.trim().length === 0) {
    return false;
  }
  const config = SafeJSONParse<ConversationResourceConfig & Record<string, unknown>>(
    notification.ResourceConfiguration
  );
  if (!config || config.type?.trim().toLowerCase() !== 'conversation') {
    return false;
  }
  return openConversationFromConfig(config, undefined, deps);
}

function openConversationFromConfig(
  config: Record<string, unknown> | null | undefined,
  fallbackConversationId: string | undefined,
  deps: NotificationNavigationDeps
): boolean {
  const chatApp = deps.AppManager.GetAppByName('Chat');
  if (!chatApp) {
    return false;
  }
  const navConfig: Record<string, string> = {};
  const conversationId =
    readFirstNonEmptyString(config, ['conversationId', 'ConversationID']) ||
    fallbackConversationId?.trim() ||
    '';
  const messageId = readFirstNonEmptyString(config, [
    'messageId',
    'ConversationDetailID',
    'conversationDetailId',
  ]);
  const artifactId = readFirstNonEmptyString(config, ['artifactId', 'ArtifactID']);
  const versionNumber = readFirstNonEmptyString(config, ['versionNumber', 'VersionNumber']);
  const taskId = readFirstNonEmptyString(config, ['taskId', 'TaskID']);

  if (conversationId) navConfig['conversationId'] = conversationId;
  if (messageId) navConfig['messageId'] = messageId;
  if (artifactId) navConfig['artifactId'] = artifactId;
  if (versionNumber) navConfig['versionNumber'] = versionNumber;
  if (taskId) navConfig['taskId'] = taskId;

  deps.NavigationService.OpenNavItemByName('Conversations', navConfig, chatApp.ID, {
    queryParams: { ...navConfig },
  });
  return true;
}

function navigateToUserRoutine(notification: MJUserNotificationEntity, deps: NotificationNavigationDeps): boolean {
  const config = ParseUserRoutineNotificationConfig(notification);
  if (!config) {
    return false;
  }
  void openUserRoutineOutput(config, deps);
  return true;
}

async function openUserRoutineOutput(
  config: UserRoutineResourceConfig,
  deps: NotificationNavigationDeps
): Promise<void> {
  const conversationId = config.conversationId ?? (await loadRoutineConversationId(config.routineId, deps.Provider ?? Metadata.Provider));
  const chatApp = conversationId ? deps.AppManager.GetAppByName('Chat') : null;
  if (conversationId && chatApp) {
    await deps.NavigationService.OpenNavItemByName('Conversations', { conversationId }, chatApp.ID, {
      queryParams: { conversationId },
    });
    return;
  }
  const routinesApp = deps.AppManager.GetAppByName('Routines');
  if (routinesApp) {
    await deps.NavigationService.OpenNavItemByName('My Routines', { routine: config.routineId }, routinesApp.ID);
    return;
  }
  MJNotificationService.Instance.CreateSimpleNotification(
    'The Routines app is not installed, so this routine cannot be opened',
    'error',
    4000
  );
}

async function loadRoutineConversationId(
  routineId: string,
  provider: IMetadataProvider
): Promise<string | null> {
  const routine = await provider.GetEntityObject<MJUserRoutineEntity>('MJ: User Routines', provider.CurrentUser);
  if (!(await routine.Load(routineId))) {
    return null;
  }
  return routine.ConversationID ?? null;
}

function navigateToTour(notification: MJUserNotificationEntity): boolean {
  const config = ParseTourNotificationConfig(notification);
  if (!config) {
    return false;
  }
  TourSignals.Instance.Emit('core.tour.launchRequest', {
    tourKey: config.tourKey,
    mode: config.guideMode,
    startAtStepKey: config.startAtStepKey,
    launchSource: 'Notification',
  });
  return true;
}
