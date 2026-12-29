---
"@memberjunction/core": minor
"@memberjunction/communication-ms-graph": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-inbox-workspace": minor
---

Unified Inbox Live UX Wave 2 improvements:

1. **Inline Markdown shortcuts & outbound HTML normalization:** Live composer shortcuts for `` `code` ``, ```` ```code``` ````, `**bold**`, and `*italic*` plus outbound HTML normalization (`NormalizeOutboundInboxHtml`) so code pills render cleanly in Inbox bubbles and Microsoft Teams/Outlook/Gmail recipients.
2. **Outlook attachment metadata fix, auto-backfill & tight email height:** Fixed Microsoft Graph OData v4 `$select` to use `microsoft.graph.fileAttachment/contentId` (with base-`$select` HTTP 400 fallback, `LogError` logging, `Prefer: IdType="ImmutableId"`, Shared Mailbox attachment wiring, and automatic `AttachmentsJSON IS NULL` backfill) and eliminated excess blank vertical space at the bottom of HTML emails.
3. **Compact queued message cards:** Removed excess shaded highlight padding and empty height on pending/undo-window email and chat cards.
4. **Fail-closed Outlook Email reactions:** `OutlookGraphInboxProvider` and `SharedMailboxInboxProvider` now report `{ Supported: false }` for email reactions (eliminating Graph HTTP 400 `/setReaction` errors) while keeping Teams, Slack, and MJ Collaboration reactions active.
5. **Outlook-style linger before marking read (`AutoMarkReadDelaySeconds`):** Configurable cancellable linger timer (default `2s`; `Instant`, `1s`, `2s`, `3s`, `5s`, `10s`) persisted via `UserInfoEngine` (`InboxUserSettings`).
6. **Teams-style document thumbnail cards & slide-in side-by-side preview pane:** Upgraded attachment cards with lazy Graph DriveItem / raster thumbnails backed by a per-user `UserScopedCacheKey` LRU server cache (`Inbox.GetAttachmentContent` `Variant: 'thumbnail'`) and a resizable slide-in side-by-side document preview pane.
7. **Sync lookback window + org governance cap:** Added per-account `SyncLookbackDays` presets (`7d`, `30d`, `90d`, `1 year`) and on-demand "Load older history" backfill across Outlook, Shared Mailbox, Teams, Gmail, and Slack, strictly clamped server-side by the new `MJ: Application Settings` key `Inbox.MaxSyncLookbackDays` (seeded default `365`).
