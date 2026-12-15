import type { NotificationScope } from './scoped-notification-config-resolver';

/**
 * Individual channel settings for notification delivery.
 * Each channel can be independently enabled or disabled.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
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
}

/**
 * Parameters for sending a notification through the unified notification system
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SendNotificationParams {
  /**
   * User ID to send notification to
   */
  userId: string;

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
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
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
   * Actual delivery channels used (after resolving preferences)
   */
  deliveryChannels: DeliveryChannels;

  /**
   * Any errors that occurred during notification delivery
   */
  errors?: string[];
}
