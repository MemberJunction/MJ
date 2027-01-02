---
"@memberjunction/inbox-server": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/connected-accounts-core": minor
"@memberjunction/inbox-core": minor
"@memberjunction/ng-connected-accounts": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/ng-dashboards": minor
---

Add first-party Google Chat provider support (`GoogleChatInboxProvider`) to MemberJunction Unified Inbox using the Google Chat REST API v1 (`https://chat.googleapis.com/v1`) and the existing Google Workspace delegated OAuth connection (zero DDL / zero schema migrations). Ships opt-in at the organization level via runtime-only `MJ: Application Settings` (`Inbox.GoogleChatEnabled`, `ApplicationID IS NULL`, disabled by default and immune to metadata syncs) with an Owner-only Unified Inbox Channels toggle in My Connected Accounts -> Organization Connectors, full support for Spaces (`channel-threaded`), Group Chats, 1:1 DMs, threaded replies, Space/DM subscription filtering, full Unicode emoji reactions, fail-closed external-audience/consumer-guest DLP detection, least-privilege Google Chat OAuth scopes, and actionable error guidance for personal `@gmail.com` accounts or missing Google Cloud Console Chat API / OAuth scopes.
