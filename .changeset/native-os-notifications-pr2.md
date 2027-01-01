---
"@memberjunction/communication-web-push": patch
"@memberjunction/notifications": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-explorer-service-worker": patch
"@memberjunction/ng-explorer-settings": patch
"@memberjunction/ng-notifications": patch
---

Native OS Notifications PR 2: add `@memberjunction/communication-web-push` (RFC 8291 aes128gcm + RFC 8292 VAPID provider with HTTP 404/410 auto-deactivation), wire closed-tab Browser Web Push into `NotificationEngine`, expose `GetNotificationClientConfig` & `ReportNotificationClientPresence` in `MJServer`, wire `mj-push-sw.js` in `MJExplorer` with focused-tab suppression and silent dismissal, re-mount `<mj-os-notification-permission-banner>` in Unified Inbox with per-browser denied recovery tips and sign-out unsubscribe, standardize click-through to `/app/inbox?notification=<id>`, and add separate Desktop/Browser OS vs Mobile Push toggles, Quiet Hours, Privacy Mode, Smart Suppression, and Registered Devices management to `NotificationPreferencesComponent`.
