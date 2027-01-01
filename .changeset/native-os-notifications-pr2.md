---
"@memberjunction/communication-web-push": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/notifications": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-app": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-service-worker": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-notifications": minor
---

Native OS Notifications PR 2: add `@memberjunction/communication-web-push` (RFC 8291 aes128gcm + RFC 8292 VAPID provider with push-host allowlist, DNS public-IP SSRF guard, redirect blocking, payload compaction, and HTTP 404/410 auto-deactivation), seed `"Web Push"` communication provider metadata, wire closed-tab Browser Web Push into `NotificationEngine`, prevent shared-browser cross-user Web Push takeover in `MJUserPushDeviceEntityServer`, expose `GetNotificationClientConfig` & `ReportNotificationClientPresence` in `MJServer`, wire `mj-push-sw.js` in `MJExplorer` with focused-tab suppression, await Web Push unsubscribe on sign-out, re-mount `<mj-os-notification-permission-banner>` in Unified Inbox with per-browser denied recovery tips, standardize click-through to `/app/inbox?notification=<id>`, and add separate Desktop/Browser OS vs Mobile Push toggles, Quiet Hours, Privacy Mode, Smart Suppression, and Registered Devices management to `NotificationPreferencesComponent`.
