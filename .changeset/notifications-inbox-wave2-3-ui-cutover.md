---
"@memberjunction/inbox-core": minor
"@memberjunction/notifications-core": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-notifications": minor
"@memberjunction/global": minor
---

Waves 2–3 of Notifications in Unified Inbox:
- Added Unified Inbox built-in views (`Needs you`, `Notifications`, `Unread`), collapsible pinned `Needs you` section above chronological `Just so you know` items, `?notification=<id>` deep-link handling with fail-closed unavailable and resolved/expired states, `@RegisterClass(BaseNotificationCardComponent)` override support + L1 `MJNotificationCardController` & `MJAgentRequestFormController` mounting, and a clean dismissible zero-accounts banner persisted via `UserInfoEngine`.
- Added Admin Notification Email & Brand Kit Preview + Test Send studio (`NotificationEmailPreviewComponent`) in the Communications dashboard.
- Cut over the Explorer header bell to auto-adopt the Inbox app for the session and jump directly to Unified Inbox (`?view=notifications`) with unread-notification-only badge counting; retired `UserNotificationsComponent` and `NotificationPopoverComponent`; converted `NotificationsResource` into a compatibility redirect shim; updated Home Notifications Summary widget, guided tour metadata (`core.shell.notifications` + `inbox.connect-accounts`), and MobileApp (`Inbox.ListFeed` / `Inbox.GetNotification` replacing `MapUserNotificationToInboxThread`).
- Added CI source guard `NotificationWriterCompliance.test.ts` wired into `check:guards` blocking direct `GetEntityObject('MJ: User Notifications')` writes outside `NotificationEngine`.
