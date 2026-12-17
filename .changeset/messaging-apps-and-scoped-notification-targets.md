---
'@memberjunction/core': minor
'@memberjunction/core-entities': minor
'@memberjunction/credentials': minor
'@memberjunction/export-engine': patch
'@memberjunction/messaging-adapters': minor
'@memberjunction/notifications': minor
'@memberjunction/scheduling-engine': minor
'@memberjunction/server': minor
'@memberjunction/teams-app-manifest': minor
'@memberjunction/cli': minor
'@memberjunction/ng-messaging-apps': minor
'@memberjunction/ng-dashboards': minor
'@memberjunction/ng-explorer-core': minor
'@memberjunction/ng-explorer-settings': minor
'@memberjunction/ng-core-entity-forms': minor
'@memberjunction/integration-test-suite': minor
'@memberjunction/ng-bootstrap': minor
'@memberjunction/ng-bootstrap-lite': minor
'@memberjunction/server-bootstrap': minor
'@memberjunction/server-bootstrap-lite': minor
---

Add normalized external messaging app hosting (`MJ: Messaging Apps`, `MJ: Messaging App Agents`) and scoped channel notification routing (`MJ: Scoped Notification Targets`), plus the `Messaging` direct-message channel across user notification types, preferences, and scoped notification configs.

- **Normalized schema:** `MessagingApp` links to `CommunicationProvider` (seeded with `Microsoft Teams` and `Slack` under the `Messaging` base message type) and stores encrypted secrets in `Credential`. `MessagingAppAgent` maps N:M agent assignments for `Assigned Agents` apps. `ScopedNotificationTarget` routes notification types and scoped entity records (such as failed scheduled job runs) to external chat channels without adding platform-specific columns to `ScheduledJob`.
- **Unified runtime & notifications:** `NotificationEngine` loads `MJ: Scoped Notification Targets` and dispatches both personal DMs and scoped channel alerts through a unified `MessagingNotificationSender` for Teams and Slack. `ScheduledJobEngine` and `NotificationManager` pass job scope and run status to `NotificationEngine`.
- **4 Remote Operations:** `MessagingApps.GetStatus`, `MessagingApps.VerifyCredentials`, `MessagingApps.Save`, and `MessagingApps.BuildManifest`. Deleting an app uses standard entity `Delete()` with cascade cleanup of child assignments, targets, and unreferenced credentials.
- **Explorer UI & CLI:** `@memberjunction/ng-messaging-apps` powers the Agent Relay Microsoft Teams and Slack pages and the AI Agent publish buttons. `mj teams manifest` builds Teams app packages from `MJ: Messaging Apps` records.
