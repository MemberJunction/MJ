/** Output of `Inbox.PreviewNotificationEmail` — rendered HTML/text preview, resolved brand kit metadata, and readiness diagnostics. */
export interface InboxPreviewNotificationEmailOutput {
  /** Rendered email subject line. */
  Subject: string;
  /** Rendered inline-CSS dark-mode-safe HTML email body. */
  HtmlBody: string;
  /** Rendered plain-text fallback email body. */
  TextBody: string;
  /** Resolved Brand Kit name (or 'Neutral Fallback' when none configured). */
  ResolvedBrandKitName: string;
  /** Resolved Brand Kit ID, or null when using neutral fallback. */
  ResolvedBrandKitID?: string | null;
  /** How the Brand Kit was selected ('type' | 'company' | 'org' | 'override' | 'fallback'). */
  BrandKitResolutionSource: 'type' | 'company' | 'org' | 'override' | 'fallback';
  /** Non-fatal warnings (for example SVG logo email compatibility warning or missing APP_BASE_URL). */
  Warnings: string[];
  /** Resolved public base URL or null when APP_BASE_URL is unset. */
  ResolvedAppBaseUrl?: string | null;
  /** Number of active users with a saved Microsoft Teams conversation reference for proactive DMs. */
  TeamsReachableUserCount: number;
  /** Total number of active users. */
  TotalActiveUserCount: number;
}
