# Teams Apps for Single MJ Agents

## Goal

An admin can add one MJ agent to Microsoft Teams as its own Teams app, from the Agent Relay app in MJ Explorer. Users find the app (for example "Sage") in their organization's Teams app store, chat with it directly, and mention it as `@Sage` in channels.

MJAPI runs many Teams bots at the same time:

- **The main bot.** It has no agent set, so it serves every agent the user can run. It also sends MJ notification DMs and scheduled-job alerts.
- **Agent bots.** Each one serves one agent and only chats.

Every bot is an MJ record. `mj.config.cjs` only turns the Teams extension on. It holds no app IDs and no secrets.

### In scope

- The table `MJ: Messaging Bots`, with secrets in MJ Credentials.
- MJAPI runs one Bot Framework adapter for each bot, on one route that takes a path value.
- A one-time import of the existing environment settings into the main bot record.
- Remote operations to set up, check, package and delete bots, and to get bot icons.
- Explorer: the **Microsoft Teams** page of Agent Relay with the live state of each app, an add panel, an edit panel, and an **Add to Teams** button on the agent form.
- Bot icons made from the agent's MJ icon, for Teams app packages and for Slack messages.
- A single-agent mode in the Teams app package generator, and records mode in `mj teams manifest`.

### Out of scope

- Microsoft 365 Copilot custom engine agents. A later PR adds them after a live Copilot test.
- Making the Azure Bot or uploading the app to Teams from MJ. Both stay manual, because MJ would need broad Microsoft Graph rights to do them.

## Architecture

```mermaid
graph LR
    subgraph Teams
        A1[MJ app]
        A2[Sage app]
    end
    subgraph Azure
        B1[Azure Bot: MJ<br/>app ID A]
        B2[Azure Bot: Sage<br/>app ID B]
    end
    subgraph MJAPI
        R[POST /webhook/teams<br/>POST /webhook/teams/:bot]
        M[Bot map<br/>path → CloudAdapter + TeamsAdapter]
        E[MessagingBotEngine]
        N[Teams notification sender<br/>and job alerts]
        AR[Agent runner]
    end
    subgraph Database
        T[(MJ: Messaging Bots)]
        C[(MJ: Credentials<br/>encrypted)]
    end
    A1 --> B1 -->|/webhook/teams| R
    A2 --> B2 -->|/webhook/teams/sage| R
    R --> M --> AR
    M -->|main bot only| N
    E --> M
    T --> E
    C --> M
```

## Data model

### `MJ: Messaging Bots` (table `__mj.MessagingBot`)

| Column | Type | Rule |
|---|---|---|
| `ID` | uniqueidentifier | Primary key |
| `Platform` | nvarchar(20), not null, default `Teams` | Value list: `Teams` |
| `Name` | nvarchar(255), not null | Name shown in MJ, for example "MJ" or "Sage" |
| `AgentID` | uniqueidentifier, null, FK → `MJ: AI Agents` | Null means the main bot |
| `AppID` | nvarchar(100), not null | Microsoft App ID of the Azure Bot. Also the Teams app ID |
| `CredentialID` | uniqueidentifier, not null, FK → `MJ: Credentials` | The bot's login |
| `Path` | nvarchar(100), null | Null for the main bot. For an agent bot: lowercase letters, digits and hyphens |
| `Status` | nvarchar(20), not null, default `Active` | Value list: `Active`, `Disabled` |
| `AppVersion` | nvarchar(20), not null, default `1.0.0` | Version of the last app package |
| `AppSettings` | nvarchar(MAX), null | JSON, type `IMessagingBotAppSettings` |

Database rules:

- `CK_MessagingBot_Shape`: `(AgentID IS NULL AND Path IS NULL) OR (AgentID IS NOT NULL AND Path IS NOT NULL)`.
- A unique index on `Platform` where `AgentID IS NULL`: at most one main bot for each platform.
- A unique index on `(Platform, AgentID)` where `AgentID IS NOT NULL`: at most one bot for each agent and platform.
- A unique index on `(Platform, AppID)`.
- A unique index on `(Platform, Path)` where `Path IS NOT NULL`.

The entity subclass `MJMessagingBotEntityExtended` (core-entities, shared by client and server) checks the path format and the GUID format of `AppID`. These checks run for every save, including saves from the generic entity form.

```typescript
/** Teams app fields for one bot. Empty fields use the defaults in "Package generator". */
export interface IMessagingBotAppSettings {
    ShortName?: string | null;          // at most 30 characters
    FullName?: string | null;           // at most 100 characters
    ShortDescription?: string | null;   // at most 80 characters
    FullDescription?: string | null;    // at most 4000 characters
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    RequestFileUploadPermission?: boolean | null;
    SendArtifactFiles?: boolean | null; // file buttons on answers, default false
}
```

### Secrets

Each bot has one `MJ: Credentials` row:
- **Type:** Teams App (`tenantId`, `clientId`, `clientSecret`). `tenantId` is a tenant GUID, or `botframework.com` for a multi-tenant app.
- **Name:** `Teams app: <app name>`.
- **Storage:** MJ field-level encryption encrypts the `Values` field. The bot table holds no secret.
- **Access:** code writes the credential only through `CredentialEngine.StoreCredential` and `UpdateCredential`, with the provider of the save transaction. It reads the credential only through `CredentialEngine.GetCredential` with the subsystem `Agent Relay`.

A bot with the tenant `botframework.com` logs in as a multi-tenant bot. This is the tenant the Bot Framework SDK uses for multi-tenant bots. Any other tenant logs in as a single-tenant bot.

### Publisher details

There is one global `MJ: Application Settings` row: `ApplicationID` is null and `Name` is `Teams.PublisherDetails`. Its value is JSON:

```typescript
export interface ITeamsPublisherDetails {
    PublisherName: string;          // at most 32 characters
    WebsiteURL: string;
    PrivacyURL: string;
    TermsURL: string;
    DefaultTenantID?: string | null;
    AccentColor?: string | null;    // #RRGGBB
}
```

### Permissions

`metadata/entity-permissions/` gives `MJ: Messaging Bots`:
- **Developer and Integration:** create, read, update and delete.
- **UI:** read only.

`MJ: Credentials` and `MJ: Application Settings` keep their current permissions: Developer and Integration have full access, and UI can read.

### Engine

`MessagingBotEngine` (`packages/MJCoreEntities/src/engines/MessagingBotEngine.ts`) caches all `MJ: Messaging Bots` rows. The config has no filter and no order, so saves and deletes update the array in place. It provides:
- `Bots` and `Bots$`;
- `MainBot(platform)`, `BotForAgent(agentID, platform)` and `BotByPath(platform, path)`;
- `TeamsPublisherDetails`, which reads the Application Settings row through `ApplicationSettingEngine`.

The runtime finds a bot's secret through the bot's `CredentialID`. The engine does not cache credential values.

## MJAPI runtime

### Configuration

`mj.config.cjs` holds one `TeamsMessagingExtension` entry with:
- `RootPath` (`/webhook/teams`), `ContextUserEmail` and `ExplorerBaseURL`;
- `DefaultAgentName` and `AllowedAgentIDs`, which apply to the main bot only.

The extension starts when no bots exist and logs "no Teams bots are set up".

### Start

1. Load `MessagingBotEngine` as the system user.
2. **Import once.** This step runs when there is no Teams main bot, and an app ID and secret are set in the extension settings (`MicrosoftAppId`, `MicrosoftAppPassword`) or in the environment (`MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD`).
   - The precedence is the same as today: settings first, then the environment.
   - MJAPI saves a credential and a main app named "MJ" as the system user, in one transaction.
   - The tenant is `MicrosoftAppTenantId` or `MICROSOFT_APP_TENANT_ID`. When the app type is multi-tenant or no tenant is set, the tenant is `botframework.com`.
   - MJAPI logs that the env values can be removed.
   - If the save fails, MJAPI logs an error with no secret. No main app runs until an admin adds one. MJAPI never runs an app from the env values directly.
3. For each active Teams bot:
   - Read its credential with `CredentialEngine.GetCredential` by credential ID.
   - Check that `clientId` equals `AppID`.
   - Make a `CloudAdapter` with `ConfigurationBotFrameworkAuthentication` (app ID, secret, tenant and app type).
   - Make a `TeamsAdapter` with the bot's settings.
   - Add both to the bot map, keyed by path. The main bot's key is null.
4. **For the main bot only:** register the "Teams" notification sender and start the job alerts.

`TeamsBotHost` (MessagingAdapters) owns the map and its build, rebuild and remove steps. `TeamsMessagingExtension` uses it.

### Route

The extension registers `POST {RootPath}` and `POST {RootPath}/:bot`, with one handler:

1. Find the bot in the map: the main bot for `{RootPath}`, else the bot whose path is `:bot`.
2. If the bot is not in the map, return 404.
3. Run `bot.CloudAdapter.process()`. The SDK checks that the token was sent to this bot's app ID and returns 401 if not.
4. Handle the activity as today: refused tenants, form submits and messages.

### Agent bot settings

- `DefaultAgentName` is the bot's agent.
- `LockToDefaultAgent` is `true`. It is a new `BaseMessagingAdapter` setting:
  - A message without thread history always goes to the default agent.
  - Agent names typed in the message do not select an agent.
  - A follow-up in a thread goes to the agent that last answered in it, so after a handoff the agent that took over continues.
- `AllowedAgentIDs` is not set. The agent run gets no allow-list, so the agent's sub-agent steps, task graphs and handoffs work the same as in Explorer.
- MJ agent permissions apply to every agent that is used.

### Artifact files

- `SendArtifactFiles` of each adapter comes from its bot record (`AppSettings.SendArtifactFiles`). A value in the Teams extension settings is ignored. The main bot without a record sends no files.
- When it is on, an answer that has an artifact gets a button for each export file type, in 1:1 chats, channels and group chats.
- The file is made with the MJ permissions of the person who selects a button. Teams's upload card always goes to that person's 1:1 chat with the same bot, and the file is saved to their OneDrive.
- A click in a channel or group chat:
  - The person must match an active MJ user by email. The service account is never used. Otherwise the bot replies in the thread that the account does not match.
  - The bot uses the 1:1 chat that it saved for that MJ user. If there is none, the bot replies in the thread: open a 1:1 chat with the bot, then select the button again.

### Changes while MJAPI runs

- `MessagingBotEngine` reports saves and deletes. `TeamsBotHost` also watches `MJ: Credentials` events for the credential IDs that bots use.
- A changed bot is rebuilt and replaces its map entry. The fields that cause a rebuild are the name, agent, app ID, credential, path, status and `AppSettings.SendArtifactFiles`. Requests already in progress finish on the old adapter.
- A disabled or deleted bot leaves the map.
- If a rebuild fails, the bot leaves the map and the error is logged.
- When the main bot changes, MJAPI registers the sender again and restarts the job alerts with the new adapter.
- Other MJAPI servers get the change through MJ's Redis messages between servers. Without Redis, they get it at their next restart.

### Status

The extension status lists each bot's name, path and state: `Running`, `Disabled`, or `Failed` with the reason.

`MessagingBots.GetSetupInfo` returns these states, so the Agent Relay pages can show them. MJServer reads them from the health check of the running Teams extension (through `GetServerExtensionLoader()`), with a type check on the result, because MJServer does not depend on MessagingAdapters. With more than one MJAPI server, the states come from the server that answers.

## Remote operations

The operations are declared in `metadata/remote-operations/`, with types in `metadata/remote-operations/types/messaging-bots.types.ts`. The server classes are in `packages/MJServer/src/operations/MessagingBotOperations.ts`.

- Every operation runs as the caller, so the caller's entity permissions apply.
- No operation returns or logs a secret.
- The operation resolver does not log inputs.

| Key | Input | Output | What it does |
|---|---|---|---|
| `MessagingBots.GetSetupInfo` | none | `Platforms`, `PublisherDetails`, `MissingPublisherFields` | `Platforms` has one entry for each platform: `Platform`, `Enabled`, `EndpointBaseURL` and `States`. It finds each extension's `RootPath` in the server extensions and builds the URL with `ApiRoute(rootPath, { absolute: true })`. `States` has the path, state and reason of each app (see "Status") |
| `MessagingBots.CheckLogin` | `Platform` (default `Teams`), and `BotID` or the login values: Teams `AppID` + `TenantID` + `ClientSecret`, Slack `AppID` + `BotToken` | `Success`, `Message` | Teams: asks `login.microsoftonline.com/<tenant>/oauth2/v2.0/token` for a token with the scope `https://api.botframework.com/.default`, and on failure returns Microsoft's error text. Slack: calls `auth.test`, then `bots.info`; the `app_id` must equal `AppID` |
| `MessagingBots.Save` | `Platform`, `BotID` (empty = new), `AgentID` (empty = All agents app), `Name`, `AppID`, `TenantID`, `ClientSecret`, `BotToken`, `SigningSecret`, `AppToken`, `Path` (new Slack apps only), `AppSettings` | `Success`, `Errors`, `BotID`, `Path`, `EndpointURL` | Checks the input, makes the path, and saves the credential and the app in one transaction. An empty secret on an update keeps the stored one. Save returns after the platform extension has loaded the saved app |
| `MessagingBots.GetSlackManifest` | `BotID` (existing app), `AgentID`, `Name`, `ShortDescription`, `FullDescription`, `SendArtifactFiles`, `SocketMode` | `Path`, `ManifestJSON`, `CreateAppURL` | Builds the Slack app manifest. A new app gets a free path |
| `MessagingBots.BuildAppPackage` | `BotID` | `FileName`, `ZipBase64`, `AppVersion` | Runs the shared package step. Teams only |
| `MessagingBots.Delete` | `BotID` | `Deleted` | Deletes the app and its credential in one transaction |
| `MessagingBots.GetIcon` | `AgentID` (empty = the MJ icon), `Size` (192 by default, or 512) | `PngBase64`, `Source` (`Logo`, `FontAwesome` or `MJ`) | Makes the agent's color icon with the icon function (see "Bot icons") |

[`agent-relay.md`](agent-relay.md) gives the Slack checks of `Save`.

`Save` checks:
- `AppID` is a GUID.
- `TenantID` is a GUID or `botframework.com`.
- `AppID` is not used by another bot.
- The agent is active and can be run directly.
- The names and descriptions are within the Teams lengths.

`Save` makes the path from the agent name. It changes the name to lowercase, changes each run of other characters to a hyphen, and removes hyphens at the start and end. If the path is taken, it adds `-2`, `-3` and so on. An existing bot keeps its path.

Disabling a bot is a normal entity update of `Status`.

## Explorer

[`agent-relay.md`](agent-relay.md) describes the Agent Relay app, its **Microsoft Teams** and **Slack** pages, the add and edit panels and the words that users see. This section gives the Teams details.

`@memberjunction/ng-messaging-bots` (`packages/Angular/Generic/messaging-bots`) holds the components. They have no routing. Each component takes a `Platform` input.

| Component | Job |
|---|---|
| `mj-messaging-bot-list` | The platform page, shown by the Agent Relay resource of each platform |
| `mj-messaging-bot-publish-panel` | `mj-slide-panel` with the 4 steps of **Add an agent to Teams** |
| `mj-messaging-bot-edit-panel` | `mj-slide-panel` to edit one app |
| `mj-teams-publisher-dialog` | `mj-dialog` for the App listing |
| `mj-messaging-bot-icon` | The agent icon in HTML: the logo, else the Font Awesome icon on the accent color, else the MJ icon |

The form logic is in `messaging-bot-form.ts`. The row logic (state chip, reason and menu items) is in `bot-row-view.ts`. The texts of each platform are in `platform-texts.ts`. These are plain functions and constants with unit tests.

### Microsoft Teams page

- **Setup strip:** whether Teams is on, with the number of apps that run or need attention; the endpoint base URL with a Copy button; whether the App listing is complete.
- **Apps table:** one row for each app, with the All agents app first. A row shows the icon, name, agent, live state (Running, Off or Failed), endpoint path with a Copy button, an "Export files" tag when `SendArtifactFiles` is on, and the app version.
  - The row menu (`mj-menu`) has Edit, Copy endpoint URL, Download Teams app, Turn off or Turn on, and Remove from Teams.
  - A failed app shows its reason under the row, with a **Fix login** button. It opens the edit panel with the secret field open.
  - Remove asks with `MJConfirmService.ConfirmDelete`.
  - A refresh button loads the states again. The page also loads them after each save, turn off, turn on and remove.
  - With no apps, the page shows `mj-empty-state` with the **Add an agent to Teams** button.
- **App listing:** a button that opens the App listing dialog.
- **Agents not in Teams yet:** active agents that can run directly and have no Teams app. **Add** opens the add panel at step 2 with that agent.

### Add panel

1. **Agent:** a search field and the active agents that can run directly. An agent that has a Teams app shows "In Teams" and cannot be chosen. With no All agents app, **All agents (MJ)** is first.
2. **Connect:** the Azure steps (make an Azure Bot with Single Tenant, set its messaging endpoint to the URL shown with a Copy button, turn on the Teams channel, make a client secret) and a link to the Azure portal. Fields: Microsoft App ID, Tenant ID (filled in from the App listing) and Client secret. **Check login** calls `CheckLogin`.
3. **Teams app:** a preview tile with the icon from `GetIcon`, the publisher name and the short description. Fields: short name, short description and full description (filled in from the agent, with character counts), where the app can be used (default: 1:1 chats and team channels), and the **Send export files** switch (`AppSettings.SendArtifactFiles`, default off). **Save and start** calls `Save`.
4. **Install:** the app state, **Download Teams app**, and the steps to upload it to Teams.

- **Continue** is on only when the required fields of the step are filled.
- `Save` errors show at their fields. Errors with no field show at the top of the panel.
- If the App listing is not complete, step 3 shows a warning with a button that opens the App listing dialog.

### Edit panel

- **Header:** icon, name, live state, agent and app version, with **Download Teams app** and **Turn off** or **Turn on**.
- **Connection:** the endpoint URL with Copy; the App ID with **Change**, which also opens the secret field, because `Save` needs the secret of a new App ID; the tenant and the secret as "Saved" with **Replace**, which opens the field; **Check login**.
- **Teams app:**
  - The Icon row: the icon from `GetIcon` and its source, for example "From the agent's Font Awesome icon. To change it, change the agent's logo or icon, then download the package again."
  - The texts and where the app can be used. Changed fields are marked.
  - A note says that Teams gets the texts and the icon from the Teams app, so you download it again after a change.
- **Send export files** switch.
- **Remove from Teams**, with `ConfirmDelete`. The text says that the Azure Bot and the Teams app stay.
- **Footer:** **Save changes**, **Cancel**, and the number of unsaved changes.

### App listing dialog

Publisher name (at most 32 characters), website, privacy and terms URLs (`https://`), default tenant ID, and icon color (5 color buttons and a `#RRGGBB` field, with an icon preview). Each field shows its error under it. **Save** is off while a field has an error. It saves through `ApplicationSettingEngine`.

### AI Agent form

The **Add to Teams** button opens the add panel at step 2 with the agent. When the agent already has a Teams app, the button shows "In Teams" and opens the edit panel.

**Download Teams app** turns `ZipBase64` into a file in the browser.

## Package generator and CLI

### `@memberjunction/teams-app-manifest`

- **`TeamsAppManifestOptions.ForSingleAgent`.** When true, each command list has only `new`, and `Agents` must be empty.
- **`NextAppVersion(version)`** raises the patch number: `1.0.3` → `1.0.4`.
- **`BuildMessagingBotAppPackage(botID, contextUser, provider, validDomains)`** is the shared package step, in its own file. The package gets the dependencies `@memberjunction/core` and `@memberjunction/core-entities`. The step:
  1. Reads the bot, its agent, its `AppSettings` and the publisher details. It stops with an error that names any missing publisher field.
  2. Builds the manifest options:
     - **Main bot:** today's names, descriptions and command menu (`agents`, `new` and up to 34 agent commands).
     - **Agent bot:** `ForSingleAgent`. The names come from `AppSettings` or the agent's `Name`, and the descriptions from `AppSettings` or the agent's `Description`.
     - **Scopes:** from `AppSettings`, else `personal` and `team`.
  3. Sets the icons with the icon function (see "Bot icons").
  4. Sets the version with `NextAppVersion(bot.AppVersion)` and saves the bot.
  5. Returns the zip and `TeamsAppPackageFileName(manifest)`.

### `mj teams manifest`

- **Records mode (default).** No flag builds the main bot's package; `--agent "<name>"` builds the package of that agent's bot. Both use `BuildMessagingBotAppPackage`.
- **Overrides.** Today's flags override record values for that run. Only `--app-version` is saved. `--app-version`, `--bot-id` and the publisher flags are optional. `--color-icon` and `--outline-icon` set the icons for that run.
- **Flags-only mode.** `--bot-id` with the publisher flags builds the package as before, without records.
- **No record and no `--bot-id`:** the command stops with "No Teams All agents app found. Start MJAPI once to import it, or add it in Explorer > Agent Relay > Microsoft Teams."

## Bot icons

### Which icon

For an agent bot, MJ uses the first of these that exists. Teams packages, `GetIcon` and Slack messages use the same rule.

1. The `mj teams manifest` flags `--color-icon` and `--outline-icon`.
2. The agent's `LogoURL`: a data URL or an `https://` URL, in PNG, JPEG, GIF, WebP or SVG.
   - Color icon (192×192): the logo, centered and scaled to fit, on a transparent background.
   - Outline icon (32×32): the logo's shape in white on a transparent background. A logo with no transparent pixel gives the MJ outline icon.
3. The agent's `IconClass`, when it names a Font Awesome Free 6 icon:
   - The style comes from `fa-solid` or `fas`, `fa-regular` or `far`, and `fa-brands` or `fab`. No style means solid. A Pro-only style (`fa-light`, `fa-thin`, `fa-duotone`) uses the solid icon of the same name.
   - Older names work (`fa-search` gives `magnifying-glass`), from the aliases in `metadata/icon-families.json`. Other `fa-` words, such as `fa-fw` or `fa-lg`, are ignored.
   - Color icon: the icon in white, centered, on the accent color (the publisher `AccentColor`, else `#0076B6`).
   - Outline icon: the icon in white on a transparent background.
4. Else, the MJ icons. This includes custom classes such as `mj-icon-betty`.

The main bot uses the MJ icons, unless the CLI flags are given.

### The icon function

- It is in `@memberjunction/teams-app-manifest`. It takes the agent ID, `LogoURL`, `IconClass` and the accent color. It returns the color PNG, the outline PNG and the source (`Logo`, `FontAwesome` or `MJ`).
- It draws with `@resvg/resvg-js` and reads the icon SVGs from `@fortawesome/fontawesome-free` 6.7.2. Both are dependencies of the package.
- `@resvg/resvg-js` is a native binary that can be missing on a platform. It loads once, at the first icon, behind a memoized promise in a try/catch, with a comment that gives this reason. If it cannot load, MJ logs one warning and uses the MJ icons.
- The function never throws. On a problem it logs a warning with the agent name and the reason, and uses the next source in the icon rule (logo, then Font Awesome, then the MJ icons).
- **Logo download:** `https://` only, also after redirects. At most 5 seconds and 2 MB. The content type must be one of the image types above.
- **Cache:** one entry in memory for each agent, keyed by a hash of `LogoURL`, `IconClass` and the accent color. A changed key makes the icons again, so an `https://` logo is downloaded once for each change. An icon from a lower source than the agent asks for is made again after 5 minutes.

### Slack

- The Slack extension adds `GET {RootPath}/agent-icons/:agentID.png`, for example `/webhook/slack/agent-icons/<id>.png?v=<key>`. It needs no MJ login and is outside the Slack signature check.
  - An active agent gets its 192×192 color icon, with `Content-Type: image/png` and `Cache-Control: public, max-age=86400`. If the icon cannot be made from the agent's source, the route returns the icon of the next source in the icon rule.
  - An unknown or inactive agent gets 404.
  - `v` is the cache key, so a changed icon gets a new URL. Slack keeps images by URL. The key needs no drawing.
  - An icon from a lower source than the agent asks for (for example, the logo could not be read) gets `Cache-Control: public, max-age=300`, the time the server keeps a degraded icon. A logo outage during Slack's first fetch can still stay in Slack's own image cache.
- The Slack adapter sends this URL as `icon_url` (with `chat:write.customize`) when MJAPI's public URL from the server extension context starts with `https://`. Otherwise it keeps the old rule: the agent's `LogoURL` when it is an `https://` URL.
- Anyone who has an agent ID can get that agent's icon. Agent IDs are random UUIDs, and icons are not secret.

## Errors

| Case | Result |
|---|---|
| A bot's credential is missing, unreadable, or its `clientId` differs from `AppID` | That bot does not start. The log names the bot. The other bots start |
| No bots | The extension starts. Both routes return 404. No sender and no job alerts |
| Unknown or disabled path | 404 |
| Token for another bot's app ID | 401 |
| A rebuild fails | The bot leaves the map. The error is logged |
| The import save fails | An error in the log, and no main app runs |
| `Save` fails a check | A message for each field. Nothing is saved |
| `BuildAppPackage` without publisher details | An error that names the missing fields |
| `CheckLogin` fails | Microsoft's error text, for example `AADSTS7000215` |
| The caller has no permission | The operation refuses it |
| An agent icon cannot be made (bad URL, download limit, unknown file type, unknown icon name) | A warning with the agent name and the reason. The next source in the icon rule is used (logo, then Font Awesome icon, then MJ icons). The package build does not fail |
| `@resvg/resvg-js` cannot load | One warning. All bots use the MJ icons. MJAPI runs |
| Slack icon route for an unknown or inactive agent | 404 |
| `GetIcon` for an unknown agent | "The agent was not found." |
| The Teams extension health check cannot be read | `BotStates` is empty. The page shows the record status only |

A wrong secret does not stop a bot from starting, because the SDK gets tokens only when it sends. The **Check** button finds a wrong secret before you save.

## Tests

Each test is written first and seen to fail before the code is written.

- **MessagingAdapters**
  - Route: a path reaches its own bot, and an unknown or disabled path gets 404. Each bot's adapter has its own app ID and tenant.
  - Only the main bot registers the sender and starts job alerts.
  - `LockToDefaultAgent`:
    - a typed agent name does not switch the agent;
    - a thread follow-up after a handoff goes to the agent that took over;
    - the run gets no allow-list, so a task graph that names sub-agents is not refused.
  - Changes: a saved bot rebuilds only itself, a disabled bot leaves the map, a credential change rebuilds its bot, and a main bot change registers the sender again.
  - Import: it runs once, it does not run when a main bot exists, and a failed save falls back to the env values.
  - Slack `icon_url`: the route URL when the public URL is `https://`, else the `https://` logo, else none.
  - The Slack icon route returns a PNG with the cache header for an active agent, and 404 for an unknown or inactive agent.
- **MJServer operations**
  - Each `Save` check, including a path collision.
  - A failed bot save leaves no credential.
  - An empty secret on an update keeps the old one.
  - No output holds the secret.
  - `BuildAppPackage` raises the version.
  - `CheckLogin` returns Microsoft's error, with the request faked.
  - `Delete` removes both rows.
  - `GetSetupInfo` respects the API base path.
  - `GetSetupInfo` returns `BotStates` from the health check, and an empty list for bad health data.
  - `GetIcon` returns the PNG and its source, and refuses an unknown agent.
  - A caller without permission is refused.
- **TeamsAppManifest**
  - `ForSingleAgent` gives a menu with only `new`.
  - `NextAppVersion` works.
  - The shared step uses the agent's names and puts the agent icons in the zip.
  - Icons: the source order (CLI flags, logo, Font Awesome icon, MJ icons).
  - Font Awesome classes: style and name, an older name, a Pro style, an ignored word such as `fa-fw`, an unknown name, and a custom class.
  - The color PNG is 192×192 and the outline PNG is 32×32. Each outline pixel is white or transparent. A logo with no transparent pixel gives the MJ outline icon.
  - Logo download with a fake fetch: `http`, too large, wrong type, timeout, and a redirect to `http`.
  - It stops when the publisher details are missing.
- **ng-messaging-bots**
  - `bot-row-view.ts`: the state chip, the reason and the menu items for each state.
  - The rule that turns **Continue** on for each publish step.
- **MJCLI**
  - Records mode and `--agent`.
  - Overrides, and the saved `--app-version`.
  - Flags-only mode.
  - The "no main bot" message.
- **Integration tier (deterministic):** a bundle that runs Save → BuildAppPackage → Delete against the database and checks that a UI-role user is refused. The test environment needs an encryption key.
- **Explorer regression test** (`metadata-optional/regression-test`, T156): open Agent Relay > Microsoft Teams, and see **Add an agent to Teams** and the apps table, with no error.
- **Gates:** `check:guards` and `check:standards`.
- **Live test on a clean database:**
  1. Import the main bot from the env values, then check that DMs and job alerts still work.
  2. Add a Sage bot with a second Azure Bot.
  3. Upload the zip to Teams and chat with Sage.
  4. Check one handoff.
  5. Change the secret while MJAPI runs.
  6. The Teams app shows the agent icon.
  7. A Slack reply shows the agent icon, when a Slack app is set up.

## Admin setup

### Once for each MJ instance

1. Put MJAPI on a public HTTPS address.
2. Add the `TeamsMessagingExtension` entry to `mj.config.cjs`.
3. Set up an encryption key for MJ field-level encryption.
4. Make the MJ user named by `ContextUserEmail`.
5. In Explorer > Agent Relay > Microsoft Teams, fill in the App listing.
6. Add the All agents app: in the add panel, step 1 lists **All agents (MJ)** first. An install that already has the env values gets the All agents app from the import.

### For each agent

1. **In Explorer,** select **Add an agent to Teams** in Agent Relay > Microsoft Teams, or **Add to Teams** on the agent form.
2. **Step 2 (Connect):** follow the Azure steps in the panel:
   1. Make an Azure Bot.
   2. Paste the endpoint URL from the panel into its messaging endpoint.
   3. Turn on the Microsoft Teams channel.
   4. Make a client secret.

   Then enter the App ID, tenant ID and secret, and select **Check login**.
3. **Step 3:** check the Teams app texts and the icon, then select **Save and start**.
4. **Step 4:** select **Download Teams app** and upload it in Teams or in the Teams admin center.

## Delivery

- **Order:** the connector PR (`CB-teams-notification-dm`), then the notification channel PR (`CB-teams-notification-channel`). This branch goes into the channel PR.
- **Branch:** `CB-teams-agent-bots`, in the worktree `~/workplace/MJ-teams-bots`. It is cut from the committed channel branch and merges into it.
- **Database:** `MJ_6_3_CLEAN_teams_bots`, built clean.
- **Migration:** one T-SQL migration in `migrations/v6/`, named for the next release, with the CodeGen output appended. The PostgreSQL migration is made at release time.
- **Metadata:**
  - the entity permissions;
  - the six remote operations and their types;
  - the `IMessagingBotAppSettings` JSON type.
- **Changeset:** `minor`. It lists every changed package.
- **Packages:**
  - core-entities: the engine and the entity subclass;
  - MessagingAdapters, including the Slack icon route;
  - MJServer;
  - TeamsAppManifest, including the icon function and its two new dependencies;
  - MJCLI;
  - the new `ng-messaging-bots`;
  - the Explorer dashboards and core entity forms.
