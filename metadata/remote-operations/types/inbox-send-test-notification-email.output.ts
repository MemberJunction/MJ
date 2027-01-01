/** Output of `Inbox.SendTestNotificationEmail`. */
export interface InboxSendTestNotificationEmailOutput {
  /** True when at least one requested channel succeeded without fatal error. */
  Success: boolean;
  /** Created in-app notification ID if in-app channel ran. */
  InAppNotificationID?: string | null;
  /** Whether email delivery succeeded. */
  EmailSent: boolean;
  /** Whether messaging (Teams/Slack) delivery succeeded. */
  MessagingSent: boolean;
  /** Any non-fatal or fatal delivery errors reported by NotificationEngine. */
  Errors: string[];
}
