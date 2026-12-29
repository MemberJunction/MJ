---
"@memberjunction/ng-notifications": patch
"@memberjunction/ng-explorer-service-worker": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-settings": patch
"@memberjunction/ng-conversations": patch
---

Add generic Browser + Desktop OS notifications primitive, permission UX, `PushEnabled` channel controls, and Web Push Service Worker handlers:

- **`@memberjunction/ng-notifications`**: Introduce `OSNotificationService` implementing the L0 `IOSNotificationHostAdapter` contract with automatic host selection across Electron (`window.mjDesktopBridge.Notifications`), Browser Web Notifications + Service Worker `showNotification` + App Badging API, and unsupported/SSR no-op fallback. Enforce unfocused-only dispatch gating (preventing duplicate in-app toast + OS banner spam while the tab is focused unless `ForceOS: true`), persist opt-in/pause and banner dismissal via `UserInfoEngine.Instance` (`MJ: User Settings`), bridge `MJNotificationService` server pushes to unfocused OS banners, add `SubscribeWebPush(vapidPublicKey)` persisting `WebPush` subscriptions to `MJ: User Push Devices`, and ship the standalone `<mj-os-notification-permission-banner>` component (`banner` and `settings` modes).
- **`@memberjunction/ng-explorer-core`**: Embed `<mj-os-notification-permission-banner Mode="banner">` in the Notification Bell popover (never cold-prompting on load), sync unread notification counts to OS dock/app-icon badges in `ShellComponent`, route OS notification click deep links via `NavigateToOSNotificationDeepLink` through `NavigationService`, and include the `Push` channel in profile notification switches.
- **`@memberjunction/ng-explorer-settings`**: Embed `<mj-os-notification-permission-banner Mode="settings">` in `NotificationPreferencesComponent` showing exact permission status (`Not enabled` / `Enabled` / `Paused` / `Blocked in browser settings`) and expose the per-type `Push` (`PushEnabled`) delivery channel toggle alongside `In-App`, `Email`, `SMS`, and `Chat Apps`.
- **`@memberjunction/ng-explorer-service-worker`**: Add strongly-typed `push` and `notificationclick` Service Worker handlers (`ParseWebPushPayload`, `ResolveSafeServiceWorkerTargetUrl`, `HandleServiceWorkerPushEvent`, `HandleServiceWorkerNotificationClickEvent`, `RegisterWebPushServiceWorkerListeners`), composable `mj-push-sw.js` entry script, and `AdaptOSNotificationHostToShell` bridge.
- **`@memberjunction/ng-conversations`**: Remove the duplicate unwired `notification.service.ts` and update `ConversationListComponent` to dismiss conversation OS notifications via `OSNotificationService`.
