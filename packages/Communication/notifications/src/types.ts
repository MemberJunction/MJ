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
   * Actual delivery channels used (after resolving preferences)
   */
  deliveryChannels: DeliveryChannels;

  /**
   * Any errors that occurred during notification delivery
   */
  errors?: string[];
}
