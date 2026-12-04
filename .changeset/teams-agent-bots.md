---
'@memberjunction/core': minor
'@memberjunction/core-entities': minor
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

Run one Microsoft Teams bot for each MJ agent. The new table MJ: Messaging Bots holds the main Teams bot and one bot for each published agent; each bot's login is an Azure Service Principal credential. MJAPI runs every active bot on its own path (`/webhook/teams` for the main bot, `/webhook/teams/<path>` for an agent bot) and rebuilds a bot when its record or credential changes. On the first start, MJAPI saves the main bot from the existing app ID and secret settings. Explorer gets a Chat Apps tab in the Communication app and a Publish to Teams button on the AI Agent form. `mj teams manifest` builds the app package from the bot records; `--agent` builds one agent's app, and `--bot-id` keeps the flags-only mode. Each bot's "Send export files" switch in Explorer puts export file buttons on answers that have an artifact, in 1:1 chats and channels; the file goes to the 1:1 chat of the person who selects a button. The `SendArtifactFiles` Teams extension setting is no longer read.

Each agent bot app package for Teams now carries the agent icon, made from the agent logo or its Font Awesome icon. Slack also shows the agent icon, served from a public icon route. The new `MessagingBots.GetIcon` operation returns the icon of a bot, and `GetSetupInfo` now returns the live state of each bot. The Chat Apps page in Explorer is new: a list with the live state of each bot, a slide-in panel to publish an agent in 4 steps, a slide-in panel to edit a bot, and a dialog for the publisher details.
