/** Input for `Inbox.SendTestNotificationEmail` — sends a test notification to the calling admin user. */
export interface InboxSendTestNotificationEmailInput {
  /** `MJ: User Notification Types` ID or Name to test. */
  NotificationTypeIDOrName: string;
  /** Delivery channels to test ('inApp' | 'email' | 'messaging'). */
  Channels: ('inApp' | 'email' | 'messaging')[];
  /** Optional explicit `MJ: Brand Kits` ID override for email wrapping. */
  BrandKitID?: string | null;
  /** Optional `MJ: Inbox Accounts` ID for testing Agent Inbox sender mode. */
  AgentInboxAccountID?: string | null;
  /** Optional sample title override. */
  SampleTitle?: string;
  /** Optional sample message override. */
  SampleMessage?: string;
}
