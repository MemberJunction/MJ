import { BaseEntity, BaseEntityEvent, LogError } from '@memberjunction/core';
import type { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, SafeJSONParse } from '@memberjunction/global';
import { GetExpoPushReceipts } from '@memberjunction/communication-expo-push';
import {
  ExpoPushReceiptPoller,
  NotificationEngine,
  NotificationPresenceTracker,
  ProjectNotificationForPrivacyMode,
  type DesktopOSNotification,
  type NotificationDeliveryHints,
  type NotificationDesktopOSDispatcher,
  type NotificationPrivacyMode,
} from '@memberjunction/notifications';
import type { Subscription } from 'rxjs';
import type { PubSubEngine } from 'type-graphql';
import { PubSubManager } from './PubSubManager.js';
import { PublishStatusUpdate } from './PushStatusResolver.js';

/** Canonical MJ entity name for user in-app notifications. */
export const USER_NOTIFICATIONS_ENTITY_NAME = 'MJ: User Notifications';

/** Default maximum length of plain-text message preview sent in a live toast payload. */
export const DEFAULT_TOAST_PREVIEW_MAX_LENGTH = 220;

/**
 * Strongly-typed projection of the `MJ: User Notifications` fields needed to build a
 * real-time push payload. Derived directly from {@link MJUserNotificationEntity}.
 */
export type UserNotificationPushSource = Pick<
  MJUserNotificationEntity,
  | 'ID'
  | 'UserID'
  | 'Title'
  | 'Message'
  | 'Unread'
  | 'NotificationTypeID'
  | 'ResourceTypeID'
  | 'ResourceRecordID'
  | 'ResourceConfiguration'
> & Partial<Pick<MJUserNotificationEntity, 'Priority' | 'NeedsAction' | 'ActionCompletedAt'>>;

/**
 * JSON wire payload pushed on `PUSH_STATUS_UPDATES` whenever a new unread
 * `MJ: User Notifications` record is created, marked read, or action-completed on the server.
 *
 * Delivered with `sessionId: '*'` and `ownerUserId: notification.UserID`, so
 * `StatusUpdatesFilter` routes it to every open browser tab / desktop session of the recipient
 * user (and across replicas via Redis fan-out) while strictly blocking all other users.
 */
export interface UserNotificationPushPayload {
  type: 'notification';
  action: 'create' | 'read' | 'complete';
  notificationId: string;
  title: string;
  message: string | null;
  notificationTypeId?: string;
  resourceTypeId?: string;
  resourceRecordId?: string;
  resourceConfiguration?: Record<string, unknown>;
  conversationId?: string;
  routineId?: string;
  runId?: string;
  /** Authoritative server-resolved `desktopOS` channel decision for this notification (Decision A1). */
  desktopOSEnabled?: boolean;
  /** True when the recipient has an active DesktopApp session connected (Decision A5 browser OS dedup). */
  desktopActive?: boolean;
  /** Effective semantic priority (`Low` | `Normal` | `High`). */
  effectivePriority?: MJUserNotificationEntity['Priority'];
  /** True when the notification requires explicit user action (`Needs you`). */
  needsAction?: boolean;
  /** Effective lock-screen / OS banner privacy mode (Decision A4). */
  privacyMode?: NotificationPrivacyMode;
  /** Privacy-projected title for OS banner display. */
  osTitle?: string;
  /** Privacy-projected body snippet for OS banner display. */
  osMessage?: string | null;
  /** Canonical relative or absolute Unified Inbox URL (`/app/inbox?notification=<id>`). */
  inboxUrl?: string;
  /** Deduplication tag shared across WebSocket banners and Web Push (`mj-notif:<normalizedId>`). */
  tag?: string;
  /** True when dispatched strictly as a `desktopOS`-only alert without a persisted in-app row. */
  desktopOSOnly?: boolean;
}

/** Result of building a real-time notification push, pairing the recipient user ID with the wire payload. */
export interface BuiltUserNotificationPush {
  OwnerUserID: string;
  Payload: UserNotificationPushPayload;
}

/** Handle returned by {@link RegisterUserNotificationPushBridge} so callers or tests can cleanly dispose it. */
export interface UserNotificationPushBridgeHandle {
  Dispose(): void;
}

let activeBridgeSubscription: Subscription | null = null;

/**
 * Removes HTML tags in a single linear pass ($O(n)$) so arbitrary markup can never
 * trigger regex backtracking.
 */
function stripHtmlTagsLinear(input: string): string {
  if (!input.includes('<')) {
    return input;
  }
  const out: string[] = [];
  let inTag = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '<') {
      inTag = true;
      out.push(' ');
    } else if (ch === '>') {
      inTag = false;
    } else if (!inTag) {
      out.push(ch);
    }
  }
  return out.join('');
}

/**
 * Replaces Markdown links `[label](url)` with `label` in a single linear scan ($O(n)$),
 * avoiding nested quantifiers over untrusted notification bodies.
 */
function unwrapMarkdownLinksLinear(input: string): string {
  if (!input.includes('[') || !input.includes('](')) {
    return input;
  }
  const out: string[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 1) {
          out.push(input.slice(i + 1, closeBracket));
          i = closeParen + 1;
          continue;
        }
      }
    }
    out.push(input[i]);
    i++;
  }
  return out.join('');
}

/** Single-pass decoder for common HTML entities in notification text. */
function decodeCommonHtmlEntities(input: string): string {
  if (!input.includes('&')) {
    return input;
  }
  return input.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/gi, (match: string, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case '#39':
      case '#x27':
        return "'";
      case 'nbsp':
        return ' ';
      default:
        return match;
    }
  });
}

/** Strips leading Markdown heading / blockquote / list prefix characters from a single line in $O(n)$. */
function stripLineMarkdownPrefix(line: string): string {
  let start = 0;
  while (start < line.length) {
    const ch = line[start];
    if (ch === ' ' || ch === '\t' || ch === '#' || ch === '>' || ch === '-' || ch === '*') {
      start++;
    } else {
      break;
    }
  }
  return line.slice(start);
}

/**
 * Produces a concise, single-line plain-text summary suitable for a live toast notification
 * from raw plain-text, Markdown, or HTML notification bodies.
 */
export function BuildNotificationToastPreview(
  rawMessage: string | null | undefined,
  maxLength: number = DEFAULT_TOAST_PREVIEW_MAX_LENGTH
): string | null {
  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    return null;
  }
  const withoutHtml = stripHtmlTagsLinear(rawMessage);
  const decoded = decodeCommonHtmlEntities(withoutHtml);
  const withoutLinks = unwrapMarkdownLinksLinear(decoded);
  const normalizedLines = withoutLinks
    .replace(/```/g, ' ')
    .split(/\r?\n/)
    .map(stripLineMarkdownPrefix)
    .join(' ');
  const plain = normalizedLines
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (plain.length === 0) {
    return null;
  }
  if (maxLength > 1 && plain.length > maxLength) {
    return `${plain.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return plain;
}

/** Extracts a non-empty string property from a parsed JSON configuration object. */
function readNonEmptyString(obj: Record<string, unknown> | null, key: string): string | undefined {
  if (!obj) {
    return undefined;
  }
  const value = obj[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parses `ResourceConfiguration` JSON into a plain object, returning `null` if absent or invalid. */
function parseResourceConfiguration(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const parsed = SafeJSONParse<unknown>(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

/**
 * Builds the recipient identity and wire payload for a newly created `MJ: User Notifications`
 * entity. Returns `null` when the notification has no target `UserID` or was created already read.
 */
export function BuildUserNotificationPushPayload(
  notification: UserNotificationPushSource,
  hints?: NotificationDeliveryHints | null
): BuiltUserNotificationPush | null {
  const ownerUserId = typeof notification.UserID === 'string' ? notification.UserID.trim() : '';
  if (ownerUserId.length === 0) {
    return null;
  }
  if (notification.Unread === false) {
    return null;
  }

  const resourceConfiguration = parseResourceConfiguration(notification.ResourceConfiguration);
  const conversationId = readNonEmptyString(resourceConfiguration, 'conversationId');
  const routineId = readNonEmptyString(resourceConfiguration, 'routineId');
  const runId = readNonEmptyString(resourceConfiguration, 'runId');
  const title = typeof notification.Title === 'string' && notification.Title.trim().length > 0
    ? notification.Title.trim()
    : 'New Notification';
  const notificationId = typeof notification.ID === 'string' ? notification.ID : '';
  const previewMessage = BuildNotificationToastPreview(notification.Message);

  const privacyMode: NotificationPrivacyMode =
    hints?.PrivacyMode ?? NotificationEngine.ResolveMinPrivacyMode();
  const projectedOS = hints
    ? { Title: hints.OSTitle, Body: BuildNotificationToastPreview(hints.OSMessage) }
    : (() => {
        const p = ProjectNotificationForPrivacyMode(title, previewMessage ?? '', privacyMode);
        return { Title: p.Title, Body: p.Body.length > 0 ? p.Body : null };
      })();
  const desktopActive =
    hints?.DesktopActive ?? NotificationPresenceTracker.Instance.HasConnectedClient(ownerUserId, 'desktop');

  const payload: UserNotificationPushPayload = {
    type: 'notification',
    action: 'create',
    notificationId,
    title,
    message: previewMessage,
    desktopActive,
    privacyMode,
    osTitle: projectedOS.Title,
    osMessage: projectedOS.Body,
  };

  if (notificationId.trim().length > 0) {
    payload.inboxUrl = hints?.InboxUrl ?? `/app/inbox?notification=${encodeURIComponent(notificationId)}`;
    payload.tag = `mj-notif:${notificationId.trim().toLowerCase()}`;
  }
  if (hints) {
    payload.desktopOSEnabled = hints.DesktopOSEnabled;
    payload.effectivePriority = hints.EffectivePriority;
    payload.needsAction = hints.NeedsAction;
  } else {
    // Fail closed for notifications created outside NotificationEngine (no resolved user prefs,
    // quiet hours, or privacy mode): do not raise OS banners from unrouted direct saves.
    payload.desktopOSEnabled = false;
    if (notification.Priority) {
      payload.effectivePriority = notification.Priority;
    }
    if (typeof notification.NeedsAction === 'boolean') {
      payload.needsAction = notification.NeedsAction;
    }
  }
  if (notification.NotificationTypeID) {
    payload.notificationTypeId = notification.NotificationTypeID;
  }
  if (notification.ResourceTypeID) {
    payload.resourceTypeId = notification.ResourceTypeID;
  }
  if (notification.ResourceRecordID) {
    payload.resourceRecordId = notification.ResourceRecordID;
  }
  if (resourceConfiguration) {
    payload.resourceConfiguration = resourceConfiguration;
  }
  if (conversationId) {
    payload.conversationId = conversationId;
  }
  if (routineId) {
    payload.routineId = routineId;
  }
  if (runId) {
    payload.runId = runId;
  }

  return {
    OwnerUserID: ownerUserId,
    Payload: payload,
  };
}

/**
 * Builds a cross-device dismissal payload (`action: 'read' | 'complete'`) when a notification
 * transitions to read or action-completed so Browser and Desktop clients dismiss stale OS banners
 * and decrement badges immediately.
 */
export function BuildUserNotificationSyncPayload(
  notification: UserNotificationPushSource,
  action: 'read' | 'complete'
): BuiltUserNotificationPush | null {
  const ownerUserId = typeof notification.UserID === 'string' ? notification.UserID.trim() : '';
  const notificationId = typeof notification.ID === 'string' ? notification.ID.trim() : '';
  if (ownerUserId.length === 0 || notificationId.length === 0) {
    return null;
  }
  const title = typeof notification.Title === 'string' && notification.Title.trim().length > 0
    ? notification.Title.trim()
    : 'Notification';
  return {
    OwnerUserID: ownerUserId,
    Payload: {
      type: 'notification',
      action,
      notificationId,
      title,
      message: null,
      tag: `mj-notif:${notificationId.toLowerCase()}`,
    },
  };
}

/**
 * Publishes a real-time `PUSH_STATUS_UPDATES` event for a newly created `MJ: User Notifications`
 * record to all open browser tabs (`sessionId: '*'`) owned by `notification.UserID`.
 *
 * Returns `true` when published, or `false` when PubSub is unavailable or the notification is
 * ineligible (missing `UserID` or already read).
 */
export function PublishUserNotificationCreated(
  notification: UserNotificationPushSource,
  pubSub?: PubSubEngine | null,
  hints?: NotificationDeliveryHints | null
): boolean {
  const engine = pubSub ?? PubSubManager.Instance.PubSubEngine;
  if (!engine) {
    return false;
  }
  const built = BuildUserNotificationPushPayload(notification, hints);
  if (!built) {
    return false;
  }
  PublishStatusUpdate(engine, {
    sessionId: '*',
    ownerUserId: built.OwnerUserID,
    message: JSON.stringify(built.Payload),
  });
  return true;
}

/**
 * Publishes a cross-device `'read'` or `'complete'` sync event on `PUSH_STATUS_UPDATES` so
 * connected Browser/Desktop sessions dismiss matching OS notifications and update unread badges.
 */
export function PublishUserNotificationSynced(
  notification: UserNotificationPushSource,
  action: 'read' | 'complete',
  pubSub?: PubSubEngine | null
): boolean {
  const engine = pubSub ?? PubSubManager.Instance.PubSubEngine;
  if (!engine) {
    return false;
  }
  const built = BuildUserNotificationSyncPayload(notification, action);
  if (!built) {
    return false;
  }
  PublishStatusUpdate(engine, {
    sessionId: '*',
    ownerUserId: built.OwnerUserID,
    message: JSON.stringify(built.Payload),
  });
  return true;
}

/**
 * Publishes a `desktopOS`-only notification (when `inApp` was disabled so no `MJ: User Notifications`
 * row was created) over `PUSH_STATUS_UPDATES`.
 */
export function PublishDesktopOSOnlyNotification(
  ownerUserId: string,
  notification: DesktopOSNotification,
  pubSub?: PubSubEngine | null
): boolean {
  const engine = pubSub ?? PubSubManager.Instance.PubSubEngine;
  const trimmedUserId = ownerUserId.trim();
  if (!engine || trimmedUserId.length === 0) {
    return false;
  }
  const payload: UserNotificationPushPayload = {
    type: 'notification',
    action: 'create',
    notificationId: notification.InAppNotificationID ?? '',
    title: notification.Title,
    message: BuildNotificationToastPreview(notification.Message),
    notificationTypeId: notification.NotificationTypeID,
    resourceTypeId: notification.ResourceTypeID,
    resourceRecordId: notification.ResourceRecordID,
    resourceConfiguration: notification.ResourceConfiguration,
    desktopOSEnabled: true,
    desktopActive: notification.DesktopActive ?? false,
    effectivePriority: notification.Priority,
    needsAction: notification.NeedsAction,
    privacyMode: notification.PrivacyMode,
    osTitle: notification.Title,
    osMessage: BuildNotificationToastPreview(notification.Message),
    inboxUrl: notification.InboxUrl,
    tag: notification.Tag,
    desktopOSOnly: true,
  };
  PublishStatusUpdate(engine, {
    sessionId: '*',
    ownerUserId: trimmedUserId,
    message: JSON.stringify(payload),
  });
  return true;
}

const WS_DESKTOP_OS_DISPATCHER_NAME = 'WebSocketPushBridge';

/**
 * Creates a `NotificationDesktopOSDispatcher` for `NotificationEngine` that forwards
 * `desktopOS`-only notifications onto `PUSH_STATUS_UPDATES`. Notifications that also persisted
 * an in-app row are skipped here because `RegisterUserNotificationPushBridge` already emitted
 * the single enriched `action: 'create'` event with `desktopOSEnabled: true`.
 */
export function CreateWebSocketDesktopOSDispatcher(
  pubSub?: PubSubEngine | null
): NotificationDesktopOSDispatcher {
  return {
    Name: WS_DESKTOP_OS_DISPATCHER_NAME,
    async Dispatch(userId: string, notification: DesktopOSNotification): Promise<boolean> {
      if (notification.InAppNotificationID) {
        return true;
      }
      return PublishDesktopOSOnlyNotification(userId, notification, pubSub);
    },
  };
}

/**
 * Determines whether an updated `MJ: User Notifications` entity transitioned to read or
 * action-completed, returning `'complete'`, `'read'`, or `null` for non-dismissal updates.
 */
function resolveNotificationSyncAction(entity: UserNotificationPushSource): 'read' | 'complete' | null {
  if (entity instanceof BaseEntity) {
    const completedField = entity.GetFieldByName('ActionCompletedAt');
    if (completedField?.Dirty && entity.ActionCompletedAt != null && completedField.OldValue == null) {
      return 'complete';
    }
    const unreadField = entity.GetFieldByName('Unread');
    if (unreadField?.Dirty && entity.Unread === false && unreadField.OldValue !== false) {
      return 'read';
    }
    return null;
  }
  if (entity.ActionCompletedAt != null) {
    return 'complete';
  }
  if (entity.Unread === false) {
    return 'read';
  }
  return null;
}

/**
 * Registers the server-wide listener that bridges `MJ: User Notifications` `BaseEntity` save
 * events onto `PUSH_STATUS_UPDATES` (wildcard `sessionId: '*'`, scoped strictly to
 * `ownerUserId: notification.UserID`) and registers the `desktopOS`-only WebSocket dispatcher
 * on `NotificationEngine`.
 *
 * - `save:create`: attaches `NotificationEngine` delivery hints (`desktopOSEnabled`,
 *   `desktopActive`, `privacyMode`, privacy-projected OS text) and publishes `action: 'create'`.
 * - `save:update`: cancels any pending Decision A5 deferred mobile push and publishes
 *   `action: 'read' | 'complete'` when a notification is marked read or completed.
 *
 * Idempotent: calling again replaces any previous registration so listeners never stack.
 */
export function RegisterUserNotificationPushBridge(
  pubSub?: PubSubEngine | null
): UserNotificationPushBridgeHandle {
  activeBridgeSubscription?.unsubscribe();

  const dispatcher = CreateWebSocketDesktopOSDispatcher(pubSub);
  NotificationEngine.Instance.RegisterDesktopOSDispatcher(dispatcher);
  ExpoPushReceiptPoller.Instance.RegisterReceiptFetcher((ticketIds) => GetExpoPushReceipts(ticketIds));
  ExpoPushReceiptPoller.Instance.StartPolling();

  const subscription = MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
    if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
      return;
    }
    const beEvent = event.args as BaseEntityEvent | undefined;
    if (!beEvent || beEvent.type !== 'save') {
      return;
    }
    if (beEvent.baseEntity?.EntityInfo?.Name !== USER_NOTIFICATIONS_ENTITY_NAME) {
      return;
    }
    const entity = beEvent.baseEntity as MJUserNotificationEntity;
    try {
      if (beEvent.saveSubType === 'create') {
        const hints = NotificationEngine.Instance.ConsumeEntityDeliveryHints(beEvent.baseEntity);
        PublishUserNotificationCreated(entity, pubSub, hints);
      } else if (beEvent.saveSubType === 'update') {
        const syncAction = resolveNotificationSyncAction(entity);
        if (syncAction) {
          NotificationEngine.Instance.CancelDeferredPushForNotification(entity.ID);
          PublishUserNotificationSynced(entity, syncAction, pubSub);
          NotificationEngine.Instance.ScheduleSilentNotificationSync(
            entity.UserID,
            entity.ID,
            entity.ContextCurrentUser,
          );
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[UserNotificationPushBridge] Failed to publish real-time user notification push: ${msg}`);
    }
  });

  activeBridgeSubscription = subscription;

  return {
    Dispose(): void {
      subscription.unsubscribe();
      NotificationEngine.Instance.UnregisterDesktopOSDispatcher(WS_DESKTOP_OS_DISPATCHER_NAME);
      NotificationEngine.Instance.ClearPendingSilentSyncs();
      ExpoPushReceiptPoller.Instance.StopPolling();
      ExpoPushReceiptPoller.Instance.RegisterReceiptFetcher(null);
      if (activeBridgeSubscription === subscription) {
        activeBridgeSubscription = null;
      }
    },
  };
}
