import type { UserInfo } from '@memberjunction/core';
import type { NotificationScope } from './scoped-notification-config-resolver';

/**
 * Individual channel settings for notification delivery.
 * Each channel can be independently enabled or disabled.
 */
export interface DeliveryChannels {
  /**
   * Whether in-app notifications are enabled
   */
  inApp: boolean;

  /**
   * Whether email notifications are enabled
   */
  email: boolean;

  /**
   * Whether SMS notifications are enabled
   */
  sms: boolean;

  /**
   * Whether a direct message from each registered chat app (such as Microsoft Teams) is enabled.
   * Omitted means off.
   */
  messaging?: boolean;

  /**
   * Whether mobile/web push notifications (via `MJ: User Push Devices` and configured push provider)
   * are enabled. Omitted means off.
   */
  push?: boolean;

  /**
   * Whether desktop/browser OS-level notifications are enabled (hook consumed by Slice 1B).
   * Omitted means off.
   */
  desktopOS?: boolean;
}

/** A notification delivered to a messaging app (direct message or channel post). */
export interface MessagingNotification {
  /** Short notification title. */
  Title: string;
  /** Full notification message. */
  Message: string;
  /** Name of the notification type, for example 'Agent Completion'. */
  TypeName: string;
  /** Optional source entity name, for example 'MJ: Scheduled Jobs'. */
  ResourceEntityName?: string;
  /** Optional source record ID for linking replies or threads. */
  ResourceRecordID?: string;
  /** Optional structured navigation context. */
  ResourceConfiguration?: Record<string, unknown>;
}

/** A channel or group chat destination matched from `MJ: Scoped Notification Targets`. */
export interface ChannelNotificationTarget {
  ID: string;
  MessagingAppID: string;
  ExternalTargetID: string;
  DisplayName?: string | null;
}

/**
 * A messaging integration that sends notifications as user direct messages and/or channel posts.
 * Register one with `NotificationEngine.Instance.RegisterMessagingSender`.
 */
export interface NotificationMessagingSender {
  /** Name of the messaging platform, for example 'Microsoft Teams' or 'Slack'. */
  readonly PlatformName: string;

  /**
   * Sends the notification to the user as a direct message.
   *
   * @returns `true` when accepted; `false` when it could not be sent (for example, no saved DM reference).
   */
  SendNotification(user: UserInfo, notification: MessagingNotification): Promise<boolean>;

  /** Returns true when this sender owns the given MessagingAppID. */
  CanSendForApp?(messagingAppID: string): boolean;

  /** Sends the notification to a channel or group chat destination. */
  SendChannelNotification?(target: ChannelNotificationTarget, notification: MessagingNotification): Promise<boolean>;
}

/**
 * Payload passed to registered desktop/browser OS notification dispatchers
 * (consumed by Slice 1B real-time OS notification bridge).
 */
export interface DesktopOSNotification {
  /** Short notification heading. */
  Title: string;
  /** Notification body text. */
  Message: string;
  /** Name of the notification type, for example 'Agent Completion'. */
  TypeName: string;
  /** Optional ID of the created in-app notification row when in-app also ran. */
  InAppNotificationID?: string;
  /** Optional deduplication tag. */
  Tag?: string;
  /** Optional source entity name for deep linking. */
  ResourceEntityName?: string;
  /** Optional resource type ID for deep linking. */
  ResourceTypeID?: string;
  /** Optional source record ID for deep linking. */
  ResourceRecordID?: string;
  /** Optional structured navigation context. */
  ResourceConfiguration?: Record<string, unknown>;
}

/**
 * Server-side hook for delivering notifications on the `desktopOS` channel
 * (e.g. forwarding to connected Desktop/Browser clients over WebSocket).
 * Register via `NotificationEngine.Instance.RegisterDesktopOSDispatcher`.
 */
export interface NotificationDesktopOSDispatcher {
  /** Unique dispatcher name (e.g. 'WebSocketPushBridge'). */
  readonly Name: string;

  /**
   * Dispatches an OS-level notification for the recipient user.
   * @returns `true` when accepted for delivery.
   */
  Dispatch(userId: string, notification: DesktopOSNotification, contextUser: UserInfo): Promise<boolean>;
}

/**
 * Outcome summary returned by {@link NotificationEngine.DispatchPushNotifications}.
 */
export interface PushDispatchResult {
  /** Number of push device deliveries attempted. */
  Attempted: number;
  /** Number of push device deliveries accepted by the provider. */
  Succeeded: number;
  /** Number of push devices marked inactive (`IsActive = false`) after `DeviceNotRegistered`. */
  Deactivated: number;
  /** Number of legacy `MJ: User Settings` (`mobile.pushDeviceToken`) fallback tokens attempted. */
  LegacyFallbackAttempted: number;
  /** Non-fatal error messages captured during push delivery. */
  Errors: string[];
}

/**
 * Parameters for sending a notification through the unified notification system
 */
export interface SendNotificationParams {
  /**
   * User ID to send personal notifications to. Optional when delivering solely to scoped channel targets.
   */
  userId?: string;

  /**
   * Notification type name (e.g., 'Agent Completion') or UUID
   */
  typeNameOrId: string;

  /**
   * Short notification title (used for in-app and email subject)
   */
  title: string;

  /**
   * Full notification message (used for in-app display)
   */
  message: string;

  /**
   * Optional resource entity name for linking channel alert threads back to a record.
   */
  resourceEntityName?: string;

  /**
   * Optional resource type ID for linking notification to a specific resource
   */
  resourceTypeId?: string;

  /**
   * Optional resource record ID for linking notification to a specific record
   */
  resourceRecordId?: string;

  /**
   * Optional navigation context stored as JSON (conversation ID, artifact details, etc.)
   */
  resourceConfiguration?: any;

  /**
   * Data object for template rendering (email/SMS templates)
   */
  templateData?: Record<string, any>;

  /**
   * Force specific delivery channels, overriding user preferences and type defaults.
   * When specified, these channels are used instead of resolving from preferences.
   */
  forceDeliveryChannels?: DeliveryChannels;

  /**
   * A **ceiling** on delivery, applied last — after preferences, type defaults, and
   * `forceDeliveryChannels`. Only an explicit `false` restricts a channel; `true` and
   * `undefined` leave it to normal resolution.
   *
   * This exists for callers that carry their own per-record channel toggles — a Scheduled Job's
   * `NotifyViaEmail`/`NotifyViaInApp`, a User Routine's equivalents — where two different people
   * have a say: the person who configured the job chose which channels it may use, and the
   * recipient chose which channels they want. Composing them is an intersection, and neither
   * existing knob expresses it. `forceDeliveryChannels` would let the job override the
   * recipient's opt-out, and omitting the toggles entirely would let a channel the job never
   * asked for fire off a type default.
   *
   * Because it can only subtract, a caller cannot use this to escalate past a preference —
   * which is the property that makes it safe to expose.
   */
  allowedDeliveryChannels?: Partial<DeliveryChannels>;

  /**
   * The scope the notice is sent in, for `MJ: Scoped Notification Configs`: the caller's primary record (its
   * application, say) and named secondary dimensions such as `origin`. The engine adds the recipient and the
   * recipient's roles as scopes itself. Omit it and only global rows apply.
   */
  scope?: NotificationScope;
  /** Optional MJ: Communication Senders ID overriding the default email notification sender. */
  senderId?: string;
}

/**
 * Result of sending a notification
 */
export interface NotificationResult {
  /**
   * Whether the notification operation succeeded overall
   */
  success: boolean;

  /**
   * ID of the created in-app notification (if created)
   */
  inAppNotificationId?: string;

  /**
   * Whether email was sent successfully
   */
  emailSent?: boolean;

  /**
   * Whether SMS was sent successfully
   */
  smsSent?: boolean;

  /**
   * Whether the notification was given to at least one registered messaging sender (DM or channel target)
   */
  messagingSent?: boolean;

  /**
   * Whether the notification was dispatched to at least one matching `MJ: Scoped Notification Targets` destination
   */
  channelNotificationsSent?: boolean;

  /**
   * Whether mobile/web push delivery was initiated
   */
  pushSent?: boolean;

  /**
   * Whether desktop/browser OS notification dispatch was initiated via registered dispatchers
   */
  desktopOSSent?: boolean;

  /**
   * Actual delivery channels used (after resolving preferences)
   */
  deliveryChannels: DeliveryChannels;

  /**
   * Any errors that occurred during notification delivery
   */
  errors?: string[];
}
