---
"@memberjunction/notifications-core": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/notifications": patch
"@memberjunction/messaging-adapters": patch
"@memberjunction/ai-agents": patch
"@memberjunction/inbox-server": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-notifications": patch
---

Notifications in the Unified Inbox (Wave 1): introduce L0/L1 `@memberjunction/notifications-core` card driver contracts and DOM controllers, add zero-copy `Inbox.ListFeed` / `Inbox.GetNotification` / admin `Inbox.PreviewNotificationEmail` & `Inbox.SendTestNotificationEmail` remote operations with HMAC-verified single-message email deduplication, wire `MJAIAgentRequestEntityServer` lifecycle & Canon steward notifications, add admin-configurable Role share fan-out (failing closed on settings read error), remove localhost notification URL fallbacks in favor of `ResolveAppBaseUrl()`, add Brand Kit `ExternalURL` SSRF/image validation + inline-CSS dark-mode Brand Kit email wrapper (with opt-in `notifications.allowFallbackEmailWithoutTemplate` / `NOTIFICATION_ALLOW_FALLBACK_EMAIL` preserving legacy no-template no-op behavior by default) + Teams/Slack deep links, and preserve & restore post-login return URLs across OAuth redirects.
