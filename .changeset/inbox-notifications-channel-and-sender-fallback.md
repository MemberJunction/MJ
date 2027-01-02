---
"@memberjunction/inbox-core": patch
"@memberjunction/communication-ms-graph": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix two Unified Inbox defects:

1. **Notifications channel showing `Inbox 0` / `All caught up`**: Check notifications scope (`IsNotificationsChannelID`, `view === 'notifications'`, `INBOX_NOTIFICATIONS_ACCOUNT_ID`) before user-view/account guards in `mergeNotificationThreadsForScope` and `computeEffectiveTotalCount`, restrict notification exclusion to custom `MJ: User Views` (`IsCustom === true`) so standard built-in views (`Inbox`, `Needs you`, `Unread`) still merge notifications, and reset incompatible stream filters (`HasAttachmentsOnly` / non-notification views) when switching to the Notifications channel.
2. **Outlook automatic replies stuck on `(Sender loading...)` with `(L` avatar**: Fall back cleanly from `from` to `sender` and `replyTo` in MSGraph and inbox-server sync (plus `internetMessageHeaders` when present on a provider payload); accept null `OutboxState`, run a bounded narrow sender backfill only for threads missing rows from the primary summary batch, and fall back across thread messages without misattributing recipients in `buildThreadSummaries`; and replace `'(Sender loading...)'` in the client adapter and L1 DOM helpers with clean fallback labels (`Automatic Reply`, `System Notification`, `Unknown sender`), clean icon avatars, UUID-safe display names, and punctuation-safe `ExtractInitials`.
