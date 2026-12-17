import { BaseEntity, BaseEntityEvent, LogError } from '@memberjunction/core';
import type { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, SafeJSONParse } from '@memberjunction/global';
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
>;

/**
 * JSON wire payload pushed on `PUSH_STATUS_UPDATES` whenever a new unread
 * `MJ: User Notifications` record is created on the server.
 *
 * Delivered with `sessionId: '*'` and `ownerUserId: notification.UserID`, so
 * `StatusUpdatesFilter` routes it to every open browser tab of the recipient user
 * (and across replicas via Redis fan-out) while strictly blocking all other users.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserNotificationPushPayload {
  type: 'notification';
  action: 'create';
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
  notification: UserNotificationPushSource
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

  const payload: UserNotificationPushPayload = {
    type: 'notification',
    action: 'create',
    notificationId: typeof notification.ID === 'string' ? notification.ID : '',
    title,
    message: BuildNotificationToastPreview(notification.Message),
  };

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
 * Publishes a real-time `PUSH_STATUS_UPDATES` event for a newly created `MJ: User Notifications`
 * record to all open browser tabs (`sessionId: '*'`) owned by `notification.UserID`.
 *
 * Returns `true` when published, or `false` when PubSub is unavailable or the notification is
 * ineligible (missing `UserID` or already read).
 */
export function PublishUserNotificationCreated(
  notification: UserNotificationPushSource,
  pubSub?: PubSubEngine | null
): boolean {
  const engine = pubSub ?? PubSubManager.Instance.PubSubEngine;
  if (!engine) {
    return false;
  }
  const built = BuildUserNotificationPushPayload(notification);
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
 * Registers the server-wide listener that bridges newly created `MJ: User Notifications`
 * `BaseEntity` save events onto `PUSH_STATUS_UPDATES` (wildcard `sessionId: '*'`, scoped
 * strictly to `ownerUserId: notification.UserID`).
 *
 * Covers every server-side notification creator in one place — `NotificationEngine`,
 * `UserRoutineDispatcherDriver` (including raw fallback), `NotificationManager`,
 * `RunAIAgentResolver`, share notifications, and GraphQL mutations.
 *
 * Idempotent: calling again replaces any previous registration so listeners never stack.
 */
export function RegisterUserNotificationPushBridge(
  pubSub?: PubSubEngine | null
): UserNotificationPushBridgeHandle {
  activeBridgeSubscription?.unsubscribe();

  const subscription = MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
    if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
      return;
    }
    const beEvent = event.args as BaseEntityEvent | undefined;
    if (!beEvent || beEvent.type !== 'save' || beEvent.saveSubType !== 'create') {
      return;
    }
    if (beEvent.baseEntity?.EntityInfo?.Name !== USER_NOTIFICATIONS_ENTITY_NAME) {
      return;
    }
    try {
      PublishUserNotificationCreated(beEvent.baseEntity as MJUserNotificationEntity, pubSub);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[UserNotificationPushBridge] Failed to publish real-time user notification push: ${msg}`);
    }
  });

  activeBridgeSubscription = subscription;

  return {
    Dispose(): void {
      subscription.unsubscribe();
      if (activeBridgeSubscription === subscription) {
        activeBridgeSubscription = null;
      }
    },
  };
}
