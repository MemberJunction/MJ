---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/notifications": minor
"@memberjunction/messaging-adapters": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/integration-test-suite": minor
---

Notifications have a new Messaging channel: a direct message from a connected chat app, such as Microsoft Teams. It works like the in-app, email and SMS channels. New columns: `DefaultMessaging` on `MJ: User Notification Types` (default off), `MessagingEnabled` on `MJ: User Notification Preferences`, and `Messaging` (Allow or Deny) on `MJ: Scoped Notification Configs`. A chat app registers with `NotificationEngine.Instance.RegisterMessagingSender`; the engine sends to each registered chat app without waiting, and `NotificationResult.messagingSent` tells whether one got the notification. The Teams extension registers `TeamsNotificationSender` at startup and sends to the user's Teams DM. `TeamsNotificationForwarder` and the `ForwardNotificationsToDM` setting are removed. A scheduled job sends a chat app direct message only when it sends in-app notifications. The notification settings in MJ Explorer have a Chat Apps checkbox for each type. It shows only when the server has a chat app: the new `Notifications.ListChatApps` remote operation returns the names of the registered chat apps. The seeded scoped config that silences grants written by the system user now also denies the Messaging channel. The PostgreSQL migration is made at release time.
