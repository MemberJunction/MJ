# Teams Apps for Single MJ Agents

## Goal

An admin can publish one MJ agent as its own Microsoft Teams app, from MJ Explorer. Users find the app (for example "Sage") in their organization's Teams app store, chat with it directly, and mention it as `@Sage` in channels.

MJAPI runs many Teams bots at the same time:

- **The main bot.** It has no agent set, so it serves every agent the user can run. It also sends MJ notification DMs and scheduled-job alerts.
- **Agent bots.** Each one serves one agent and only chats.

Every bot is an MJ record. `mj.config.cjs` only turns the Teams extension on. It holds no app IDs and no secrets.

### In scope

- The table `MJ: Messaging Bots`, with secrets in MJ Credentials.
- MJAPI runs one Bot Framework adapter for each bot, on one route that takes a path value.
- A one-time import of the existing environment settings into the main bot record.
- Remote operations to set up, check, package and delete bots.
- Explorer: a Chat Apps tab, a publish dialog, and a "Publish to Teams" button on the agent form.
- A single-agent mode in the Teams app package generator, and records mode in `mj teams manifest`.

### Out of scope

- Microsoft 365 Copilot custom engine agents. A later PR adds them after a live Copilot test.
- Slack bots. The table has a `Platform` column, but only `Teams` is allowed.
- Making the Azure Bot or uploading the app to Teams from MJ. Both stay manual, because MJ would need broad Microsoft Graph rights to do them.

## Architecture

```mermaid
graph LR
    subgraph Teams
        A1[MJ Bot app]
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
| `Name` | nvarchar(255), not null | Name shown in MJ, for example "MJ Bot" or "Sage" |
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
    ColorIconPngBase64?: string | null; // 192×192 PNG
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    RequestFileUploadPermission?: boolean | null;
}
```

### Secrets

Each bot has one `MJ: Credentials` row:
- **Type:** Azure Service Principal (`tenantId`, `clientId`, `clientSecret`).
- **Name:** `Teams bot: <bot name>`.
- **Storage:** MJ field-level encryption encrypts the `Values` field. The bot table holds no secret.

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
- **Developer:** create, read, update and delete.
- **Integration and UI:** read only.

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
   - MJAPI saves a credential and a main bot named "MJ Bot" as the system user, in one transaction.
   - The tenant is `MicrosoftAppTenantId` or `MICROSOFT_APP_TENANT_ID`. When the app type is multi-tenant or no tenant is set, the tenant is `botframework.com`.
   - MJAPI logs that the env values can be removed.
   - If the save fails, MJAPI uses the env values for this run and logs a warning.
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

### Changes while MJAPI runs

- `MessagingBotEngine` reports saves and deletes. `TeamsBotHost` also watches `MJ: Credentials` events for the credential IDs that bots use.
- A changed bot is rebuilt and replaces its map entry. Requests already in progress finish on the old adapter.
- A disabled or deleted bot leaves the map.
- If a rebuild fails, the bot leaves the map and the error is logged.
- When the main bot changes, MJAPI registers the sender again and restarts the job alerts with the new adapter.
- Other MJAPI servers get the change through MJ's Redis messages between servers. Without Redis, they get it at their next restart.

### Status

The extension status lists each bot's name, path and state: `Running`, `Disabled`, or `Failed` with the reason.

## Remote operations

The operations are declared in `metadata/remote-operations/`, with types in `metadata/remote-operations/types/messaging-bots.types.ts`. The server classes are in `packages/MJServer/src/operations/MessagingBotOperations.ts`.

- Every operation runs as the caller, so the caller's entity permissions apply.
- No operation returns or logs a secret.
- The operation resolver does not log inputs.

| Key | Input | Output | What it does |
|---|---|---|---|
| `MessagingBots.GetSetupInfo` | none | `TeamsEnabled`, `EndpointBaseURL`, `PublisherDetails` | Finds the Teams extension's `RootPath` in the server extensions and builds the URL with `ApiRoute(rootPath, { absolute: true })` |
| `MessagingBots.CheckLogin` | `BotID`, or `AppID` + `TenantID` + `ClientSecret` | `Success`, `Message` | Asks `login.microsoftonline.com/<tenant>/oauth2/v2.0/token` for a token with the scope `https://api.botframework.com/.default`. On failure, returns Microsoft's error text |
| `MessagingBots.Save` | `BotID` (empty = new), `AgentID` (empty = main bot), `Name`, `AppID`, `TenantID`, `ClientSecret` (empty on update = keep), `AppSettings` | `BotID`, `Path`, `EndpointURL` | Checks the input, makes the path, and saves the credential and the bot in one transaction |
| `MessagingBots.BuildAppPackage` | `BotID` | `FileName`, `ZipBase64`, `AppVersion` | Runs the shared package step |
| `MessagingBots.Delete` | `BotID` | `Deleted` | Deletes the bot and its credential in one transaction |

`Save` checks:
- `AppID` is a GUID.
- `TenantID` is a GUID or `botframework.com`.
- `AppID` is not used by another bot.
- The agent is active and can be run directly.
- The names and descriptions are within the Teams lengths.
- The icon is a 192×192 PNG.

`Save` makes the path from the agent name. It changes the name to lowercase, changes each run of other characters to a hyphen, and removes hyphens at the start and end. If the path is taken, it adds `-2`, `-3` and so on. An existing bot keeps its path.

Disabling a bot is a normal entity update of `Status`.

## Explorer

- **`@memberjunction/ng-messaging-bots`** (`packages/Angular/Generic/messaging-bots`) holds `MessagingBotDialogComponent`. It is a shared component with no routing.
- **The Communication dashboard** gets a **Chat Apps** tab. It lists each bot with its status, agent and endpoint URL. From it you can:
  - add the main bot or an agent bot;
  - edit, disable or delete a bot;
  - download its app package;
  - edit the publisher details through `ApplicationSettingEngine`.
- **The AI Agent form** gets a **Publish to Teams** button that opens the dialog with the agent set. When the agent already has a bot, the form shows "In Teams" and **Download app package**.
- **The dialog** has these fields:
  - **From Azure:** Microsoft App ID, Tenant ID (filled in from the publisher details) and Client secret, plus a **Check** button that calls `CheckLogin`.
  - **Endpoint URL:** read only, with a Copy button.
  - **Teams app:** name, short description and full description (filled in from the agent), color icon upload, and where the app can be used (default: 1:1 chat and teams).
- **If the publisher details are not set,** the dialog shows a warning with a link to the Chat Apps tab.
- **Icons:**
  - If the agent's `LogoURL` is a 192×192 PNG data URL, it is the default color icon.
  - Otherwise the MJ icon is the default.
  - The server never fetches a URL.
- **Download** turns `ZipBase64` into a file in the browser.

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
  3. Sets the icons: the color icon from `AppSettings`, else the MJ icon. The outline icon is always the MJ icon.
  4. Sets the version with `NextAppVersion(bot.AppVersion)` and saves the bot.
  5. Returns the zip and `TeamsAppPackageFileName(manifest)`.

### `mj teams manifest`

- **Records mode (default).** No flag builds the main bot's package; `--agent "<name>"` builds the package of that agent's bot. Both use `BuildMessagingBotAppPackage`.
- **Overrides.** Today's flags override record values for that run. Only `--app-version` is saved. `--app-version`, `--bot-id` and the publisher flags are optional.
- **Flags-only mode.** `--bot-id` with the publisher flags builds the package as before, without records.
- **No record and no `--bot-id`:** the command stops with "No Teams main bot found. Start MJAPI once to import it, or add it in Explorer > Communication > Chat Apps."

## Errors

| Case | Result |
|---|---|
| A bot's credential is missing, unreadable, or its `clientId` differs from `AppID` | That bot does not start. The log names the bot. The other bots start |
| No bots | The extension starts. Both routes return 404. No sender and no job alerts |
| Unknown or disabled path | 404 |
| Token for another bot's app ID | 401 |
| A rebuild fails | The bot leaves the map. The error is logged |
| The import save fails | The env values are used for this run, with a warning |
| `Save` fails a check | A message for each field. Nothing is saved |
| `BuildAppPackage` without publisher details | An error that names the missing fields |
| `CheckLogin` fails | Microsoft's error text, for example `AADSTS7000215` |
| The caller has no permission | The operation refuses it |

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
- **MJServer operations**
  - Each `Save` check, including a path collision.
  - A failed bot save leaves no credential.
  - An empty secret on an update keeps the old one.
  - No output holds the secret.
  - `BuildAppPackage` raises the version.
  - `CheckLogin` returns Microsoft's error, with the request faked.
  - `Delete` removes both rows.
  - `GetSetupInfo` respects the API base path.
  - A caller without permission is refused.
- **TeamsAppManifest**
  - `ForSingleAgent` gives a menu with only `new`.
  - `NextAppVersion` works.
  - The shared step uses the agent's names and the uploaded icon.
  - It stops when the publisher details are missing.
- **MJCLI**
  - Records mode and `--agent`.
  - Overrides, and the saved `--app-version`.
  - Flags-only mode.
  - The "no main bot" message.
- **Integration tier (deterministic):** a bundle that runs Save → BuildAppPackage → Delete against the database and checks that a UI-role user is refused. The test environment needs an encryption key.
- **Explorer regression test** (`metadata-optional/regression-test`): open Chat Apps, add an agent bot, and see its endpoint URL.
- **Gates:** `check:guards` and `check:standards`.
- **Live test on a clean database:**
  1. Import the main bot from the env values, then check that DMs and job alerts still work.
  2. Add a Sage bot with a second Azure Bot.
  3. Upload the zip to Teams and chat with Sage.
  4. Check one handoff.
  5. Change the secret while MJAPI runs.

## Admin setup

### Once for each MJ instance

1. Put MJAPI on a public HTTPS address.
2. Add the `TeamsMessagingExtension` entry to `mj.config.cjs`.
3. Set up an encryption key for MJ field-level encryption.
4. Make the MJ user named by `ContextUserEmail`.
5. In Explorer > Communication > Chat Apps, fill in the publisher details.
6. Add the main bot with its Azure Bot's app ID, tenant ID and secret. An install that already has the env values gets the main bot from the import.

### For each agent

1. **In Azure:**
   1. Make an Azure Bot.
   2. Copy the Microsoft App ID and App Tenant ID.
   3. Make a client secret.
   4. Turn on the Microsoft Teams channel.
2. **In Explorer,** on the agent form, select **Publish to Teams**:
   1. Enter the three values.
   2. Select **Check**, then **Publish**.
   3. Copy the endpoint URL.
3. **In Azure,** paste the endpoint URL into the Azure Bot's messaging endpoint.
4. **In Explorer,** select **Download app package**.
5. **In the Teams admin center,** upload the zip.

## Delivery

- **Order:** the connector PR (`CB-teams-notification-dm`), then the notification channel PR (`CB-teams-notification-channel`), then this PR.
- **Branch:** `CB-teams-agent-bots`, in the worktree `~/workplace/MJ-teams-bots`. It is cut from the committed channel branch and rebased onto `next` after the two PRs merge.
- **Database:** `MJ_6_3_CLEAN_teams_bots`, built clean.
- **Migration:** one T-SQL migration in `migrations/v6/`, named for the next release, with the CodeGen output appended. The PostgreSQL migration is made at release time.
- **Metadata:**
  - the entity permissions;
  - the five remote operations and their types;
  - the `IMessagingBotAppSettings` JSON type.
- **Changeset:** `minor`. It lists every changed package.
- **Packages:**
  - core-entities: the engine and the entity subclass;
  - MessagingAdapters;
  - MJServer;
  - TeamsAppManifest;
  - MJCLI;
  - the new `ng-messaging-bots`;
  - the Explorer dashboards and core entity forms.
