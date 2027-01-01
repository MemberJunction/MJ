---
"@memberjunction/communication-expo-push": patch
"@memberjunction/notifications": patch
"@memberjunction/server": patch
"@memberjunction/mobile-app": patch
---

Native OS Notifications PR 4: add iOS `remote-notification` background mode and Android `POST_NOTIFICATIONS` permission to `MobileApp/app.json`, register 3 Android notification channels (`mj-high`, `mj-default`, `mj-low`), map `Low`/`Normal`/`High`/`NeedsAction` onto Expo priority, Android channel, sound, and iOS `interruptionLevel`, extend `ExpoPushProvider` with `interruptionLevel`, `categoryId`, `_contentAvailable`, `collapseId`, ticket ID capture, and `GetExpoPushReceipts`, add `ExpoPushReceiptPoller` for async `DeviceNotRegistered` auto-deactivation, compute authoritative unread `pushBadge` counts and throttled silent push dismissal on read/complete, wire `addPushTokenListener`, `DeviceName`, `setBadgeCountAsync`, and `/inbox?notificationId=<id>` deep-link routing in `MobileApp`.
