---
"@memberjunction/communication-expo-push": patch
"@memberjunction/notifications": patch
"@memberjunction/server": patch
"@memberjunction/mobile-app": patch
---

Native OS Notifications PR 4: add iOS `remote-notification` background mode, iOS `com.apple.developer.usernotifications.time-sensitive` entitlement, and Android `POST_NOTIFICATIONS` permission to `MobileApp/app.json`, register 3 Android notification channels (`mj-high`, `mj-default`, `mj-low`), map `Low`/`Normal`/`High`/`NeedsAction` onto Expo priority, Android channel, sound, and iOS `interruptionLevel`, extend `ExpoPushProvider` with `interruptionLevel`, `categoryId`, `_contentAvailable`, `ProviderMessageID` ticket capture, and `GetExpoPushReceipts`, add `ExpoPushReceiptPoller` for async `DeviceNotRegistered` auto-deactivation (preserving partial batch receipts), compute authoritative unread `pushBadge` counts and coalesced `clearNotificationIds` silent push dismissal on read/complete, wire an `expo-task-manager` background notification sync task (`Notifications.registerTaskAsync`), `addPushTokenListener`, `DeviceName`, authoritative `setBadgeCountAsync`, and `/inbox?notificationId=<id>` deep-link fallback in `MobileApp`.
