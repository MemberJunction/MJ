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
- Added `Notifications` as a native always-active built-in Left Rail channel inside the standard 3-pane Unified Inbox (`MJInboxWorkspaceController` / `MJInboxConnectedWorkspaceComponent`) alongside Outlook, Teams, Slack, and Collaboration, feeding notifications into the existing Middle List row grammar with a collapsible pinned `Needs you` section above chronological items and plugging `MJNotificationCardController` + `MJAgentRequestFormController` (or `@RegisterClass(BaseNotificationCardComponent)` overrides) directly into the existing Right Reading Pane with a native reader toolbar, `?notification=<id>` fail-closed deep-link handling, and a subtle dismissible zero-accounts Connect Account banner persisted via `UserInfoEngine`.
- Added Admin Notification Email & Brand Kit Preview + Test Send studio (`NotificationEmailPreviewComponent`) in the Communications dashboard.
- Cut over the Explorer header bell to auto-adopt the Inbox app for the session and jump directly to Unified Inbox (`?view=notifications` / `?channel=notifications`) with unread-notification-only badge counting; retired `UserNotificationsComponent` and `NotificationPopoverComponent`; converted `NotificationsResource` into a compatibility redirect shim; updated Home Notifications Summary widget, guided tour metadata (`core.shell.notifications` + `comm.inbox-connect-accounts`), and MobileApp (`Inbox.ListFeed` / `Inbox.GetNotification` replacing `MapUserNotificationToInboxThread`).
- Added CI source guard `NotificationWriterCompliance.test.ts` wired into `check:guards` blocking direct `GetEntityObject('MJ: User Notifications')` writes outside `NotificationEngine`.
