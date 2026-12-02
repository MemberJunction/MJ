---
"@memberjunction/core": patch
"@memberjunction/server": patch
"@memberjunction/ng-notifications": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
---

Wire real-time server-to-client UI notification push for all newly created `MJ: User Notifications` records and fix `BaseEngine.GetProviderInstance` wiping existing singleton observable registries.

- Fix `BaseEngine.GetProviderInstance` (`@memberjunction/core`) to reuse the existing `BaseSingleton` instance instead of calling `new subclassConstructor()`, which previously re-ran `BaseEngine` field initializers on the existing singleton and wiped `_propertySubjects` / `_dataChange$` (orphaning `MJNotificationService.Notifications$` and `UserInfoEngine.UserApplications$` so the shell notification bell badge never updated). Add optional `bypassCache` parameter to `BaseEngine.RefreshItem` so push-triggered notification refreshes never race `CACHE_INVALIDATION`.

- Add `UserNotificationPushBridge` in `@memberjunction/server` (registered during `serve()`) so every server-side `MJ: User Notifications` creation — including `NotificationEngine`, `UserRoutineDispatcherDriver` (including raw fallback), `NotificationManager`, share notifications, and `RunAIAgentResolver` — publishes a `type: 'notification', action: 'create'` event onto `PUSH_STATUS_UPDATES` with `sessionId: '*'` and `ownerUserId: notification.UserID`, reaching all open browser tabs of the recipient user across replicas while `StatusUpdatesFilter` strictly enforces per-user isolation. Remove duplicate single-tab manual publishes in `RunAIAgentResolver`.
- Update `MJNotificationService` (`@memberjunction/ng-notifications`) to deduplicate pushed notifications by `notificationId` (and suppress echo duplicates when the current tab creates a notification), render immediate rich toasts for background `UserRoutine` and other server notifications while preserving interactive `agent-completion` deferral/deduplication, and expose `OnPushNotificationClick`.
- Add `HandlePushNotificationToastClick` in `@memberjunction/ng-explorer-core` and wire `OnPushNotificationClick` in `MJExplorerAppComponent` (`@memberjunction/ng-explorer-app`) so clicking any live notification toast marks it read and navigates directly to its target (routine conversation, agent conversation, agent request, meeting, or resource).
