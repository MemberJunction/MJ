---
'@memberjunction/core': minor
'@memberjunction/core-entities': minor
'@memberjunction/credentials': minor
'@memberjunction/messaging-adapters': minor
'@memberjunction/server': minor
'@memberjunction/teams-app-manifest': minor
'@memberjunction/cli': minor
'@memberjunction/ng-messaging-bots': minor
'@memberjunction/ng-dashboards': minor
'@memberjunction/ng-explorer-core': minor
'@memberjunction/ng-core-entity-forms': minor
'@memberjunction/integration-test-suite': minor
'@memberjunction/ng-bootstrap': minor
'@memberjunction/ng-bootstrap-lite': minor
'@memberjunction/server-bootstrap': minor
'@memberjunction/server-bootstrap-lite': minor
---

Run one Microsoft Teams app and one Slack app for each MJ agent. The new table MJ: Messaging Bots holds one record for each agent on each platform, plus one All agents app (named MJ) for each platform. MJAPI runs every active Teams app on its own path (`/webhook/teams` for the All agents app, `/webhook/teams/<path>` for an agent app) and rebuilds an app when its record or credential changes. Explorer gets an Add to Teams and an Add to Slack button on the AI Agent form. `mj teams manifest` builds the Teams app package from the records; `--agent` builds one agent's app, and `--bot-id` keeps the flags-only mode. Each app's "Send export files" switch in Explorer puts export file buttons on answers that have an artifact, in 1:1 chats and channels; the file goes to the 1:1 chat of the person who selects a button. The `SendArtifactFiles` Teams extension setting is no longer read.

Each agent's Teams app package carries the agent icon, made from the agent logo or its Font Awesome icon. Slack also shows the agent icon, served from a public icon route. The `MessagingBots.GetIcon` operation returns the icon of an agent at 192 or 512 px, and `GetSetupInfo` returns the live state of each app for each platform.

The new Explorer app Agent Relay has a Microsoft Teams page and a Slack page, in place of the Chat Apps tab of the Communication app. Only the Developer and Integration roles can open it (two `MJ: Application Roles` records), and both roles can add, change and delete apps. Each page lists the apps with their live state, adds an agent in 4 steps, edits an app, and turns it off or on. A Slack app is made in Slack from the manifest that the new `MessagingBots.GetSlackManifest` operation builds (Request URL or Socket Mode). MJAPI runs each Slack app on its own routes (`POST {RootPath}/apps/:path` and `/apps/:path/interact`), with its own signing secret, or over Socket Mode; the All agents app keeps `{RootPath}`, `/interact` and `/slash`. Each app's login is one MJ Credentials record (type Teams App or Slack App), read and written only through `CredentialEngine` with the subsystem `Agent Relay`. On the first start with no All agents app for a platform, MJAPI imports the Teams or Slack settings or environment values once into an All agents app; it never runs an app from those settings directly.
