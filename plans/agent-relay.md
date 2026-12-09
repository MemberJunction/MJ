# Agent Relay: MJ Agents in Microsoft Teams and Slack

## Goal

Agent Relay is an Explorer app. An admin uses it to put MJ agents into Microsoft Teams and Slack.

- Each agent can get its own **Teams app** and its own **Slack app**, with the agent's name and icon. People chat with the app directly, and mention it in channels (`@Sage`).
- Each platform can also have one **All agents** app, named MJ. It serves every agent that the user can run. It is the app that MJ had before agent apps.
- The admin does the setup in Teams (Azure) and Slack by hand. Agent Relay shows each step, makes the files and links that the platform needs, checks the login, stores the secrets and starts the app.

[`plans/teams-agent-bots.md`](teams-agent-bots.md) describes the Teams runtime, the Teams app package and the agent icons. This spec adds Slack, the Agent Relay app, the words that users see, and the rules for secrets. Where the two specs differ, this spec is correct.

### In scope

- The Agent Relay app with a **Microsoft Teams** page and a **Slack** page. The Chat Apps tab leaves the Communication app.
- The words in the table under "Words".
- Slack apps for single agents and the Slack All agents app, as records in `MJ: Messaging Bots` (`Platform` = `Slack`).
- Secrets for both platforms in `MJ: Credentials`, read and written only through `CredentialEngine`.
- A one-time import of the environment settings for Teams and for Slack. MJ never runs an app from an environment secret.

### Out of scope

- Google Chat.
- Making the Azure Bot, the Teams app or the Slack app from MJ. The admin makes them by hand.
- Slack notification DMs and scheduled-job alerts. Only the Teams All agents app sends them.
- Slack Enterprise Grid org-wide apps.
- Internal names. The entity `MJ: Messaging Bots`, the `MessagingBots.*` operations, the package `@memberjunction/ng-messaging-bots` and the class names do not change.

## Words

The UI never uses "bot" or "publish" for an MJ thing. Product names of Microsoft and Slack keep their own words (for example "Azure Bot" and "Bot User OAuth Token"). They show only inside setup steps and field labels.

| Thing | Word in the UI |
|---|---|
| The record of one agent on one platform | Teams app, Slack app |
| The record with no agent | All agents app. Its default name is MJ |
| The action that makes a record | Add an agent to Teams, Add an agent to Slack |
| The button on the AI Agent form | Add to Teams, Add to Slack. When the record exists: In Teams, In Slack |
| The save in the add panel | Save and start |
| The delete | Remove from Teams, Remove from Slack |
| `Status` = `Disabled` | Off. The actions are Turn off and Turn on |
| Live state | Running, Off, Failed |
| The Teams publisher details | App listing |
| The Teams app package | Teams app (download) |
| The credential name | `Teams app: <name>`, `Slack app: <name>` |

## Explorer

### The app

- `metadata/applications/.agent-relay-application.json`:
  - Name `Agent Relay`.
  - Description "Put MJ agents in Microsoft Teams and Slack."
  - Icon `fa-solid fa-tower-broadcast`.
  - `DefaultForNewUser` false.
- Only the Developer and Integration roles can open the app. `metadata/application-roles/.application-roles.json` has one `MJ: Application Roles` record for each of them (`CanAccess` and `CanAdmin` true), the same as the AI app. Users with other roles do not see the app.
- Nav items, in this order:
  1. **Microsoft Teams**: icon `fa-brands fa-microsoft`, driver class `AgentRelayTeamsResource`, the default item.
  2. **Slack**: icon `fa-brands fa-slack`, driver class `AgentRelaySlackResource`.
- The Communication app loses its Chat Apps nav item and `CommunicationChatAppsResource`.
- The resource components are in `packages/Angular/Explorer/dashboards/src/AgentRelay/`. Each one is the page chrome around one `mj-messaging-bot-list` with a `Platform` input.
- The pages do not mention other platforms.

### Platform page

The Teams page and the Slack page use the same components. The `Platform` input selects the texts, the steps and the fields.

- **Header:** the platform name and one line:
  - Teams: "Put MJ agents in Microsoft Teams. Each agent gets its own Teams app."
  - Slack: "Put MJ agents in Slack. Each agent gets its own Slack app."
- **Buttons:** **Add an agent to Teams** (or **to Slack**). The Teams page also has **App listing**, which opens the App listing dialog.
- **Setup strip:** whether the platform's server extension is on, the number of apps that run or need attention, and the endpoint base URL with a Copy button. On the Teams page, also whether the App listing is complete.
- **Apps table:** one row for each app, with the All agents app first.
  - Columns: agent (icon and name; "All agents" for the All agents app), app name, state (Running, Off or Failed), endpoint path with Copy.
  - The Teams page also shows the app version and an "Export files" tag.
  - A failed app shows its reason under the row, with **Fix login**.
  - Row menu (`mj-menu`):
    - Teams: Edit, Copy endpoint URL, Download Teams app, Turn off or Turn on, Remove from Teams.
    - Slack: Edit, Copy request URL, Open in Slack (`https://api.slack.com/apps/<AppID>`), Download icon, Turn off or Turn on, Remove from Slack.
- **Agents not in Teams yet** (or **in Slack yet**): active agents that can run directly and have no app on this platform. **Add** opens the add panel with that agent.
- **No apps:** `mj-empty-state` with the add button.

### Add panel for Teams

The steps of the publish panel in `teams-agent-bots.md`, with the words of this spec:

1. **Agent.** With no All agents app, **All agents (MJ)** is first.
2. **Connect.** The Azure steps, App ID, Tenant ID, Client secret, **Check login**.
3. **Teams app.** Preview, texts, where it can be used, **Send export files**, **Save and start**.
4. **Install.** State, **Download Teams app**, the upload steps.

### Add panel for Slack

1. **Agent.** With no Slack All agents app, **All agents (MJ)** is first.
2. **Slack app.**
   - A preview with the icon, the app name and the short description.
   - Fields: app name (at most 35 characters), short description (at most 140), long description (empty, or 175 to 4000), **Send export files**.
   - **Connection:** **Request URL** (default; MJAPI needs a public HTTPS address) or **Socket Mode** (no public address; needs an app-level token).
   - **Create in Slack** opens `https://api.slack.com/apps?new_app=1&manifest_json=<URL-encoded manifest>` in a new tab. **Copy manifest** copies the JSON. The panel gets the manifest from `GetSlackManifest` when the step shows and again after each change to the manifest fields, so both buttons act at once on the click. Until a manifest is ready, both buttons are disabled.
   - **Download icon** gives the 512×512 PNG.
   - The steps: pick the workspace and select **Create**; select **Install to Workspace**; in **Basic Information > Display Information**, upload the icon. With Socket Mode, also make an app-level token with the scope `connections:write`.
3. **Connect.**
   - Fields: App ID (Basic Information > App Credentials), Signing Secret (same place), Bot User OAuth Token (OAuth & Permissions, starts with `xoxb-`). With Socket Mode, also the app-level token (starts with `xapp-`).
   - **Check login** calls `CheckLogin`.
   - **Save and start** calls `Save`.
4. **Done.** The live state and **Open in Slack**.

### Edit panel

The edit panel of `teams-agent-bots.md`, for both platforms.

- **Connection:**
  - Teams: App ID, tenant, secret.
  - Slack: App ID, signing secret, bot token, app-level token. Each secret shows "Saved" with **Replace**.
- **Slack only:**
  - **Copy manifest** and **Open in Slack**. A note says: "Slack does not update an app from MJ. To change the name, the description, the URLs or the export files, paste the new manifest in Slack under App Manifest."
  - **Download icon**.
- **Remove from Slack** says: "Removes the app and its login from MJ. The Slack app stays in Slack. Delete it at api.slack.com/apps."

### AI Agent form

The form shows **Add to Teams** and **Add to Slack**. Each one opens the add panel of its platform at step 2 with the agent. When the agent has an app on that platform, the button shows "In Teams" or "In Slack" and opens the edit panel.

## Data model

### `MJ: Messaging Bots`

| Column | Change |
|---|---|
| `Platform` | Value list `Teams`, `Slack` |
| `AppID` | Teams: the Microsoft App ID (a GUID). Slack: the Slack App ID (`A` and then letters and digits) |
| `Path` | The same rule on both platforms. Unique for each platform |
| `AppVersion` | Teams only. Slack apps keep the default |
| `AppSettings` | Shared fields; see below |

The entity subclass checks the `AppID` format of the row's platform.

`IMessagingBotAppSettings`:

| Field | Teams | Slack |
|---|---|---|
| `ShortName` | At most 30 | App name, at most 35 |
| `FullName` | At most 100 | Not used |
| `ShortDescription` | At most 80 | At most 140 |
| `FullDescription` | At most 4000 | Empty, or 175 to 4000 |
| `Scopes`, `RequestFileUploadPermission` | Used | Not used |
| `SendArtifactFiles` | Used | Used |
| `SocketMode` | Not used | True for a Socket Mode app |

### Secrets

| Platform | Credential type | Fields | Name |
|---|---|---|---|
| Teams | Teams App (new, `metadata/credential-types/`) | `tenantId` (a GUID, or `botframework.com` for a multi-tenant app), `clientId`, `clientSecret` | `Teams app: <name>` |
| Slack | Slack App (new, `metadata/credential-types/`) | `botToken`, `signingSecret`, `appToken` (optional) | `Slack app: <name>` |

Rules:

1. Code outside `packages/Credentials` never reads or sets `MJ: Credentials.Values`.
   - Writes use `CredentialEngine.StoreCredential` and `UpdateCredential`.
   - Reads use `CredentialEngine.GetCredential` with a subsystem label (`Agent Relay`).
2. The app record and its credential change in one transaction.
   - `StoreCredential` and `UpdateCredential` get an optional `provider` argument. The default is the engine's provider.
   - The `Save` operation passes the provider of its entity transaction.
3. No operation returns or logs a secret.

## MJAPI runtime

### Import once

This step runs at start for each platform when the platform has no All agents app.

- **Teams:** `MicrosoftAppId` and `MicrosoftAppPassword` from the extension settings, else `MICROSOFT_APP_ID` and `MICROSOFT_APP_PASSWORD`. The tenant rule of `teams-agent-bots.md` applies.
- **Slack:** `BotToken` and `SigningSecret` from the extension settings, else `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`. With `ConnectionMode` `socket`, also `AppToken` (`SLACK_APP_TOKEN`), and `SocketMode` is true.
  - MJAPI gets the Slack App ID: `auth.test` with the token gives the bot ID, and `bots.info` gives its `app_id`.
- MJAPI saves the credential and an All agents app named MJ, as the system user, in one transaction. Then it logs that the settings can be removed.
- If the import fails, MJAPI logs the error (with no secret). The platform's All agents app does not run until an admin adds it in Agent Relay. The import tries again at the next start.
- MJAPI never runs an app from these settings directly.

### Slack apps

`SlackAppHost` (MessagingAdapters) does for Slack what `TeamsBotHost` does for Teams. It keeps a map from path to app, and it builds, rebuilds and removes apps when records or their credentials change.

For each active Slack app, MJAPI:

1. Reads its credential through `CredentialEngine.GetCredential`.
2. Makes a `SlackAdapter` with the bot token.
   - Agent app: `DefaultAgentName` is the agent and `LockToDefaultAgent` is true.
   - All agents app: today's settings.
3. With `SocketMode`, connects a `SocketModeClient` with the app-level token. Else it uses the routes below.

**Routes** (HTTP):

| Route | App |
|---|---|
| `POST {RootPath}`, `POST {RootPath}/interact`, `POST {RootPath}/slash` | The All agents app (the same URLs as today) |
| `POST {RootPath}/apps/:path`, `POST {RootPath}/apps/:path/interact` | The agent app with this path |
| `GET {RootPath}/agent-icons/:file` | Unchanged |

- Each request must pass the Slack signature check with the signing secret of its app. Else the route returns 401.
- A `url_verification` request for a path that has no running app gets its challenge back with no signature check. This lets Slack check the request URL while the admin makes the app, before the app is saved in MJ. All other requests to such a path get 404.
- When the requests of a running app fail the signature check, its state is Failed: "Slack requests fail the signature check. Check the signing secret."

**Behavior:**

- An app answers direct messages to it, mentions of it, and replies in threads where it answered.
- Slash commands go to the All agents app only.
- The All agents app sends agent icons with `icon_url`, as today. An agent app uses its own app icon.

**Status:** the Slack extension health check lists each app's name, path and state, the same as Teams.

### Slack manifest

`BuildSlackAppManifest` (a new file in MessagingAdapters) makes the manifest JSON:

- `display_information`:
  - `name`: the app name.
  - `description`: the short description.
  - `long_description`: the long description, when it is set.
  - `background_color`: the App listing accent color, else `#0076B6`.
- `features`:
  - `bot_user.display_name`: the app name.
  - `bot_user.always_online`: true.
  - `app_home.messages_tab_enabled`: true.
  - The All agents app also has its slash commands, from the extension's slash command map.
- `oauth_config.scopes.bot`: `app_mentions:read`, `channels:history`, `groups:history`, `im:history`, `chat:write`, `users:read`, `users:read.email`. Add these when they apply:
  - `files:write` when `SendArtifactFiles` is on;
  - `chat:write.customize` and `commands` for the All agents app.
- `settings`:
  - `event_subscriptions.bot_events`: `app_mention`, `message.im`, `message.channels`, `message.groups`.
  - `interactivity.is_enabled`: true.
  - With Request URL: `event_subscriptions.request_url` and `interactivity.request_url`, from `ApiRoute(..., { absolute: true })`.
  - With Socket Mode: `socket_mode_enabled` true, and no URLs.

## Remote operations

These change the table in `teams-agent-bots.md`.

| Key | Change |
|---|---|
| `MessagingBots.GetSetupInfo` | The output has one entry for each platform: `Platform`, `Enabled`, `EndpointBaseURL` and `States`. The App listing stays one field |
| `MessagingBots.CheckLogin` | New input `Platform`. Slack inputs: `AppID` and `BotToken`, or `BotID`. Slack check: `auth.test`, then `bots.info`. Its `app_id` must equal `AppID`, else "The token belongs to another Slack app." The signing secret is checked by the first Slack request |
| `MessagingBots.Save` | New inputs `Platform`, `BotToken`, `SigningSecret`, `AppToken`, `SocketMode` and `Path`. `Path` is for new Slack apps only, because the manifest already holds the URL. An empty secret on an update keeps the old one |
| `MessagingBots.GetSlackManifest` (new) | Input `AgentID` (empty = All agents), `Name`, `ShortDescription`, `FullDescription`, `SendArtifactFiles`, `SocketMode`, and `BotID` for an existing app. Output `Path`, `ManifestJSON`, `CreateAppURL`. A new app gets a free path, made as in `teams-agent-bots.md` |
| `MessagingBots.BuildAppPackage` | Teams only. For a Slack app: "Slack apps have no app package. Use the manifest." |
| `MessagingBots.GetIcon` | New input `Size`: 192 (default) or 512 |
| `MessagingBots.Delete` | No change |

`Save` checks for Slack:

- `AppID` has the Slack format and no other Slack app uses it.
- A new app's `Path` has the path format and is free. Else: "The path is taken. Make the manifest again."
- The bot token starts with `xoxb-`. With `SocketMode`, the app-level token starts with `xapp-`.
- The texts are within the Slack lengths.

## Errors

| Case | Result |
|---|---|
| A Slack app's credential is missing or unreadable | That app does not start. The log names it. The other apps start |
| `auth.test` fails in `CheckLogin` | Slack's error code, for example `invalid_auth` |
| The token's `app_id` differs from `AppID` | "The token belongs to another Slack app." |
| Requests of a running Slack app fail the signature check | 401, and the app's state is Failed with the reason |
| `url_verification` for a path with no running app | The challenge goes back |
| Another request for a path with no running app | 404 |
| The import cannot reach Slack or Microsoft | An error in the log. No All agents app runs on that platform |
| `GetSlackManifest` with no public HTTPS address and Request URL | "MJAPI has no public HTTPS address. Use Socket Mode, or set MJAPI_PUBLIC_URL." |

## Tests

Each test is written first and seen to fail before the code is written.

- **Credentials:**
  - The app save writes the credential through `CredentialEngine`, in the caller's transaction.
  - A failed app save leaves no credential.
  - No code outside `packages/Credentials` sets or parses `Values` (a test greps the source).
- **Import:**
  - It runs once for each platform.
  - A failed import runs no app from the settings.
  - Slack gets the App ID from `bots.info`.
- **SlackAppHost:**
  - A path reaches its own app.
  - A bad signature gets 401 and sets the Failed state.
  - `url_verification` for an unknown path gets the challenge.
  - Another unknown-path request gets 404.
  - A record or credential change rebuilds only that app.
  - A Socket Mode app connects and has no route.
  - An agent app is locked to its agent.
  - Only the All agents app takes slash commands.
- **Manifest:** the fields, the scopes, Request URL and Socket Mode, and the All agents slash commands.
- **Operations:**
  - Each Slack `Save` check.
  - `CheckLogin` for Slack, with Slack faked: good, `invalid_auth`, and another app.
  - `GetSlackManifest` paths and the no-HTTPS error.
  - `GetIcon` at 512.
  - `BuildAppPackage` refuses a Slack app.
- **ng-messaging-bots:**
  - The row view and menu for each platform.
  - The **Continue** rule for each Slack step.
  - No UI text contains "bot" or "publish" (a test reads the templates and the text constants; it allows "Azure Bot" and "Bot User OAuth Token").
- **Integration tier:** the Messaging Bots bundle also runs Save → Delete for a Slack app.
- **Explorer regression test:** Agent Relay > Microsoft Teams shows the add button and the apps table. This replaces the Communication Chat Apps test.
- **Live test** (ngrok address in `MJAPI_PUBLIC_URL`):
  1. Add Sage to Slack with **Create in Slack**, then chat with it in a DM and with an `@Sage` mention in a channel.
  2. Import the Slack env settings into the All agents app, and check a slash command.
  3. Add an agent to Teams from the Teams page.
  4. Turn an app off and on, and replace a secret while MJAPI runs.

## Admin setup

### Once for each MJ instance

1. Put MJAPI on a public HTTPS address, or use Socket Mode for Slack.
2. Add the `TeamsMessagingExtension` and `SlackMessagingExtension` entries to `mj.config.cjs`. They hold no secrets.
3. Set up an encryption key for MJ field-level encryption.
4. Open Agent Relay. On the Teams page, fill in the App listing.

### For each agent

- **Teams:** **Add an agent to Teams**, then do the Azure steps, **Check login**, **Save and start**, and upload the Teams app in Teams.
- **Slack:** **Add an agent to Slack**, then **Create in Slack**, install the app, upload the icon, paste the App ID and the secrets, **Check login**, **Save and start**.

## Delivery

- **Branch and PR:** `CB-teams-agent-bots`, in the same PR as the Teams agent apps and the notification channel.
- **Migration:** the `MJ: Messaging Bots` migration is new in this PR, so `Slack` goes into its `Platform` value list there. The CodeGen output is made again.
- **Metadata:**
  - the Agent Relay app;
  - the Communication app without Chat Apps;
  - the Slack App credential type;
  - the new remote operation and the changed operation types;
  - the `IMessagingBotAppSettings` JSON type.
- **Docs:** `plans/teams-agent-bots.md`, the MessagingAdapters README and SETUP_GUIDE, and the ng-messaging-bots README match this spec.
