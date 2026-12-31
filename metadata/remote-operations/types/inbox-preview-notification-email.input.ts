/** Input for `Inbox.PreviewNotificationEmail` — admin preview of branded notification email & delivery readiness. */
export interface InboxPreviewNotificationEmailInput {
  /** Optional `MJ: User Notification Types` ID or Name to preview. */
  NotificationTypeIDOrName?: string;
  /** Optional explicit `MJ: Brand Kits` ID override for preview. */
  BrandKitID?: string | null;
  /** Optional sample subject/title override. */
  SampleTitle?: string;
  /** Optional sample body message override. */
  SampleMessage?: string;
  /** Optional override for whether Brand Kit wrapper is applied. */
  WrapInBrandKit?: boolean;
}
