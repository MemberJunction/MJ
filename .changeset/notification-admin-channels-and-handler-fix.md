---
"@memberjunction/notifications": patch
"@memberjunction/inbox-server": patch
"@memberjunction/server": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/integration-test-suite": patch
---

Add the Admin Notification Channels & Outbound Setup panel in the Communication Admin dashboard (alongside Branded Email Preview) with live secret-free channel readiness diagnostics (Email + APP_BASE_URL health + Agent Inbox sender selector, Microsoft Teams, Slack, Browser Web Push VAPID, Mobile Push Expo APNs/FCM, SMS), an inline `BaseEntity`-backed Per-Type Channel Defaults Matrix for `MJ: User Notification Types`, and one-click multi-channel live test delivery (`GetNotificationAdminChannelsStatus` and `SendNotificationChannelTest`). Align `agentRequestNotificationHandler.ts` to emit the seeded `'Agent Feedback Request'` notification type.
