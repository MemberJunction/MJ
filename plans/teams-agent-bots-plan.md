# Teams Apps for Single MJ Agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Sub-agents run on **Opus** at **medium** effort.

**Goal:** An admin publishes one MJ agent as its own Microsoft Teams app from MJ Explorer, and MJAPI runs one Teams bot for each `MJ: Messaging Bots` record.

**Architecture:** A new table `__mj.MessagingBot` holds one row for each bot. Each bot's login is an `Azure Service Principal` row in `MJ: Credentials`. `MessagingBotEngine` (core-entities) caches the rows. In MJAPI, `TeamsBotHost` (MessagingAdapters) builds one Bot Framework `CloudAdapter` and one `TeamsAdapter` for each active bot, keyed by path, and rebuilds a bot when its row or credential changes. `TeamsMessagingExtension` registers `POST {RootPath}` (main bot) and `POST {RootPath}/:bot` (agent bots). Five remote operations (MJServer) let Explorer check, save, package and delete bots. `@memberjunction/teams-app-manifest` builds the app package from the records for Explorer and for `mj teams manifest`.

**Tech Stack:** TypeScript, Bot Framework SDK (`botbuilder` 4.23), Express 5, MJ BaseEngine/BaseEntity, MJ remote operations, Angular 21 standalone components, Vitest, T-SQL (Flyway), MJ CodeGen and metadata sync.

**Spec:** `plans/teams-agent-bots.md` (copied in Task 0 from the approved spec). Read the spec before each task.

## Global Constraints

- **Names (exact):**
  - Entity `MJ: Messaging Bots`, table `__mj.MessagingBot`.
  - `Platform` value list: `Teams`.
  - `Status` value list: `Active`, `Disabled`.
  - `AppVersion` default: `1.0.0`.
  - Credential type `Azure Service Principal`. Credential name `Teams bot: <bot name>`. Credential values `tenantId`, `clientId`, `clientSecret`.
  - Multi-tenant tenant value: `botframework.com`.
  - Publisher details: global Application Setting `Teams.PublisherDetails` (`ApplicationID` null).
  - Imported main bot name: `MJ Bot`.
- **Routes:** `POST {RootPath}` is the main bot. `POST {RootPath}/:bot` is an agent bot. Unknown or disabled path → 404. URLs shown to users come from `ApiRoute(path, { absolute: true })`.
- **Text limits:** ShortName 30, FullName 100, ShortDescription 80, FullDescription 4000, PublisherName 32. The color icon is a 192×192 PNG. Default scopes: `personal`, `team`.
- **Remote operation keys:** `MessagingBots.GetSetupInfo`, `MessagingBots.CheckLogin`, `MessagingBots.Save`, `MessagingBots.BuildAppPackage`, `MessagingBots.Delete`.
- **Secrets:** no secret goes into an output, a log line, an error message or the `MessagingAdapterSettings` object given to `TeamsAdapter`.
- **Agent bots:** `DefaultAgentName` is the agent's name, `LockToDefaultAgent` is true, `AllowedAgentIDs` is not set, `DisableDelegation` is false. DMs and job alerts belong to the main bot only.
- **TDD (user rule):** write each test first, run it, and see it fail for the expected reason. Then write the code. Write only tests that fail before the change.
- **MJ code rules:**
  - No `any`, no `as any`, no lazy `unknown`. No `.Get()`/`.Set()` on entities.
  - Compare IDs with `UUIDsEqual`. Use `UUIDSet`/`UUIDMap` for ID-keyed collections.
  - Public members PascalCase, private members camelCase.
  - Every module-level `MAX_*`/`DEFAULT_*` numeric constant and every `static readonly` number has a comment that says why.
  - Use `BaseSingleton`/`BaseEngine.getInstance` for singletons.
  - Never use direct SQL DML on entity tables.
  - Server code passes `contextUser`.
- **Comments (user rule):** short; they say what the code does now, not what changed or why it changed. JSDoc on important functions and classes.
- **Build:** pnpm workspace. Run `pnpm install` at the repo root only. Build one package with `cd packages/<Pkg> && pnpm run build`. Check the exit code, not a grep.
- **Never stage:** `mj.config.cjs`, `.env*`, `packages/MJAPI/.env`, `packages/GeneratedEntities/**`, `packages/MJAPI/src/generated/**`, `packages/MJExplorer/src/app/generated/**`, `sync` write-backs in `metadata/**`, `metadata/sql_logging`, `CodeGen_Run_*.sql`. Stage files by name; never `git add -A` or `git add .`.
- **Database:** use only `MJ_6_3_CLEAN_teams_bots`. Write the T-SQL migration only; the PostgreSQL migration is made at release time.
- **Other work:**
  - Do not change the worktrees `~/workplace/MJ-teams` or `~/workplace/MJ-teams-channel`, their databases or their servers.
  - Never stop the MJAPI on port 4000.
  - Ask the user before stopping the channel servers (MJAPI 4001, Explorer 4200).
- **Git:** ask the user once before the first commit on this branch. After the user approves, commit at the end of each task. Never push without asking. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and contain no session links.

## File Structure

**Database and metadata**
- `migrations/v6/V<timestamp>__v6.3.x__Messaging_Bot.sql`: the table, its rules, its descriptions, then the appended CodeGen output.
- `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`: the `AppSettings` JSON type.
- `metadata/entities/.entity-field-jsontype-messaging-bot.json`: links `AppSettings` to the JSON type.
- `metadata/entity-permissions/.messaging-bot-permissions.json`: Developer CRUD; Integration and UI read.
- `metadata/remote-operations/.messaging-bot-operations.json`: the five operations.
- `metadata/remote-operations/types/messaging-bots.types.ts`: their input and output types.
- `metadata/applications/.communication-application.json`: the Chat Apps tab.

**`packages/MJCoreEntities/src/custom/MessagingBots/`** (shared by browser and server)
- `messaging-bot-rules.ts`: constants, ID/tenant/path rules, path maker, bot finders.
- `messaging-bot-input.ts`: PNG size reader and the `Save` input checks.
- `teams-publisher-details.ts`: `ITeamsPublisherDetails`, parse and missing-field check.
- `MJMessagingBotEntityExtended.ts`: entity subclass with `Validate()`.
- `messaging-bot-store.ts`: saves or deletes a bot and its credential in one transaction.
- `packages/MJCoreEntities/src/engines/MessagingBotEngine.ts`: the cache.

**`packages/MessagingAdapters/src/`**
- `base/types.ts` and `base/BaseMessagingAdapter.ts`: `LockToDefaultAgent`.
- `teams/teams-bot-settings.ts`: `BotLogin`, credential/env reading, auth config, per-bot adapter settings.
- `teams/TeamsBotHost.ts`: the bot map: build, sync, find, status.
- `teams/teams-bot-import.ts`: `ImportMainBotOnce` (saves the main bot from the env settings on the first start).
- `teams/teams-bot-sources.ts`: `EngineTeamsBotSources` (engines → host).
- `teams/TeamsMessagingExtension.ts`: routes, main-bot sender and job alerts, health.

**`packages/TeamsAppManifest/src/`**
- `build-manifest.ts`, `manifest-types.ts`, `manifest-validation.ts`: `ForSingleAgent`.
- `app-version.ts`: `NextAppVersion`.
- `main-bot-agents.ts`: agent selection for the main bot's menu (moved from MJCLI).
- `messaging-bot-package.ts`: `BuildMessagingBotPackageContent` (pure) and `BuildMessagingBotAppPackage` (reads records, saves the version).

**`packages/MJCLI/src/`**
- `commands/teams/manifest.ts` and `lib/teams-manifest.ts`: records mode, overrides, flags-only mode.

**`packages/MJServer/src/operations/`**
- `MessagingBotOperations.ts`: the five server operations.
- `messaging-bot-operation-helpers.ts`: Teams config lookup, endpoint URL, permission check, Microsoft login check.

**`packages/Angular/Generic/messaging-bots/`** (new `@memberjunction/ng-messaging-bots`)
- `messaging-bot-form.ts`: pure form defaults, checks, endpoint preview, save input.
- `messaging-bot-dialog.component.ts`: the publish dialog.
- `messaging-bot-list.component.ts`: Chat Apps list and publisher details.
- `publish-to-teams-button.component.ts`: the AI Agent form button.
- `download-base64-file.ts`: browser download.

**Explorer**
- `packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts`: the Chat Apps tab.
- `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html`: the button.

**Tests**
- `packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts` and `metadata-optional/integration-test/tests/integration/.IT195-messaging-bots.json`.
- `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json` (scaffolded by the CLI).

---
### Task 0: Workspace, branch and clean database

The lead session does this task, not a sub-agent. It needs the user.

**Files:**
- Create: `plans/teams-agent-bots.md` (copy of the approved spec)
- Create: `plans/teams-agent-bots-plan.md` (copy of this plan)
- Local only, never staged: `.env`, `mj.config.cjs`

- [ ] **Step 1: Check the prerequisites**

The branch is cut from the committed notification channel branch. That branch must already hold the connector work, including `packages/TeamsAppManifest` and `mj teams manifest`.

Run:
```bash
cd ~/workplace/MJ-teams-channel
git log --oneline -3
git ls-tree -r --name-only HEAD | grep -E "^packages/TeamsAppManifest/src/build-manifest.ts$|^packages/MJCLI/src/commands/teams/manifest.ts$|^packages/MessagingAdapters/src/teams/TeamsJobAlerts.ts$"
git status --short | grep -v "^??" | wc -l
```
Expected:
- The head is a commit after `9d8905f43c`.
- All three paths are printed.
- The count is `0`, or only the known local files (`mj.config.cjs`, `.env` link, lockfile drift).

If a path is missing: stop and tell the user that the connector and channel work must be committed first.

- [ ] **Step 2: Make the worktree and branch**

```bash
git -C ~/workplace/MJ-teams-channel worktree add ~/workplace/MJ-teams-bots -b CB-teams-agent-bots CB-teams-notification-channel
cd ~/workplace/MJ-teams-bots
git branch -vv | grep "^\*"
```
Expected: `* CB-teams-agent-bots <sha> <subject>` with **no** `[origin/...]` part. If it shows `[origin/next]`, run `git branch --unset-upstream`.

- [ ] **Step 3: Copy the spec and this plan**

```bash
mkdir -p plans
cp <scratchpad>/agent-teams-apps/teams-agent-bots.md plans/teams-agent-bots.md
cp <scratchpad>/agent-teams-apps/teams-agent-bots-plan.md plans/teams-agent-bots-plan.md
```

- [ ] **Step 4: Local settings for the new database**

```bash
cp ~/workplace/MJ-teams-channel/.env .env
sed -i '' 's/^DB_DATABASE=.*/DB_DATABASE=MJ_6_3_CLEAN_teams_bots/' .env
grep -c "^MJ_BASE_ENCRYPTION_KEY=." .env
cp ~/workplace/MJ-teams-channel/mj.config.cjs mj.config.cjs
```
Expected: the `grep -c` prints `1`. MJ field-level encryption needs the key, because the bot credentials are encrypted. Never print the `.env` values.

If `packages/MJAPI/.env` is a link in the channel worktree, make the same link here: `ln -s ../../.env packages/MJAPI/.env`.

- [ ] **Step 5: Make the empty database**

```bash
set -a; source .env; set +a
sqlcmd -S "$DB_HOST,$DB_PORT" -U "$DB_USERNAME" -P "$DB_PASSWORD" -C -Q "IF DB_ID('MJ_6_3_CLEAN_teams_bots') IS NULL CREATE DATABASE [MJ_6_3_CLEAN_teams_bots]"
```
Expected: no error output.

- [ ] **Step 6: Install, build and bootstrap the baseline**

```bash
pnpm install
pnpm run build > /tmp/teams-bots-build.log 2>&1; echo "EXIT=$?"
pnpm mj migrate
pnpm mj codegen --skipfiles
pnpm mj sync push --dir=metadata --ci
pnpm mj codegen --skipdb
git status --short
```
Expected:
- `EXIT=0`.
- Each `mj` command ends without an error.
- `git status` shows only local files. If CodeGen changed tracked files, read the diff and tell the user before going on.
- Restore `sync` write-backs with `git diff --name-only metadata | xargs -I{} sh -c 'git show HEAD:{} > {}'`. Do this only for tracked files.

- [ ] **Step 7: Record the baseline unit test counts**

```bash
for p in MJCoreEntities MessagingAdapters MJServer TeamsAppManifest MJCLI; do (cd packages/$p && pnpm test 2>&1 | grep -E "Tests +[0-9]" | sed "s/^/$p: /"); done
```
Expected: one line for each package, with pass counts. Keep the counts for the final report.

- [ ] **Step 8: Ask the user about commits**

Ask the user: "May I commit at the end of each task on `CB-teams-agent-bots`? I will not push." Go on with the next task. Commit only after a yes.

---

### Task 1: Migration, JSON type and entity permissions

**Files:**
- Create: `migrations/v6/V<timestamp>__v6.3.x__Messaging_Bot.sql`
- Create: `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`
- Create: `metadata/entities/.entity-field-jsontype-messaging-bot.json`
- Create: `metadata/entity-permissions/.messaging-bot-permissions.json`
- Regenerated by CodeGen (commit them): `packages/MJCoreEntities/src/generated/**`, the MJServer generated resolvers, the generated Explorer form, the class-registration manifests

**Interfaces:**
- Produces:
  - entity `MJ: Messaging Bots` with class `MJMessagingBotEntity` (core-entities);
  - the typed accessor `AppSettingsObject: MJMessagingBotEntity_IMessagingBotAppSettings | null`;
  - `MJMessagingBotEntity['Platform']` = `'Teams'`;
  - `MJMessagingBotEntity['Status']` = `'Active' | 'Disabled'`.

A migration has no unit test. The integration bundle in Task 17 checks it against the database.

- [ ] **Step 1: Write the migration**

Run `date +"%Y%m%d%H%M"` and use the output as `<timestamp>`. It must sort after `202612021343`, the channel PR's last migration. Create `migrations/v6/V<timestamp>__v6.3.x__Messaging_Bot.sql`:

```sql
-- Messaging bots: one row for each chat platform bot that MJAPI runs.
-- A row with no AgentID is the platform's main bot; a row with an AgentID serves that agent only.
--
-- Conventions (migrations/CLAUDE.md):
--   - Plain DDL + sp_addextendedproperty only (no existence guards).
--   - COLLATE SQL_Latin1_General_CP1_CI_AS on every string column.
--   - __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes come from CodeGen.
--   - PostgreSQL counterpart is made at release time.

CREATE TABLE [${flyway:defaultSchema}].[MessagingBot] (
    [ID]           UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_MessagingBot_ID] DEFAULT (NEWSEQUENTIALID()),
    [Platform]     NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MessagingBot_Platform] DEFAULT (N'Teams'),
    [Name]         NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [AgentID]      UNIQUEIDENTIFIER NULL,
    [AppID]        NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [CredentialID] UNIQUEIDENTIFIER NOT NULL,
    [Path]         NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Status]       NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MessagingBot_Status] DEFAULT (N'Active'),
    [AppVersion]   NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MessagingBot_AppVersion] DEFAULT (N'1.0.0'),
    [AppSettings]  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_MessagingBot] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_MessagingBot_AIAgent] FOREIGN KEY ([AgentID])
        REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID]),
    CONSTRAINT [FK_MessagingBot_Credential] FOREIGN KEY ([CredentialID])
        REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [CK_MessagingBot_Platform] CHECK ([Platform] IN (N'Teams')),
    CONSTRAINT [CK_MessagingBot_Status] CHECK ([Status] IN (N'Active', N'Disabled')),
    CONSTRAINT [CK_MessagingBot_Shape] CHECK (([AgentID] IS NULL AND [Path] IS NULL) OR ([AgentID] IS NOT NULL AND [Path] IS NOT NULL))
);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_MessagingBot_MainBot]
    ON [${flyway:defaultSchema}].[MessagingBot] ([Platform])
    WHERE [AgentID] IS NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_MessagingBot_Agent]
    ON [${flyway:defaultSchema}].[MessagingBot] ([Platform], [AgentID])
    WHERE [AgentID] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_MessagingBot_AppID]
    ON [${flyway:defaultSchema}].[MessagingBot] ([Platform], [AppID]);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_MessagingBot_Path]
    ON [${flyway:defaultSchema}].[MessagingBot] ([Platform], [Path])
    WHERE [Path] IS NOT NULL;
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'A chat platform bot that MJAPI runs. A row with no AgentID is the platform''s main bot, which serves every agent the user can run and sends notification DMs and scheduled-job alerts. A row with an AgentID is an agent bot that serves that agent only.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Chat platform of the bot. Only Teams is supported.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'Platform';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Name of the bot shown in MJ, for example MJ Bot or Sage.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'Name';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Agent that the bot serves. Null for the main bot.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'AgentID';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Microsoft App ID of the Azure Bot. It is also the Teams app ID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'AppID';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Azure Service Principal credential that holds the bot''s tenant ID, client ID and client secret. The bot row holds no secret.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'CredentialID';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Last part of the agent bot''s messaging endpoint, for example sage in /webhook/teams/sage. Lowercase letters, digits and hyphens. Null for the main bot.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'Path';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Active bots run in MJAPI. Disabled bots do not, and their endpoint returns 404.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'Status';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Version of the last Teams app package built for the bot. Each package build raises the patch number.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'AppVersion';
GO
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON (IMessagingBotAppSettings): Teams app names, descriptions, color icon, scopes and file upload permission. Empty fields use defaults from the agent and the publisher details.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MessagingBot',
    @level2type = N'COLUMN', @level2name = N'AppSettings';
GO
```

- [ ] **Step 2: Apply it and run the database half of CodeGen**

```bash
pnpm mj migrate
pnpm mj codegen --skipfiles
ls CodeGen_Run_*.sql migrations/CodeGen_Run_*.sql 2>/dev/null
```
Expected: the migration applies, CodeGen ends without an error, and one `CodeGen_Run_*.sql` file is listed. Do **not** run a full `mj codegen` here: it would empty `remote_operations.ts`.

- [ ] **Step 3: Write the JSON type and link it to the column**

Create `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`:
```ts
/** Teams app fields for one messaging bot. Empty fields use defaults from the agent and the publisher details. */
export interface IMessagingBotAppSettings {
    /** Short app name, at most 30 characters. Default: the agent name, or "MemberJunction" for the main bot. */
    ShortName?: string | null;
    /** Full app name, at most 100 characters. */
    FullName?: string | null;
    /** Short description, at most 80 characters. */
    ShortDescription?: string | null;
    /** Full description, at most 4000 characters. */
    FullDescription?: string | null;
    /** Color icon: a 192×192 PNG as base64, without a data: prefix. Default: the MJ icon. */
    ColorIconPngBase64?: string | null;
    /** Where people can use the app. Default: personal and team. */
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    /** Asks Teams for permission to read files that people attach. Default: false. */
    RequestFileUploadPermission?: boolean | null;
}
```

Create `metadata/entities/.entity-field-jsontype-messaging-bot.json`:
```json
[
  {
    "fields": {
      "Name": "MJ: Messaging Bots"
    },
    "relatedEntities": {
      "MJ: Entity Fields": [
        {
          "fields": {
            "JSONType": "IMessagingBotAppSettings",
            "JSONTypeIsArray": false,
            "JSONTypeDefinition": "@file:JSONType-interfaces/IMessagingBotAppSettings.ts"
          },
          "primaryKey": {
            "ID": "@lookup:MJ: Entity Fields.EntityID=@lookup:MJ: Entities.Name=MJ: Messaging Bots&Name=AppSettings"
          }
        }
      ]
    },
    "primaryKey": {
      "ID": "@lookup:MJ: Entities.Name=MJ: Messaging Bots"
    }
  }
]
```
If CodeGen gave the entity a different name, stop and tell the user. Print it with:
```bash
grep -n "MessagingBot" packages/MJCoreEntities/src/generated/entities/__mj.ts | head -3
```

- [ ] **Step 4: Write the entity permissions**

Make three IDs. Never type a UUID by hand:
```bash
for i in 1 2 3; do uuidgen | tr '[:lower:]' '[:upper:]'; done
```
Create `metadata/entity-permissions/.messaging-bot-permissions.json`. Put the three printed IDs in place of `ID_FROM_UUIDGEN_1`, `ID_FROM_UUIDGEN_2` and `ID_FROM_UUIDGEN_3`:
```json
[
  {
    "fields": {
      "EntityID": "@lookup:MJ: Entities.Name=MJ: Messaging Bots",
      "RoleID": "@lookup:MJ: Roles.Name=Developer",
      "Type": "Allow",
      "CanRead": true,
      "CanCreate": true,
      "CanUpdate": true,
      "CanDelete": true
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_1" }
  },
  {
    "fields": {
      "EntityID": "@lookup:MJ: Entities.Name=MJ: Messaging Bots",
      "RoleID": "@lookup:MJ: Roles.Name=Integration",
      "Type": "Allow",
      "CanRead": true,
      "CanCreate": false,
      "CanUpdate": false,
      "CanDelete": false
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_2" }
  },
  {
    "fields": {
      "EntityID": "@lookup:MJ: Entities.Name=MJ: Messaging Bots",
      "RoleID": "@lookup:MJ: Roles.Name=UI",
      "Type": "Allow",
      "CanRead": true,
      "CanCreate": false,
      "CanUpdate": false,
      "CanDelete": false
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_3" }
  }
]
```
Then check that no placeholder is left: `grep -c ID_FROM_UUIDGEN metadata/entity-permissions/.messaging-bot-permissions.json` must print `0`.

CodeGen may already have written default permission rows for the new entity. If `pnpm mj sync push` reports a unique-key conflict on `(EntityID, RoleID, Type)`, stop and show the user the conflict. Do not delete rows by SQL.

- [ ] **Step 5: Push the metadata and generate the files**

```bash
pnpm mj sync push --dir=metadata --ci
pnpm mj codegen --skipdb
grep -n "class MJMessagingBotEntity\b\|AppSettingsObject\|MJMessagingBotEntity_IMessagingBotAppSettings" packages/MJCoreEntities/src/generated/entities/__mj.ts | head
```
Expected: the class, the accessor and the JSON type are all printed.

- [ ] **Step 6: Append the CodeGen SQL and clean up**

```bash
MIG=$(ls migrations/v6/V*__v6.3.x__Messaging_Bot.sql)
RUN=$(ls CodeGen_Run_*.sql migrations/CodeGen_Run_*.sql 2>/dev/null | head -1)
{ for i in $(seq 1 55); do echo; done
  echo "-- ============================================================================="
  echo "-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND"
  echo "--"
  echo "-- Everything below this banner was emitted by \`mj codegen\` (\`CodeGen_Run_*.sql\`)"
  echo "-- and contains Entity / EntityField metadata inserts, regenerated base views,"
  echo "-- spCreate / spUpdate / spDelete stored procedures, update triggers, permission"
  echo "-- grants, and extended properties."
  echo "-- ============================================================================="
  echo
  cat "$RUN"; } >> "$MIG"
rm "$RUN"
git diff --name-only metadata | grep -v "messaging-bot" | xargs -I{} sh -c 'git show HEAD:{} > {}'
node .github/scripts/check-migration-entityfield-sequence.mjs
npm run check:codegen-tail
```
Expected: both checks pass. If the sequence check fails, change each literal `Sequence` value in the appended block to `(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '<the entity ID in that INSERT>')`.

- [ ] **Step 7: Build core-entities and look at the diff**

```bash
cd packages/MJCoreEntities && pnpm run build; echo "EXIT=$?"; cd ../..
git status --short
```
Expected: `EXIT=0`. The changed files are:
- the migration and the three metadata files;
- the generated entity, Zod schema, resolver and form files;
- the class-registration manifests.

Read any other change before going on.

- [ ] **Step 8: Commit**

```bash
git add plans/teams-agent-bots.md plans/teams-agent-bots-plan.md migrations/v6/V*__v6.3.x__Messaging_Bot.sql \
  metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts metadata/entities/.entity-field-jsontype-messaging-bot.json \
  metadata/entity-permissions/.messaging-bot-permissions.json
git add $(git status --short | awk '$1=="M"||$1=="??"{print $2}' | grep -E "^packages/(MJCoreEntities/src/generated|MJServer/src/generated|Angular/.*/generated|ServerBootstrap/src/generated)/")
git status --short
git commit -m "feat(messaging-bots): add MJ: Messaging Bots table, JSON type and permissions

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 2: Shared bot rules, input checks and the entity subclass (core-entities)

**Files:**
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts`
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-input.ts`
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/MJMessagingBotEntityExtended.ts`
- Modify: `packages/MJCoreEntities/src/index.ts` (add three `export *` lines next to the other `./custom/...` lines)
- Test: `packages/MJCoreEntities/src/__tests__/messaging-bot-rules.test.ts`
- Test: `packages/MJCoreEntities/src/__tests__/messaging-bot-input.test.ts`

**Interfaces:**
- Consumes: `MJMessagingBotEntity`, `MJMessagingBotEntity_IMessagingBotAppSettings` (Task 1).
- Produces, from `messaging-bot-rules.ts`:
  - Constants: `MULTI_TENANT_BOT_TENANT = 'botframework.com'`, `BOT_CREDENTIAL_TYPE = 'Azure Service Principal'`, `IMPORTED_MAIN_BOT_NAME = 'MJ Bot'`, `MESSAGING_BOTS_ENTITY = 'MJ: Messaging Bots'`, `TEAMS_APP_TEXT_LIMITS`, `TEAMS_COLOR_ICON_SIZE = 192`, `TEAMS_APP_SCOPES`.
  - Types: `MessagingBotPlatform`, `MessagingBotAppSettings`, `MessagingBotRow`, `MessagingBotFieldError { Field: string; Message: string }`.
  - Checks: `IsGuid(v): boolean`, `IsValidBotTenant(v): boolean`, `IsValidBotPath(v): boolean`.
  - `MakeBotPath(agentName: string, takenPaths: Iterable<string>): string`.
  - `CredentialNameForBot(botName: string): string`.
  - `MessagingBotFieldProblems(fields: Pick<MJMessagingBotEntity,'AppID'|'Path'>): MessagingBotFieldError[]`.
  - Finders: `FindMainBot(bots, platform)`, `FindBotForAgent(bots, agentID, platform)`, `FindBotByPath(bots, platform, path)`.
- Produces, from `messaging-bot-input.ts`:
  - `ReadPngImageSize(bytes: Uint8Array): { Width: number; Height: number } | null`.
  - `Base64ToBytes(base64: string): Uint8Array | null`.
  - `MessagingBotInputToCheck`, `MessagingBotCheckContext`.
  - `CheckMessagingBotInput(input, context): MessagingBotFieldError[]`.
- Produces: class `MJMessagingBotEntityExtended`, registered for `MJ: Messaging Bots`.

- [ ] **Step 1: Write the failing tests for the rules**

Create `packages/MJCoreEntities/src/__tests__/messaging-bot-rules.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import {
    FindBotByPath,
    FindBotForAgent,
    FindMainBot,
    IsGuid,
    IsValidBotPath,
    IsValidBotTenant,
    MakeBotPath,
    MessagingBotFieldProblems,
    type MessagingBotRow,
} from '../custom/MessagingBots/messaging-bot-rules';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

function row(overrides: Partial<MessagingBotRow>): MessagingBotRow {
    return { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', AgentID: null, AppID: APP_ID, Path: null, ...overrides };
}

describe('MakeBotPath', () => {
    it('makes a lowercase path from the agent name', () => {
        expect(MakeBotPath('Sage', [])).toBe('sage');
        expect(MakeBotPath('Query Builder!', [])).toBe('query-builder');
        expect(MakeBotPath('  --Data__Agent 2--  ', [])).toBe('data-agent-2');
    });
    it('adds -2, -3 when the path is taken', () => {
        expect(MakeBotPath('Sage', ['sage'])).toBe('sage-2');
        expect(MakeBotPath('Sage', ['SAGE', 'sage-2'])).toBe('sage-3');
    });
    it('uses "agent" when the name has no letters or digits', () => {
        expect(MakeBotPath('***', [])).toBe('agent');
    });
});

describe('IsValidBotPath', () => {
    it('accepts lowercase letters, digits and single hyphens', () => {
        expect(IsValidBotPath('sage')).toBe(true);
        expect(IsValidBotPath('query-builder-2')).toBe(true);
    });
    it('refuses other paths', () => {
        for (const bad of ['', 'Sage', '-sage', 'sage-', 'sa--ge', 'sa ge', 'sa/ge']) {
            expect(IsValidBotPath(bad)).toBe(false);
        }
    });
});

describe('IsGuid and IsValidBotTenant', () => {
    it('accepts GUIDs in either case', () => {
        expect(IsGuid(APP_ID)).toBe(true);
        expect(IsGuid(APP_ID.toLowerCase())).toBe(true);
        expect(IsGuid('not-a-guid')).toBe(false);
        expect(IsGuid(null)).toBe(false);
    });
    it('accepts a tenant GUID or botframework.com', () => {
        expect(IsValidBotTenant(APP_ID)).toBe(true);
        expect(IsValidBotTenant('botframework.com')).toBe(true);
        expect(IsValidBotTenant('contoso.com')).toBe(false);
    });
});

describe('MessagingBotFieldProblems', () => {
    it('reports an AppID that is not a GUID and a bad path', () => {
        const problems = MessagingBotFieldProblems({ AppID: 'abc', Path: 'Bad Path' });
        expect(problems.map((p) => p.Field)).toEqual(['AppID', 'Path']);
    });
    it('reports nothing for a valid main bot or agent bot', () => {
        expect(MessagingBotFieldProblems({ AppID: APP_ID, Path: null })).toEqual([]);
        expect(MessagingBotFieldProblems({ AppID: APP_ID, Path: 'sage' })).toEqual([]);
    });
});

describe('bot finders', () => {
    const main = row({});
    const sage = row({ ID: 'B0000000-0000-0000-0000-000000000002', AgentID: AGENT_ID, Path: 'sage', AppID: 'A0000000-0000-0000-0000-000000000002' });
    it('finds the main bot, an agent bot and a bot by path', () => {
        expect(FindMainBot([sage, main], 'Teams')).toBe(main);
        expect(FindBotForAgent([main, sage], AGENT_ID.toLowerCase(), 'Teams')).toBe(sage);
        expect(FindBotByPath([main, sage], 'Teams', 'SAGE')).toBe(sage);
        expect(FindBotByPath([main, sage], 'Teams', 'nope')).toBeUndefined();
    });
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-rules.test.ts`
Expected: FAIL, because `../custom/MessagingBots/messaging-bot-rules` cannot be resolved.

- [ ] **Step 3: Write the rules**

Create `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts`:
```ts
import { UUIDsEqual } from '@memberjunction/global';
import type { MJMessagingBotEntity, MJMessagingBotEntity_IMessagingBotAppSettings } from '../../generated/entity_subclasses';

/** Tenant value of a multi-tenant bot. The Bot Framework SDK logs multi-tenant bots in to this tenant. */
export const MULTI_TENANT_BOT_TENANT = 'botframework.com';

/** Credential type that holds a bot's tenant ID, client ID and client secret. */
export const BOT_CREDENTIAL_TYPE = 'Azure Service Principal';

/** Name of the main bot that MJAPI makes from the environment settings. */
export const IMPORTED_MAIN_BOT_NAME = 'MJ Bot';

/** Entity name of the bot table. */
export const MESSAGING_BOTS_ENTITY = 'MJ: Messaging Bots';

/** Teams app text limits, from the Teams app manifest schema. */
export const TEAMS_APP_TEXT_LIMITS = {
    ShortName: 30,
    FullName: 100,
    ShortDescription: 80,
    FullDescription: 4000,
    PublisherName: 32,
} as const;

/** Width and height of a Teams color icon, from the Teams app manifest schema. */
export const TEAMS_COLOR_ICON_SIZE = 192;

/** Places where people can use a Teams app. */
export const TEAMS_APP_SCOPES = ['personal', 'team', 'groupChat'] as const;

/** Longest bot path: the width of the `Path` column. */
const MAX_BOT_PATH_LENGTH = 100;

/** Characters kept free at the end of a made path for a `-N` suffix. */
const BOT_PATH_SUFFIX_ROOM = 10;

const GUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const BOT_PATH_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Chat platform of a bot. */
export type MessagingBotPlatform = MJMessagingBotEntity['Platform'];

/** The `AppSettings` JSON of a bot. */
export type MessagingBotAppSettings = MJMessagingBotEntity_IMessagingBotAppSettings;

/** The bot fields that the finders and checks need. */
export type MessagingBotRow = Pick<MJMessagingBotEntity, 'ID' | 'Platform' | 'AgentID' | 'AppID' | 'Path'>;

/** A problem with one field of a bot. */
export interface MessagingBotFieldError {
    Field: string;
    Message: string;
}

/** True when the value is a GUID. */
export function IsGuid(value: string | null | undefined): boolean {
    return !!value && GUID_PATTERN.test(value.trim());
}

/** True when the value is a tenant GUID or the multi-tenant value `botframework.com`. */
export function IsValidBotTenant(value: string | null | undefined): boolean {
    return IsGuid(value) || value?.trim().toLowerCase() === MULTI_TENANT_BOT_TENANT;
}

/** True when the path has only lowercase letters, digits and single hyphens, and fits the column. */
export function IsValidBotPath(value: string | null | undefined): boolean {
    return !!value && value.length <= MAX_BOT_PATH_LENGTH && BOT_PATH_PATTERN.test(value);
}

/**
 * Makes an agent bot path from the agent name: lowercase, each run of other characters becomes one
 * hyphen, no hyphen at the start or end. Adds `-2`, `-3` and so on when the path is taken.
 */
export function MakeBotPath(agentName: string, takenPaths: Iterable<string>): string {
    const base = agentName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_BOT_PATH_LENGTH - BOT_PATH_SUFFIX_ROOM)
        .replace(/-+$/g, '') || 'agent';
    const taken = new Set([...takenPaths].map((path) => path.toLowerCase()));
    if (!taken.has(base)) {
        return base;
    }
    let suffix = 2;
    while (taken.has(`${base}-${suffix}`)) {
        suffix++;
    }
    return `${base}-${suffix}`;
}

/** Name of the credential that holds a bot's login. */
export function CredentialNameForBot(botName: string): string {
    return `Teams bot: ${botName}`;
}

/** Format problems of the fields that every bot save checks. */
export function MessagingBotFieldProblems(fields: Pick<MJMessagingBotEntity, 'AppID' | 'Path'>): MessagingBotFieldError[] {
    const problems: MessagingBotFieldError[] = [];
    if (!IsGuid(fields.AppID)) {
        problems.push({ Field: 'AppID', Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' });
    }
    if (fields.Path != null && !IsValidBotPath(fields.Path)) {
        problems.push({ Field: 'Path', Message: 'The path can have only lowercase letters, digits and single hyphens.' });
    }
    return problems;
}

/** The platform's main bot: the bot with no agent. */
export function FindMainBot<T extends Pick<MJMessagingBotEntity, 'Platform' | 'AgentID'>>(bots: readonly T[], platform: MessagingBotPlatform): T | undefined {
    return bots.find((bot) => bot.Platform === platform && !bot.AgentID);
}

/** The platform's bot for one agent. */
export function FindBotForAgent<T extends Pick<MJMessagingBotEntity, 'Platform' | 'AgentID'>>(
    bots: readonly T[],
    agentID: string,
    platform: MessagingBotPlatform,
): T | undefined {
    return bots.find((bot) => bot.Platform === platform && !!bot.AgentID && UUIDsEqual(bot.AgentID, agentID));
}

/** The platform's bot with this path. Case is ignored. */
export function FindBotByPath<T extends Pick<MJMessagingBotEntity, 'Platform' | 'Path'>>(
    bots: readonly T[],
    platform: MessagingBotPlatform,
    path: string,
): T | undefined {
    const wanted = path.toLowerCase();
    return bots.find((bot) => bot.Platform === platform && bot.Path?.toLowerCase() === wanted);
}
```

- [ ] **Step 4: Run it and see it pass**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-rules.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing tests for the input checks**

Create `packages/MJCoreEntities/src/__tests__/messaging-bot-input.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { CheckMessagingBotInput, ReadPngImageSize, type MessagingBotCheckContext, type MessagingBotInputToCheck } from '../custom/MessagingBots/messaging-bot-input';
import type { MessagingBotRow } from '../custom/MessagingBots/messaging-bot-rules';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_APP_ID = '99999999-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

function pngBase64(width: number, height: number): string {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, width);
    new DataView(bytes.buffer).setUint32(20, height);
    return btoa(String.fromCharCode(...bytes));
}

function input(overrides: Partial<MessagingBotInputToCheck> = {}): MessagingBotInputToCheck {
    return { BotID: null, AgentID: AGENT_ID, Name: 'Sage', AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'secret', AppSettings: null, ...overrides };
}

function context(overrides: Partial<MessagingBotCheckContext> = {}): MessagingBotCheckContext {
    return { Bots: [], Platform: 'Teams', AgentProblem: null, ...overrides };
}

function fields(input: MessagingBotInputToCheck, ctx: MessagingBotCheckContext): string[] {
    return CheckMessagingBotInput(input, ctx).map((error) => error.Field);
}

describe('CheckMessagingBotInput', () => {
    it('accepts a valid new agent bot', () => {
        expect(CheckMessagingBotInput(input(), context())).toEqual([]);
    });
    it('refuses an App ID that is not a GUID and a bad tenant', () => {
        expect(fields(input({ AppID: 'abc', TenantID: 'contoso.com' }), context())).toEqual(['AppID', 'TenantID']);
    });
    it('accepts botframework.com as the tenant', () => {
        expect(fields(input({ TenantID: 'botframework.com' }), context())).toEqual([]);
    });
    it('needs a secret for a new bot but not for an update', () => {
        expect(fields(input({ ClientSecret: '' }), context())).toEqual(['ClientSecret']);
        const existing: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: existing.ID, ClientSecret: '' }), context({ Bots: [existing] }))).toEqual([]);
    });
    it('needs a tenant for a new bot but not for an update', () => {
        expect(fields(input({ TenantID: '' }), context())).toEqual(['TenantID']);
        const existing: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: existing.ID, TenantID: '' }), context({ Bots: [existing] }))).toEqual([]);
    });
    it('refuses an App ID that another bot uses', () => {
        const other: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000009', Platform: 'Teams', AgentID: null, AppID: APP_ID.toLowerCase(), Path: null };
        expect(fields(input(), context({ Bots: [other] }))).toEqual(['AppID']);
    });
    it('refuses a second main bot and a second bot for one agent', () => {
        const main: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000009', Platform: 'Teams', AgentID: null, AppID: OTHER_APP_ID, Path: null };
        expect(fields(input({ AgentID: null }), context({ Bots: [main] }))).toEqual(['AgentID']);
        const sage: MessagingBotRow = { ...main, AgentID: AGENT_ID, Path: 'sage' };
        expect(fields(input(), context({ Bots: [sage] }))).toEqual(['AgentID']);
    });
    it('refuses moving an existing bot to another agent', () => {
        const sage: MessagingBotRow = { ID: 'B0000000-0000-0000-0000-000000000001', Platform: 'Teams', AgentID: AGENT_ID, AppID: APP_ID, Path: 'sage' };
        expect(fields(input({ BotID: sage.ID, AgentID: 'AAAAAAAA-0000-0000-0000-000000000002' }), context({ Bots: [sage] }))).toEqual(['AgentID']);
    });
    it('reports the agent problem given by the caller', () => {
        expect(fields(input(), context({ AgentProblem: 'The agent is not active.' }))).toEqual(['AgentID']);
    });
    it('refuses texts longer than the Teams limits', () => {
        const settings = { ShortName: 'x'.repeat(31), FullName: 'x'.repeat(101), ShortDescription: 'x'.repeat(81), FullDescription: 'x'.repeat(4001) };
        expect(fields(input({ AppSettings: settings }), context())).toEqual([
            'AppSettings.ShortName', 'AppSettings.FullName', 'AppSettings.ShortDescription', 'AppSettings.FullDescription',
        ]);
    });
    it('refuses empty or unknown scopes', () => {
        expect(fields(input({ AppSettings: { Scopes: [] } }), context())).toEqual(['AppSettings.Scopes']);
    });
    it('accepts a 192x192 PNG icon and refuses other sizes', () => {
        expect(fields(input({ AppSettings: { ColorIconPngBase64: pngBase64(192, 192) } }), context())).toEqual([]);
        expect(fields(input({ AppSettings: { ColorIconPngBase64: pngBase64(64, 64) } }), context())).toEqual(['AppSettings.ColorIconPngBase64']);
        expect(fields(input({ AppSettings: { ColorIconPngBase64: 'not base64 !' } }), context())).toEqual(['AppSettings.ColorIconPngBase64']);
    });
});

describe('ReadPngImageSize', () => {
    it('reads the size from the PNG header', () => {
        const bytes = Uint8Array.from(atob(pngBase64(192, 96)), (c) => c.charCodeAt(0));
        expect(ReadPngImageSize(bytes)).toEqual({ Width: 192, Height: 96 });
    });
    it('returns null for other data', () => {
        expect(ReadPngImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    });
});
```

- [ ] **Step 6: Run it and see it fail**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-input.test.ts`
Expected: FAIL, because `../custom/MessagingBots/messaging-bot-input` cannot be resolved.

- [ ] **Step 7: Write the input checks**

Create `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-input.ts`:
```ts
import { UUIDsEqual } from '@memberjunction/global';
import {
    FindBotForAgent,
    FindMainBot,
    IsGuid,
    IsValidBotTenant,
    TEAMS_APP_SCOPES,
    TEAMS_APP_TEXT_LIMITS,
    TEAMS_COLOR_ICON_SIZE,
    type MessagingBotAppSettings,
    type MessagingBotFieldError,
    type MessagingBotPlatform,
    type MessagingBotRow,
} from './messaging-bot-rules';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** End of the PNG width and height fields: 8-byte signature, 8-byte IHDR chunk header, 8 bytes of size. */
const PNG_SIZE_END = 24;

/** Values of a bot save, as `MessagingBots.Save` and the Explorer dialog have them. */
export interface MessagingBotInputToCheck {
    /** Empty for a new bot. */
    BotID?: string | null;
    /** Empty for the main bot. */
    AgentID?: string | null;
    Name: string;
    AppID: string;
    /** Empty on an update keeps the stored tenant. */
    TenantID?: string | null;
    /** Empty on an update keeps the stored secret. */
    ClientSecret?: string | null;
    AppSettings?: MessagingBotAppSettings | null;
}

/** What the checks compare the input with. */
export interface MessagingBotCheckContext {
    /** All bots of every platform. */
    Bots: readonly MessagingBotRow[];
    Platform: MessagingBotPlatform;
    /** Why the agent cannot be published (not found, not active, not directly runnable), or null. */
    AgentProblem: string | null;
}

/** The width and height in a PNG header, or null when the bytes are not a PNG. */
export function ReadPngImageSize(bytes: Uint8Array): { Width: number; Height: number } | null {
    if (bytes.length < PNG_SIZE_END || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) {
        return null;
    }
    if (String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR') {
        return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { Width: view.getUint32(16), Height: view.getUint32(20) };
}

/** Decodes base64 text, or returns null when it is not base64. */
export function Base64ToBytes(base64: string): Uint8Array | null {
    try {
        return Uint8Array.from(atob(base64.trim()), (char) => char.charCodeAt(0));
    } catch {
        return null;
    }
}

/**
 * Checks the values of a bot save. Returns one error for each field that is wrong; an empty list
 * means the values can be saved. Field names of `AppSettings` fields start with `AppSettings.`.
 */
export function CheckMessagingBotInput(input: MessagingBotInputToCheck, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    const existing = input.BotID ? context.Bots.find((bot) => UUIDsEqual(bot.ID, input.BotID)) : undefined;
    return [
        ...checkName(input),
        ...checkAppID(input, context),
        ...checkLogin(input, !existing),
        ...checkAgent(input, existing, context),
        ...checkAppSettings(input.AppSettings ?? null),
    ];
}

function checkName(input: MessagingBotInputToCheck): MessagingBotFieldError[] {
    return input.Name.trim() ? [] : [{ Field: 'Name', Message: 'Enter a name.' }];
}

function checkAppID(input: MessagingBotInputToCheck, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    if (!IsGuid(input.AppID)) {
        return [{ Field: 'AppID', Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' }];
    }
    const usedBy = context.Bots.find(
        (bot) => bot.Platform === context.Platform && UUIDsEqual(bot.AppID, input.AppID.trim()) && !(input.BotID && UUIDsEqual(bot.ID, input.BotID)),
    );
    return usedBy ? [{ Field: 'AppID', Message: 'Another bot uses this App ID.' }] : [];
}

function checkLogin(input: MessagingBotInputToCheck, isNew: boolean): MessagingBotFieldError[] {
    const errors: MessagingBotFieldError[] = [];
    const tenant = input.TenantID?.trim() ?? '';
    if ((isNew || tenant) && !IsValidBotTenant(tenant)) {
        errors.push({ Field: 'TenantID', Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant bot.' });
    }
    if (isNew && !input.ClientSecret) {
        errors.push({ Field: 'ClientSecret', Message: 'Enter the client secret.' });
    }
    return errors;
}

function checkAgent(input: MessagingBotInputToCheck, existing: MessagingBotRow | undefined, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    if (existing) {
        const sameAgent = existing.AgentID && input.AgentID ? UUIDsEqual(existing.AgentID, input.AgentID) : !existing.AgentID && !input.AgentID;
        return sameAgent ? [] : [{ Field: 'AgentID', Message: 'A bot cannot change its agent. Delete it and add a new bot.' }];
    }
    if (!input.AgentID) {
        return FindMainBot(context.Bots, context.Platform) ? [{ Field: 'AgentID', Message: 'A main bot already exists.' }] : [];
    }
    if (context.AgentProblem) {
        return [{ Field: 'AgentID', Message: context.AgentProblem }];
    }
    return FindBotForAgent(context.Bots, input.AgentID, context.Platform) ? [{ Field: 'AgentID', Message: 'This agent already has a bot.' }] : [];
}

function checkAppSettings(settings: MessagingBotAppSettings | null): MessagingBotFieldError[] {
    if (!settings) {
        return [];
    }
    const errors: MessagingBotFieldError[] = [];
    const texts: Array<[keyof typeof TEAMS_APP_TEXT_LIMITS & keyof MessagingBotAppSettings, string | null | undefined]> = [
        ['ShortName', settings.ShortName],
        ['FullName', settings.FullName],
        ['ShortDescription', settings.ShortDescription],
        ['FullDescription', settings.FullDescription],
    ];
    for (const [field, value] of texts) {
        if (value && value.length > TEAMS_APP_TEXT_LIMITS[field]) {
            errors.push({ Field: `AppSettings.${field}`, Message: `At most ${TEAMS_APP_TEXT_LIMITS[field]} characters.` });
        }
    }
    if (settings.Scopes && (settings.Scopes.length === 0 || settings.Scopes.some((scope) => !TEAMS_APP_SCOPES.includes(scope)))) {
        errors.push({ Field: 'AppSettings.Scopes', Message: 'Select at least one place where people can use the app.' });
    }
    if (settings.ColorIconPngBase64 && !isColorIcon(settings.ColorIconPngBase64)) {
        errors.push({ Field: 'AppSettings.ColorIconPngBase64', Message: `The color icon must be a ${TEAMS_COLOR_ICON_SIZE}×${TEAMS_COLOR_ICON_SIZE} PNG.` });
    }
    return errors;
}

function isColorIcon(base64: string): boolean {
    const bytes = Base64ToBytes(base64);
    const size = bytes ? ReadPngImageSize(bytes) : null;
    return size?.Width === TEAMS_COLOR_ICON_SIZE && size.Height === TEAMS_COLOR_ICON_SIZE;
}
```

- [ ] **Step 8: Run it and see it pass**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-input.test.ts`
Expected: PASS.

- [ ] **Step 9: Write the entity subclass**

`MessagingBotFieldProblems` (already tested) holds the logic. The subclass only adds its result to `Validate()`, so it gets no test of its own.

Create `packages/MJCoreEntities/src/custom/MessagingBots/MJMessagingBotEntityExtended.ts`:
```ts
import { BaseEntity, ValidationErrorInfo, ValidationErrorType, type ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJMessagingBotEntity } from '../../generated/entity_subclasses';
import { MessagingBotFieldProblems } from './messaging-bot-rules';

/**
 * `MJ: Messaging Bots` with format checks of `AppID` and `Path`. Runs on both tiers, so saves from
 * the generic entity form are checked too.
 */
@RegisterClass(BaseEntity, 'MJ: Messaging Bots')
export class MJMessagingBotEntityExtended extends MJMessagingBotEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const problem of MessagingBotFieldProblems({ AppID: this.AppID, Path: this.Path })) {
            result.Errors.push(new ValidationErrorInfo(problem.Field, problem.Message, null, ValidationErrorType.Failure));
        }
        result.Success = result.Errors.every((error) => error.Type !== ValidationErrorType.Failure);
        return result;
    }
}
```

Add these lines to `packages/MJCoreEntities/src/index.ts`, next to the other `./custom/...` exports:
```ts
export * from './custom/MessagingBots/messaging-bot-rules';
export * from './custom/MessagingBots/messaging-bot-input';
export * from './custom/MessagingBots/MJMessagingBotEntityExtended';
```

- [ ] **Step 10: Build, run all core-entities tests, regenerate the manifests**

```bash
cd packages/MJCoreEntities && pnpm run build; echo "EXIT=$?"; pnpm test 2>&1 | tail -5; cd ../..
pnpm run mj:manifest:ng-bootstrap
git status --short packages/ServerBootstrap packages/Angular/Bootstrap
```
Expected: `EXIT=0` and all tests pass. If the root script list has a server manifest script, run it too (`grep -n "mj:manifest" package.json`). The manifests may now list `MJMessagingBotEntityExtended`.

- [ ] **Step 11: Commit**

```bash
git add packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-input.ts \
  packages/MJCoreEntities/src/custom/MessagingBots/MJMessagingBotEntityExtended.ts packages/MJCoreEntities/src/index.ts \
  packages/MJCoreEntities/src/__tests__/messaging-bot-rules.test.ts packages/MJCoreEntities/src/__tests__/messaging-bot-input.test.ts
git add $(git status --short | awk '{print $2}' | grep -E "generated/mj-class-registrations.ts$")
git commit -m "feat(messaging-bots): add bot rules, input checks and entity subclass

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Publisher details and MessagingBotEngine (core-entities)

**Files:**
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/teams-publisher-details.ts`
- Create: `packages/MJCoreEntities/src/engines/MessagingBotEngine.ts`
- Modify: `packages/MJCoreEntities/src/index.ts`
- Test: `packages/MJCoreEntities/src/__tests__/teams-publisher-details.test.ts`

**Interfaces:**
- Consumes: `FindMainBot`, `FindBotForAgent`, `FindBotByPath`, `MessagingBotPlatform` (Task 2); `ApplicationSettingEngine.GetSetting/SetSetting/Config`.
- Produces:
  - `TEAMS_PUBLISHER_DETAILS_SETTING = 'Teams.PublisherDetails'`.
  - `interface ITeamsPublisherDetails { PublisherName: string; WebsiteURL: string; PrivacyURL: string; TermsURL: string; DefaultTenantID?: string | null; AccentColor?: string | null }`.
  - `ParseTeamsPublisherDetails(value: string | null | undefined): ITeamsPublisherDetails | null`.
  - `MissingPublisherFields(details: Partial<ITeamsPublisherDetails> | null): Array<'PublisherName' | 'WebsiteURL' | 'PrivacyURL' | 'TermsURL'>`.
  - `MessagingBotEngine.Instance` with:
    - `Config(forceRefresh?, contextUser?, provider?)`;
    - `Bots: MJMessagingBotEntityExtended[]` and `Bots$: Observable<MJMessagingBotEntityExtended[]>`;
    - `MainBot(platform)`, `BotForAgent(agentID, platform)` and `BotByPath(platform, path)`;
    - `TeamsPublisherDetails: ITeamsPublisherDetails | null`;
    - `SaveTeamsPublisherDetails(details, contextUser?): Promise<boolean>`.

- [ ] **Step 1: Write the failing test**

Create `packages/MJCoreEntities/src/__tests__/teams-publisher-details.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { MissingPublisherFields, ParseTeamsPublisherDetails } from '../custom/MessagingBots/teams-publisher-details';

const FULL = { PublisherName: 'Example Org', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms' };

describe('ParseTeamsPublisherDetails', () => {
    it('reads the JSON setting', () => {
        expect(ParseTeamsPublisherDetails(JSON.stringify({ ...FULL, DefaultTenantID: null }))).toEqual({ ...FULL, DefaultTenantID: null });
    });
    it('returns null for no value, bad JSON or a non-object', () => {
        expect(ParseTeamsPublisherDetails(undefined)).toBeNull();
        expect(ParseTeamsPublisherDetails('{oops')).toBeNull();
        expect(ParseTeamsPublisherDetails('[1,2]')).toBeNull();
    });
});

describe('MissingPublisherFields', () => {
    it('names the empty required fields', () => {
        expect(MissingPublisherFields(null)).toEqual(['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL']);
        expect(MissingPublisherFields({ ...FULL, TermsURL: '  ' })).toEqual(['TermsURL']);
        expect(MissingPublisherFields(FULL)).toEqual([]);
    });
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/teams-publisher-details.test.ts`
Expected: FAIL, because the module cannot be resolved.

- [ ] **Step 3: Write the publisher details module**

Create `packages/MJCoreEntities/src/custom/MessagingBots/teams-publisher-details.ts`:
```ts
/** Name of the global Application Setting that holds the Teams publisher details. */
export const TEAMS_PUBLISHER_DETAILS_SETTING = 'Teams.PublisherDetails';

/** Publisher details that every Teams app package of this MJ instance uses. */
export interface ITeamsPublisherDetails {
    /** Organization that publishes the apps, at most 32 characters. */
    PublisherName: string;
    WebsiteURL: string;
    PrivacyURL: string;
    TermsURL: string;
    /** Tenant ID that the publish dialog fills in for a new bot. */
    DefaultTenantID?: string | null;
    /** Icon background color, `#RRGGBB`. */
    AccentColor?: string | null;
}

/** The publisher fields that a Teams app package needs. */
export type RequiredPublisherField = 'PublisherName' | 'WebsiteURL' | 'PrivacyURL' | 'TermsURL';

const REQUIRED_PUBLISHER_FIELDS: readonly RequiredPublisherField[] = ['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL'];

/** Reads the setting value. Returns null when it is empty, not JSON or not an object. */
export function ParseTeamsPublisherDetails(value: string | null | undefined): ITeamsPublisherDetails | null {
    if (!value) {
        return null;
    }
    try {
        const parsed: object | null = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ITeamsPublisherDetails) : null;
    } catch {
        return null;
    }
}

/** The required publisher fields that are empty. */
export function MissingPublisherFields(details: Partial<ITeamsPublisherDetails> | null): RequiredPublisherField[] {
    return REQUIRED_PUBLISHER_FIELDS.filter((field) => !details?.[field]?.trim());
}
```

- [ ] **Step 4: Run it and see it pass**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/teams-publisher-details.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the engine**

The engine only delegates to the tested finders and to `ApplicationSettingEngine`, so it gets no test of its own.

Create `packages/MJCoreEntities/src/engines/MessagingBotEngine.ts`:
```ts
import { BaseEngine, type BaseEnginePropertyConfig, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { Observable } from 'rxjs';
import { MJMessagingBotEntityExtended } from '../custom/MessagingBots/MJMessagingBotEntityExtended';
import { FindBotByPath, FindBotForAgent, FindMainBot, MESSAGING_BOTS_ENTITY, type MessagingBotPlatform } from '../custom/MessagingBots/messaging-bot-rules';
import { ParseTeamsPublisherDetails, TEAMS_PUBLISHER_DETAILS_SETTING, type ITeamsPublisherDetails } from '../custom/MessagingBots/teams-publisher-details';
import { ApplicationSettingEngine } from './ApplicationSettingEngine';

/**
 * Caches all `MJ: Messaging Bots` rows. The config has no filter and no order, so saves and deletes
 * update the array in place, and other servers' changes arrive as remote invalidations.
 * Also reads and writes the Teams publisher details through {@link ApplicationSettingEngine}.
 */
export class MessagingBotEngine extends BaseEngine<MessagingBotEngine> {
    public static get Instance(): MessagingBotEngine {
        return super.getInstance<MessagingBotEngine>();
    }

    private _bots: MJMessagingBotEntityExtended[] = [];

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            { Type: 'entity', EntityName: MESSAGING_BOTS_ENTITY, PropertyName: '_bots', CacheLocal: true },
        ];
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    /** All bots of every platform. */
    public get Bots(): MJMessagingBotEntityExtended[] {
        return this.GetConfigData<MJMessagingBotEntityExtended>('_bots');
    }

    /** All bots; emits again after each save, delete or reload. */
    public get Bots$(): Observable<MJMessagingBotEntityExtended[]> {
        return this.ObserveProperty<MJMessagingBotEntityExtended>('_bots');
    }

    /** The platform's main bot: the bot with no agent. */
    public MainBot(platform: MessagingBotPlatform = 'Teams'): MJMessagingBotEntityExtended | undefined {
        return FindMainBot(this.Bots, platform);
    }

    /** The platform's bot for one agent. */
    public BotForAgent(agentID: string, platform: MessagingBotPlatform = 'Teams'): MJMessagingBotEntityExtended | undefined {
        return FindBotForAgent(this.Bots, agentID, platform);
    }

    /** The platform's bot with this path. */
    public BotByPath(platform: MessagingBotPlatform, path: string): MJMessagingBotEntityExtended | undefined {
        return FindBotByPath(this.Bots, platform, path);
    }

    /** The Teams publisher details, or null when they are not set. */
    public get TeamsPublisherDetails(): ITeamsPublisherDetails | null {
        return ParseTeamsPublisherDetails(ApplicationSettingEngine.Instance.GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING));
    }

    /** Saves the Teams publisher details as a global Application Setting. */
    public async SaveTeamsPublisherDetails(details: ITeamsPublisherDetails, contextUser?: UserInfo): Promise<boolean> {
        return ApplicationSettingEngine.Instance.SetSetting(TEAMS_PUBLISHER_DETAILS_SETTING, JSON.stringify(details), undefined, contextUser);
    }
}
```

Add these lines to `packages/MJCoreEntities/src/index.ts`:
```ts
export * from './custom/MessagingBots/teams-publisher-details';
export * from './engines/MessagingBotEngine';
```

- [ ] **Step 6: Build and run all core-entities tests**

Run: `cd packages/MJCoreEntities && pnpm run build; echo "EXIT=$?"; pnpm test 2>&1 | tail -5`
Expected: `EXIT=0` and all tests pass.

- [ ] **Step 7: Commit**

```bash
git add packages/MJCoreEntities/src/custom/MessagingBots/teams-publisher-details.ts packages/MJCoreEntities/src/engines/MessagingBotEngine.ts \
  packages/MJCoreEntities/src/index.ts packages/MJCoreEntities/src/__tests__/teams-publisher-details.test.ts
git commit -m "feat(messaging-bots): add MessagingBotEngine and Teams publisher details

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Save and delete a bot with its credential (core-entities)

**Files:**
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-store.ts`
- Modify: `packages/MJCoreEntities/src/index.ts`
- Test: `packages/MJCoreEntities/src/__tests__/messaging-bot-store.test.ts`

**Interfaces:**
- Consumes: `CredentialNameForBot`, `MESSAGING_BOTS_ENTITY`, `MessagingBotAppSettings`, `MessagingBotPlatform` (Task 2); `MJMessagingBotEntityExtended`; `MJCredentialEntity`; `RunInEntityTransaction` from `@memberjunction/core`.
- Produces:
  - `interface MessagingBotWrite { BotID: string | null; Platform: MessagingBotPlatform; Name: string; AgentID: string | null; Path: string | null; AppID: string; TenantID: string | null; ClientSecret: string | null; AppSettings: MessagingBotAppSettings | null; CredentialTypeID: string }`.
  - `SaveMessagingBotWithCredential(write, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJMessagingBotEntityExtended>`.
  - `DeleteMessagingBotWithCredential(botID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<void>`.
  - `class MessagingBotWriteError extends Error { readonly Field: string }`.

Behavior:
- One entity transaction holds the credential save and the bot save. A failure throws, so the transaction rolls back.
- On an update, an empty `ClientSecret` or `TenantID` keeps the stored value.
- Delete removes the bot first, then its credential.

- [ ] **Step 1: Write the failing tests**

Create `packages/MJCoreEntities/src/__tests__/messaging-bot-store.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '../generated/entity_subclasses';
import type { MJMessagingBotEntityExtended } from '../custom/MessagingBots/MJMessagingBotEntityExtended';
import { DeleteMessagingBotWithCredential, SaveMessagingBotWithCredential, type MessagingBotWrite } from '../custom/MessagingBots/messaging-bot-store';

const user = { ID: 'user-1' } as unknown as UserInfo;
const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';

interface FakeRecord {
    ID: string;
    IsSaved: boolean;
    Values?: string | null;
    CredentialID?: string;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    NewRecord: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string };
    [field: string]: unknown;
}

function fakeRecord(id: string, saveResult = true): FakeRecord {
    const record: FakeRecord = {
        ID: '',
        IsSaved: false,
        Save: vi.fn(async () => { if (saveResult) { record.ID ||= id; record.IsSaved = true; } return saveResult; }),
        Delete: vi.fn(async () => true),
        Load: vi.fn(async () => { record.ID = id; record.IsSaved = true; return true; }),
        NewRecord: vi.fn(() => true),
        LatestResult: { CompleteMessage: 'save failed' },
    };
    return record;
}

function fakeProvider(bot: FakeRecord, credential: FakeRecord) {
    const scope = { IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) };
    const provider = {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: vi.fn(async () => scope),
        GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Credentials' ? credential : bot)),
    } as unknown as IMetadataProvider;
    return { provider, scope };
}

function write(overrides: Partial<MessagingBotWrite> = {}): MessagingBotWrite {
    return {
        BotID: null, Platform: 'Teams', Name: 'Sage', AgentID: 'AAAAAAAA-0000-0000-0000-000000000001', Path: 'sage',
        AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'new-secret', AppSettings: null, CredentialTypeID: 'type-1', ...overrides,
    };
}

describe('SaveMessagingBotWithCredential', () => {
    it('rolls back and throws when the bot save fails, so no credential is left', async () => {
        const bot = fakeRecord('bot-1', false);
        const credential = fakeRecord('cred-1');
        const { provider, scope } = fakeProvider(bot, credential);

        await expect(SaveMessagingBotWithCredential(write(), provider, user)).rejects.toThrow('save failed');

        expect(credential.Save).toHaveBeenCalled();
        expect(scope.Rollback).toHaveBeenCalled();
        expect(scope.Commit).not.toHaveBeenCalled();
    });

    it('stores the tenant, App ID and secret in the credential and links the bot to it', async () => {
        const bot = fakeRecord('bot-1');
        const credential = fakeRecord('cred-1');
        const { provider, scope } = fakeProvider(bot, credential);

        await SaveMessagingBotWithCredential(write(), provider, user);

        expect(JSON.parse(String(credential.Values))).toEqual({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'new-secret' });
        expect(credential.Name).toBe('Teams bot: Sage');
        expect(bot.CredentialID).toBe('cred-1');
        expect(scope.Commit).toHaveBeenCalled();
    });

    it('keeps the stored secret and tenant when an update leaves them empty', async () => {
        const bot = fakeRecord('bot-1');
        bot.CredentialID = 'cred-1';
        const credential = fakeRecord('cred-1');
        credential.Load.mockImplementation(async () => {
            credential.ID = 'cred-1';
            credential.IsSaved = true;
            credential.Values = JSON.stringify({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'old-secret' });
            return true;
        });
        const { provider } = fakeProvider(bot, credential);

        await SaveMessagingBotWithCredential(write({ BotID: 'bot-1', ClientSecret: '', TenantID: '' }), provider, user);

        expect(JSON.parse(String(credential.Values))).toEqual({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'old-secret' });
    });

    it('throws a ClientSecret error when a new bot has no secret', async () => {
        const { provider } = fakeProvider(fakeRecord('bot-1'), fakeRecord('cred-1'));
        await expect(SaveMessagingBotWithCredential(write({ ClientSecret: '' }), provider, user)).rejects.toMatchObject({ Field: 'ClientSecret' });
    });
});

describe('DeleteMessagingBotWithCredential', () => {
    it('deletes the bot, then its credential, in one transaction', async () => {
        const order: string[] = [];
        const bot = fakeRecord('bot-1');
        bot.CredentialID = 'cred-1';
        bot.Delete.mockImplementation(async () => { order.push('bot'); return true; });
        const credential = fakeRecord('cred-1');
        credential.Delete.mockImplementation(async () => { order.push('credential'); return true; });
        const { provider, scope } = fakeProvider(bot, credential);

        await DeleteMessagingBotWithCredential('bot-1', provider, user);

        expect(order).toEqual(['bot', 'credential']);
        expect(scope.Commit).toHaveBeenCalled();
    });
});

// The fakes stand in for the entity classes.
export type { MJCredentialEntity, MJMessagingBotEntityExtended };
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-store.test.ts`
Expected: FAIL, because `../custom/MessagingBots/messaging-bot-store` cannot be resolved.

- [ ] **Step 3: Write the store**

Create `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-store.ts`:
```ts
import { RunInEntityTransaction, type BaseEntity, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '../../generated/entity_subclasses';
import type { MJMessagingBotEntityExtended } from './MJMessagingBotEntityExtended';
import { CredentialNameForBot, MESSAGING_BOTS_ENTITY, type MessagingBotAppSettings, type MessagingBotPlatform } from './messaging-bot-rules';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/** Values of one bot save. */
export interface MessagingBotWrite {
    /** Null for a new bot. */
    BotID: string | null;
    Platform: MessagingBotPlatform;
    Name: string;
    /** Null for the main bot. */
    AgentID: string | null;
    /** Null for the main bot. */
    Path: string | null;
    AppID: string;
    /** Empty on an update keeps the stored tenant. */
    TenantID: string | null;
    /** Empty on an update keeps the stored secret. */
    ClientSecret: string | null;
    AppSettings: MessagingBotAppSettings | null;
    /** ID of the `Azure Service Principal` credential type. */
    CredentialTypeID: string;
}

/** A save or delete problem that belongs to one input field. */
export class MessagingBotWriteError extends Error {
    constructor(public readonly Field: string, message: string) {
        super(message);
        this.name = 'MessagingBotWriteError';
    }
}

interface BotCredentialValues {
    tenantId: string;
    clientId: string;
    clientSecret: string;
}

/**
 * Saves a bot and its `Azure Service Principal` credential in one entity transaction, as
 * `contextUser`. A failed save throws, so neither row is kept.
 * @throws MessagingBotWriteError when the bot is not found or a required login value is empty.
 */
export async function SaveMessagingBotWithCredential(
    write: MessagingBotWrite,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<MJMessagingBotEntityExtended> {
    return RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const bot = await loadOrNewBot(write.BotID, provider, contextUser);
        const credential = await loadOrNewCredential(bot, provider, contextUser);
        credential.Values = JSON.stringify(credentialValues(write, credential));
        credential.Name = CredentialNameForBot(write.Name);
        credential.CredentialTypeID = write.CredentialTypeID;
        credential.IsActive = true;
        await saveOrThrow(credential, 'credential');
        bot.Platform = write.Platform;
        bot.Name = write.Name;
        bot.AgentID = write.AgentID;
        bot.Path = write.Path;
        bot.AppID = write.AppID;
        bot.CredentialID = credential.ID;
        bot.AppSettingsObject = write.AppSettings;
        await saveOrThrow(bot, 'bot');
        return bot;
    });
}

/**
 * Deletes a bot, then its credential, in one entity transaction, as `contextUser`.
 * @throws MessagingBotWriteError when the bot is not found.
 */
export async function DeleteMessagingBotWithCredential(botID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<void> {
    await RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const bot = await loadOrNewBot(botID, provider, contextUser);
        const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, contextUser);
        const hasCredential = await credential.Load(bot.CredentialID);
        await deleteOrThrow(bot, 'bot');
        if (hasCredential) {
            await deleteOrThrow(credential, 'credential');
        }
    });
}

async function loadOrNewBot(botID: string | null, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJMessagingBotEntityExtended> {
    const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, contextUser);
    if (!botID) {
        bot.NewRecord();
    } else if (!(await bot.Load(botID))) {
        throw new MessagingBotWriteError('BotID', 'The bot was not found.');
    }
    return bot;
}

async function loadOrNewCredential(bot: MJMessagingBotEntityExtended, provider: IMetadataProvider, contextUser: UserInfo): Promise<MJCredentialEntity> {
    const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, contextUser);
    if (!bot.IsSaved || !(await credential.Load(bot.CredentialID))) {
        credential.NewRecord();
    }
    return credential;
}

function credentialValues(write: MessagingBotWrite, credential: MJCredentialEntity): BotCredentialValues {
    const stored = storedValues(credential);
    const tenantId = write.TenantID?.trim() || stored?.tenantId;
    const clientSecret = write.ClientSecret || stored?.clientSecret;
    if (!tenantId) {
        throw new MessagingBotWriteError('TenantID', 'Enter the tenant ID.');
    }
    if (!clientSecret) {
        throw new MessagingBotWriteError('ClientSecret', 'Enter the client secret.');
    }
    return { tenantId, clientId: write.AppID.trim(), clientSecret };
}

function storedValues(credential: MJCredentialEntity): Partial<BotCredentialValues> | null {
    if (!credential.IsSaved || !credential.Values) {
        return null;
    }
    try {
        const parsed: Partial<BotCredentialValues> | null = JSON.parse(credential.Values);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

async function saveOrThrow(entity: BaseEntity, what: string): Promise<void> {
    if (!(await entity.Save())) {
        throw new Error(`Could not save the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

async function deleteOrThrow(entity: BaseEntity, what: string): Promise<void> {
    if (!(await entity.Delete())) {
        throw new Error(`Could not delete the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

function asTransactionalProvider(
    provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
    return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function'
        ? (provider as Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>)
        : undefined;
}
```
If `MJCredentialEntity` has no `IsActive` field, find the active flag in `packages/MJCoreEntities/src/generated/entities/__mj.ts` (class `MJCredentialEntity`) and use that name. If the test error text differs from `save failed`, keep the test's text and fix the code.

Add to `packages/MJCoreEntities/src/index.ts`:
```ts
export * from './custom/MessagingBots/messaging-bot-store';
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/MJCoreEntities && pnpm vitest run src/__tests__/messaging-bot-store.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Build and run all core-entities tests**

Run: `cd packages/MJCoreEntities && pnpm run build; echo "EXIT=$?"; pnpm test 2>&1 | tail -5`
Expected: `EXIT=0` and all tests pass.

- [ ] **Step 6: Commit**

```bash
git add packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-store.ts packages/MJCoreEntities/src/index.ts \
  packages/MJCoreEntities/src/__tests__/messaging-bot-store.test.ts
git commit -m "feat(messaging-bots): save and delete a bot with its credential in one transaction

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 5: `LockToDefaultAgent` (MessagingAdapters base)

**Files:**
- Modify: `packages/MessagingAdapters/src/base/types.ts` (add the setting after `DisableDelegation`, line ~165)
- Modify: `packages/MessagingAdapters/src/base/BaseMessagingAdapter.ts` (`resolveAgent`, line ~904)
- Test: `packages/MessagingAdapters/src/__tests__/BaseMessagingAdapter.test.ts`

**Interfaces:**
- Produces: `MessagingAdapterSettings.LockToDefaultAgent?: boolean`.
- Behavior when true:
  - Agent names in the message or in the thread history never select an agent.
  - A remembered thread agent (`rememberedAgentId`, set after each answer and after a handoff) answers the follow-up.
  - Otherwise the default agent answers.

- [ ] **Step 1: Let the test helper pass a remembered agent**

In `BaseMessagingAdapter.test.ts`, change `testResolveAgent` (line ~263) to:
```ts
    public async testResolveAgent(
        msg: IncomingMessage,
        threadHistory: IncomingMessage[] = [],
        user?: UserInfo,
        rememberedAgentId?: string,
    ): Promise<ResolveAgentResult> {
        return this.resolveAgent(msg, user ?? this.fallbackContextUser!, threadHistory, rememberedAgentId);
    }
```

- [ ] **Step 2: Write the failing tests**

Add this block after the `describe('resolveAgent', ...)` block. It uses the file's own `defaultSettings`, `createMessage` and `defaultTestAgents`. Build the locked adapter the same way the outer `beforeEach` builds `adapter`, so it gets the same `RunView` mocks:
```ts
describe('LockToDefaultAgent', () => {
    let locked: TestAdapter;

    beforeEach(async () => {
        locked = new TestAdapter({ ...defaultSettings, LockToDefaultAgent: true });
        await locked.Initialize();
    });

    it('does not switch agents when the message names another agent', async () => {
        const result = await locked.testResolveAgent(createMessage({ MentionedAgentNames: ['Research Bot'] }));
        expect((result.agent as Record<string, unknown>).Name).toBe('Default Agent');
        expect(result.multiAgentNote).toBeNull();
    });

    it('does not switch agents when the thread history names another agent', async () => {
        const history = [createMessage({ Text: 'Research Bot, find the numbers', MentionedAgentNames: ['Research Bot'] })];
        const result = await locked.testResolveAgent(createMessage({ MentionedAgentNames: [] }), history);
        expect((result.agent as Record<string, unknown>).Name).toBe('Default Agent');
    });

    it('sends a thread follow-up to the agent that last answered, even when the message names another agent', async () => {
        const research = defaultTestAgents.find((agent) => agent.Name === 'Research Bot');
        const result = await locked.testResolveAgent(
            createMessage({ MentionedAgentNames: ['Marketing Agent'] }),
            [],
            undefined,
            String(research?.ID),
        );
        expect((result.agent as Record<string, unknown>).Name).toBe('Research Bot');
    });
});
```
If the outer `beforeEach` gives its `RunView` results with `mockResolvedValueOnce`, the first call goes to whichever adapter calls `Initialize()` first. The outer block only builds `adapter` and does not initialize it, so `locked` gets those results. If the default agent is not `Default Agent`, read the outer `beforeEach` and use the name its first call returns.

- [ ] **Step 3: Run them and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/BaseMessagingAdapter.test.ts -t "LockToDefaultAgent"`
Expected: 3 FAIL.
- Test 1 gets `Research Bot`.
- Test 2 gets `Research Bot`.
- Test 3 gets `Marketing Agent`.
- TypeScript may also report `LockToDefaultAgent` as an unknown property.

- [ ] **Step 4: Add the setting**

In `packages/MessagingAdapters/src/base/types.ts`, after `DisableDelegation`:
```ts
    /**
     * Pins the adapter to {@link DefaultAgentName}. A message with no thread agent goes to the default
     * agent, and agent names in the message or the thread never select an agent. A thread follow-up
     * goes to the agent that last answered in the thread, so after a handoff the agent that took over
     * continues. Agent bots, which serve one agent, set it to true.
     */
    LockToDefaultAgent?: boolean;
```

- [ ] **Step 5: Use it in `resolveAgent`**

In `BaseMessagingAdapter.ts`, make `resolveAgent` check the setting first, and add `resolveLockedAgent` under `resolveUnmentionedAgent`:
```ts
    protected async resolveAgent(
        message: IncomingMessage,
        contextUser: UserInfo,
        threadHistory: IncomingMessage[] = [],
        rememberedAgentId?: string,
    ): Promise<ResolveAgentResult> {
        if (this.settings.LockToDefaultAgent) {
            return this.resolveLockedAgent(contextUser, rememberedAgentId);
        }
        const mentionedNames = message.MentionedAgentNames ?? [];
        if (mentionedNames.length === 0) {
            return this.resolveUnmentionedAgent(threadHistory, contextUser, rememberedAgentId);
        }
        return this.resolveMentionedAgent(mentionedNames, threadHistory, contextUser, rememberedAgentId);
    }

    /** The agent of a locked adapter: the thread's remembered agent, else the default agent. */
    private async resolveLockedAgent(contextUser: UserInfo, rememberedAgentId?: string): Promise<ResolveAgentResult> {
        if (rememberedAgentId) {
            const remembered = await this.resolveRememberedAgent(rememberedAgentId, contextUser);
            if (remembered.agent) {
                return { agent: remembered.agent, multiAgentNote: null };
            }
            if (remembered.refusalMessage) {
                return { agent: null, multiAgentNote: null, refusalMessage: remembered.refusalMessage };
            }
        }
        return this.authorizeDefaultAgent(contextUser, null);
    }
```
Keep the existing parameter names and the JSDoc of `resolveAgent`. Only add the first `if`.

- [ ] **Step 6: Run the package tests**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/BaseMessagingAdapter.test.ts`
Expected: PASS, including the 3 new tests.

- [ ] **Step 7: Commit**

```bash
git add packages/MessagingAdapters/src/base/types.ts packages/MessagingAdapters/src/base/BaseMessagingAdapter.ts packages/MessagingAdapters/src/__tests__/BaseMessagingAdapter.test.ts
git commit -m "feat(messaging-adapters): add LockToDefaultAgent setting

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Bot login and per-bot adapter settings

**Files:**
- Create: `packages/MessagingAdapters/src/teams/teams-bot-settings.ts`
- Test: `packages/MessagingAdapters/src/__tests__/teams-bot-settings.test.ts`

**Interfaces:**
- Consumes: `MULTI_TENANT_BOT_TENANT`, `MJMessagingBotEntity` (core-entities); `MessagingAdapterSettings` (Task 5).
- Produces:
  - `interface BotLogin { AppID: string; Secret: string; TenantID: string }`, where `TenantID` is a GUID or `botframework.com`.
  - `interface BotAuthConfig { MicrosoftAppId: string; MicrosoftAppPassword: string; MicrosoftAppType: 'SingleTenant' | 'MultiTenant'; MicrosoftAppTenantId: string }`.
  - `type TeamsBotRecord = Pick<MJMessagingBotEntity, 'ID' | 'Name' | 'AgentID' | 'AppID' | 'CredentialID' | 'Path' | 'Status'>`.
  - `interface EnvBotValues { MICROSOFT_APP_ID?; MICROSOFT_APP_PASSWORD?; MICROSOFT_APP_TENANT_ID?; MICROSOFT_APP_TYPE? }` (all `string | undefined`).
  - `ReadBotLogin(appID: string, values: Record<string, string>): BotLogin`.
  - `ToBotAuthConfig(login: BotLogin): BotAuthConfig`.
  - `ReadEnvBotLogin(settings: MessagingAdapterSettings, env: EnvBotValues): BotLogin | null`.
  - `BuildBotAdapterSettings(base: MessagingAdapterSettings, bot: TeamsBotRecord | null, agentName: string | null, login: BotLogin): MessagingAdapterSettings`, where `bot` is null for the main bot made from the env values.

- [ ] **Step 1: Write the failing tests**

Create `packages/MessagingAdapters/src/__tests__/teams-bot-settings.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import type { MessagingAdapterSettings } from '../base/types.js';
import { BuildBotAdapterSettings, ReadBotLogin, ReadEnvBotLogin, ToBotAuthConfig, type TeamsBotRecord } from '../teams/teams-bot-settings.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

const base: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage Main',
    ContextUserEmail: 'bot@company.com',
    BotToken: '',
    AllowedAgentIDs: [AGENT_ID],
    DisableDelegation: true,
    JobAlertChannelID: '19:alerts@thread.tacv2',
    MicrosoftAppId: 'env-app-id',
    MicrosoftAppPassword: 'env-secret',
};

function bot(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: 'B1', Name: 'Sage', AgentID: AGENT_ID, AppID: APP_ID, CredentialID: 'C1', Path: 'sage', Status: 'Active', ...overrides };
}

describe('ReadBotLogin', () => {
    it('reads the login from Azure Service Principal values', () => {
        expect(ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: APP_ID.toLowerCase(), clientSecret: 's' })).toEqual({ AppID: APP_ID, Secret: 's', TenantID: TENANT_ID });
    });
    it('refuses a clientId that is not the bot AppID', () => {
        expect(() => ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: TENANT_ID, clientSecret: 's' })).toThrow(/clientId/);
    });
    it('refuses missing values without naming the secret value', () => {
        expect(() => ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: APP_ID })).toThrow(/clientSecret/);
    });
});

describe('ToBotAuthConfig', () => {
    it('logs in a botframework.com bot as multi-tenant with no tenant', () => {
        expect(ToBotAuthConfig({ AppID: APP_ID, Secret: 's', TenantID: 'botframework.com' })).toEqual({
            MicrosoftAppId: APP_ID, MicrosoftAppPassword: 's', MicrosoftAppType: 'MultiTenant', MicrosoftAppTenantId: '',
        });
    });
    it('logs in a tenant bot as single-tenant', () => {
        expect(ToBotAuthConfig({ AppID: APP_ID, Secret: 's', TenantID: TENANT_ID }).MicrosoftAppType).toBe('SingleTenant');
    });
});

describe('ReadEnvBotLogin', () => {
    it('uses the settings first, then the environment', () => {
        const login = ReadEnvBotLogin({ ...base, MicrosoftAppTenantId: TENANT_ID }, { MICROSOFT_APP_ID: 'other', MICROSOFT_APP_PASSWORD: 'other' });
        expect(login).toEqual({ AppID: 'env-app-id', Secret: 'env-secret', TenantID: TENANT_ID });
        const fromEnv = ReadEnvBotLogin({ ...base, MicrosoftAppId: undefined, MicrosoftAppPassword: undefined }, {
            MICROSOFT_APP_ID: APP_ID, MICROSOFT_APP_PASSWORD: 'e', MICROSOFT_APP_TENANT_ID: TENANT_ID,
        });
        expect(fromEnv).toEqual({ AppID: APP_ID, Secret: 'e', TenantID: TENANT_ID });
    });
    it('uses botframework.com when the app type is MultiTenant or no tenant is set', () => {
        expect(ReadEnvBotLogin(base, {})?.TenantID).toBe('botframework.com');
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppTenantId: TENANT_ID, MicrosoftAppType: 'MultiTenant' }, {})?.TenantID).toBe('botframework.com');
    });
    it('returns null without an app ID or a secret', () => {
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppId: undefined }, {})).toBeNull();
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppPassword: undefined }, {})).toBeNull();
    });
});

describe('BuildBotAdapterSettings', () => {
    const login = { AppID: APP_ID, Secret: 's', TenantID: TENANT_ID };

    it('gives the main bot the extension settings with its own app ID and tenant, and no secret', () => {
        const settings = BuildBotAdapterSettings(base, bot({ AgentID: null, Path: null }), null, login);
        expect(settings.DefaultAgentName).toBe('Sage Main');
        expect(settings.AllowedAgentIDs).toEqual([AGENT_ID]);
        expect(settings.JobAlertChannelID).toBe('19:alerts@thread.tacv2');
        expect(settings.MicrosoftAppId).toBe(APP_ID);
        expect(settings.MicrosoftAppTenantId).toBe(TENANT_ID);
        expect(settings.MicrosoftAppPassword).toBeUndefined();
        expect(settings.LockToDefaultAgent).toBeUndefined();
    });
    it('locks an agent bot to its agent, with no allow-list and with delegation on', () => {
        const settings = BuildBotAdapterSettings(base, bot(), 'Sage', { ...login, TenantID: 'botframework.com' });
        expect(settings.DefaultAgentName).toBe('Sage');
        expect(settings.LockToDefaultAgent).toBe(true);
        expect(settings.AllowedAgentIDs).toBeUndefined();
        expect(settings.DisableDelegation).toBe(false);
        expect(settings.JobAlertChannelID).toBeUndefined();
        expect(settings.MicrosoftAppTenantId).toBe('');
        expect(settings.MicrosoftAppPassword).toBeUndefined();
    });
    it('refuses an agent bot whose agent was not found', () => {
        expect(() => BuildBotAdapterSettings(base, bot(), null, login)).toThrow(/agent/i);
    });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/teams-bot-settings.test.ts`
Expected: FAIL, because `../teams/teams-bot-settings.js` cannot be resolved.

- [ ] **Step 3: Write the module**

Create `packages/MessagingAdapters/src/teams/teams-bot-settings.ts`:
```ts
/**
 * @module @memberjunction/messaging-adapters
 * @description Bot logins and the adapter settings of each Teams bot.
 */

import { MULTI_TENANT_BOT_TENANT, type MJMessagingBotEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MessagingAdapterSettings } from '../base/types.js';

/** The login of one Azure Bot. `TenantID` is a tenant GUID or `botframework.com` for a multi-tenant bot. */
export interface BotLogin {
    AppID: string;
    Secret: string;
    TenantID: string;
}

/** Settings for `ConfigurationBotFrameworkAuthentication`. */
export interface BotAuthConfig {
    MicrosoftAppId: string;
    MicrosoftAppPassword: string;
    MicrosoftAppType: 'SingleTenant' | 'MultiTenant';
    MicrosoftAppTenantId: string;
}

/** The bot record fields that the Teams runtime uses. */
export type TeamsBotRecord = Pick<MJMessagingBotEntity, 'ID' | 'Name' | 'AgentID' | 'AppID' | 'CredentialID' | 'Path' | 'Status'>;

/** Environment variables that can hold the main bot's login. */
export interface EnvBotValues {
    MICROSOFT_APP_ID?: string;
    MICROSOFT_APP_PASSWORD?: string;
    MICROSOFT_APP_TENANT_ID?: string;
    MICROSOFT_APP_TYPE?: string;
}

/**
 * Reads a bot login from `Azure Service Principal` credential values.
 * @throws Error when a value is missing or `clientId` is not the bot's `AppID`. The message never holds a value.
 */
export function ReadBotLogin(appID: string, values: Record<string, string>): BotLogin {
    const missing = (['tenantId', 'clientId', 'clientSecret'] as const).filter((key) => !values[key]?.trim());
    if (missing.length > 0) {
        throw new Error(`The credential has no ${missing.join(', ')}`);
    }
    if (!UUIDsEqual(values.clientId.trim(), appID.trim())) {
        throw new Error(`The credential clientId is not the bot AppID ${appID}`);
    }
    return { AppID: appID.trim(), Secret: values.clientSecret, TenantID: values.tenantId.trim() };
}

/** The Bot Framework login settings of a bot. A `botframework.com` bot logs in as multi-tenant with no tenant. */
export function ToBotAuthConfig(login: BotLogin): BotAuthConfig {
    const multiTenant = login.TenantID.toLowerCase() === MULTI_TENANT_BOT_TENANT;
    return {
        MicrosoftAppId: login.AppID,
        MicrosoftAppPassword: login.Secret,
        MicrosoftAppType: multiTenant ? 'MultiTenant' : 'SingleTenant',
        MicrosoftAppTenantId: multiTenant ? '' : login.TenantID,
    };
}

/**
 * The main bot login from the extension settings, else from the environment. Null when there is
 * no app ID or no secret. A multi-tenant app type, or no tenant, gives `botframework.com`.
 */
export function ReadEnvBotLogin(settings: MessagingAdapterSettings, env: EnvBotValues): BotLogin | null {
    const appID = (settings.MicrosoftAppId ?? env.MICROSOFT_APP_ID ?? '').trim();
    const secret = settings.MicrosoftAppPassword ?? env.MICROSOFT_APP_PASSWORD ?? '';
    if (!appID || !secret) {
        return null;
    }
    const tenant = (settings.MicrosoftAppTenantId ?? env.MICROSOFT_APP_TENANT_ID ?? '').trim();
    const appType = settings.MicrosoftAppType ?? env.MICROSOFT_APP_TYPE ?? (tenant ? 'SingleTenant' : 'MultiTenant');
    const multiTenant = appType === 'MultiTenant' || !tenant;
    return { AppID: appID, Secret: secret, TenantID: multiTenant ? MULTI_TENANT_BOT_TENANT : tenant };
}

/**
 * The `TeamsAdapter` settings of one bot. They never hold the secret.
 * - Main bot (no agent): the extension settings with the bot's app ID and tenant.
 * - Agent bot: also pinned to its agent (`LockToDefaultAgent`), with no `AllowedAgentIDs`, with
 *   delegation on, and with no job alert channel.
 * @throws Error when the agent of an agent bot was not found.
 */
export function BuildBotAdapterSettings(
    base: MessagingAdapterSettings,
    bot: TeamsBotRecord | null,
    agentName: string | null,
    login: BotLogin,
): MessagingAdapterSettings {
    const auth = ToBotAuthConfig(login);
    const common: MessagingAdapterSettings = {
        ...base,
        MicrosoftAppId: auth.MicrosoftAppId,
        MicrosoftAppTenantId: auth.MicrosoftAppTenantId,
        MicrosoftAppType: auth.MicrosoftAppType,
        MicrosoftAppPassword: undefined,
    };
    if (!bot?.AgentID) {
        return common;
    }
    if (!agentName) {
        throw new Error(`The agent ${bot.AgentID} of bot "${bot.Name}" was not found`);
    }
    return {
        ...common,
        DefaultAgentName: agentName,
        LockToDefaultAgent: true,
        AllowedAgentIDs: undefined,
        DisableDelegation: false,
        JobAlertChannelID: undefined,
    };
}
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/teams-bot-settings.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/MessagingAdapters/src/teams/teams-bot-settings.ts packages/MessagingAdapters/src/__tests__/teams-bot-settings.test.ts
git commit -m "feat(messaging-adapters): add Teams bot login and per-bot adapter settings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: `TeamsBotHost`, the bot map

**Files:**
- Create: `packages/MessagingAdapters/src/teams/TeamsBotHost.ts`
- Create: `packages/MessagingAdapters/src/__tests__/fakes/teams-bot-fakes.ts`
- Modify: `packages/MessagingAdapters/package.json` (add `"rxjs"` with the same range as `packages/MJCore/package.json`, `^7.8.2`; then run `pnpm install` at the repo root)
- Test: `packages/MessagingAdapters/src/__tests__/TeamsBotHost.test.ts`

**Interfaces:**
- Consumes: `BotLogin`, `TeamsBotRecord`, `BuildBotAdapterSettings`, `ToBotAuthConfig` (Task 6); `TeamsAdapter`.
- Produces:
  - `ENV_MAIN_BOT_ID = 'env-main-bot'`.
  - `interface TeamsBotEntry { BotID: string; Name: string; Path: string | null; CloudAdapter: CloudAdapter; Adapter: TeamsAdapter; Snapshot: string }`.
  - `type TeamsBotState = 'Running' | 'Disabled' | 'Failed'` and `interface TeamsBotStatus { Name: string; Path: string | null; State: TeamsBotState; Reason?: string }`.
  - `type TeamsBotChange = { Kind: 'bots' } | { Kind: 'credential'; CredentialID: string } | { Kind: 'credentials' }`.
  - `interface TeamsBotSources`:
    - `LoadBots(): TeamsBotRecord[]`;
    - `ReadLogin(bot): Promise<BotLogin>`;
    - `AgentName(agentID): string | null`;
    - `readonly Changes$: Observable<TeamsBotChange>`;
    - `SaveImportedMainBot(login: BotLogin): Promise<void>`.
  - `interface TeamsBotHostOptions { BaseSettings; Sources; FallbackMainLogin?: BotLogin | null; OnMainBotChanged(entry: TeamsBotEntry | null): void }`.
  - `class TeamsBotHost`:
    - `Start(): Promise<void>` and `Stop(): void`;
    - `WhenIdle(): Promise<void>`;
    - `Find(path: string | null): TeamsBotEntry | undefined`;
    - `MainBot: TeamsBotEntry | null`, `Bots: TeamsBotEntry[]` and `Status: TeamsBotStatus[]`.
  - `CreateTeamsBotEntry(botID, name, path, settings, login, snapshot): Promise<TeamsBotEntry>`.
  - `BotSnapshot(record: TeamsBotRecord): string`.

- [ ] **Step 1: Write the shared test fakes**

Create `packages/MessagingAdapters/src/__tests__/fakes/teams-bot-fakes.ts`:
```ts
import { vi } from 'vitest';
import { Subject, type Observable } from 'rxjs';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { TeamsBotChange, TeamsBotSources } from '../../teams/TeamsBotHost.js';
import type { BotLogin, TeamsBotRecord } from '../../teams/teams-bot-settings.js';

export const MAIN_BOT_ID = 'B0000000-0000-0000-0000-000000000001';
export const SAGE_BOT_ID = 'B0000000-0000-0000-0000-000000000002';
export const SAGE_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
export const MAIN_APP_ID = '11111111-0000-0000-0000-000000000001';
export const SAGE_APP_ID = '11111111-0000-0000-0000-000000000002';
export const TENANT_ID = '22222222-3333-4444-5555-666666666666';

export function MainBotRecord(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: MAIN_BOT_ID, Name: 'MJ Bot', AgentID: null, AppID: MAIN_APP_ID, CredentialID: 'C0000000-0000-0000-0000-000000000001', Path: null, Status: 'Active', ...overrides };
}

export function SageBotRecord(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: SAGE_BOT_ID, Name: 'Sage', AgentID: SAGE_AGENT_ID, AppID: SAGE_APP_ID, CredentialID: 'C0000000-0000-0000-0000-000000000002', Path: 'sage', Status: 'Active', ...overrides };
}

/** In-memory bot records and logins for the Teams runtime tests. */
export class FakeTeamsBotSources implements TeamsBotSources {
    public Records: TeamsBotRecord[] = [];
    public readonly Logins = new UUIDMap<BotLogin | Error>();
    public readonly Changes = new Subject<TeamsBotChange>();
    public readonly SaveImportedMainBot = vi.fn(async (login: BotLogin): Promise<void> => {
        this.Records.push(MainBotRecord({ AppID: login.AppID }));
        this.Logins.Set(MAIN_BOT_ID, login);
    });

    public get Changes$(): Observable<TeamsBotChange> {
        return this.Changes.asObservable();
    }

    public LoadBots(): TeamsBotRecord[] {
        return this.Records;
    }

    public async ReadLogin(bot: TeamsBotRecord): Promise<BotLogin> {
        const login = this.Logins.Get(bot.ID);
        if (!login) {
            throw new Error('The credential was not found');
        }
        if (login instanceof Error) {
            throw login;
        }
        return login;
    }

    public AgentName(agentID: string): string | null {
        return UUIDsEqual(agentID, SAGE_AGENT_ID) ? 'Sage' : null;
    }

    /** Adds the main bot and the Sage bot with their logins. */
    public WithMainAndSage(): this {
        this.Records = [MainBotRecord(), SageBotRecord()];
        this.Logins.Set(MAIN_BOT_ID, { AppID: MAIN_APP_ID, Secret: 'main-secret', TenantID: TENANT_ID });
        this.Logins.Set(SAGE_BOT_ID, { AppID: SAGE_APP_ID, Secret: 'sage-secret', TenantID: 'botframework.com' });
        return this;
    }
}
```

- [ ] **Step 2: Write the failing tests**

Create `packages/MessagingAdapters/src/__tests__/TeamsBotHost.test.ts`:
- Copy the `vi.mock` blocks for `@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/ai-engine-base`, `@memberjunction/ai-agents`, `@slack/web-api` and `@memberjunction/notifications` from the top of `TeamsMessagingExtension.test.ts` (lines ~32-87).
- Replace its `botbuilder` mock with the one below.

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
// ...the copied vi.mock blocks go here...

const mocks = vi.hoisted(() => ({ cloudAdapterProcess: vi.fn(), authConfigs: [] as Record<string, unknown>[] }));
vi.mock('botbuilder', () => ({
    CloudAdapter: class MockCloudAdapter {
        process = mocks.cloudAdapterProcess;
        onTurnError: unknown = null;
        constructor(public readonly Auth: unknown) {}
    },
    ConfigurationBotFrameworkAuthentication: class MockAuth {
        constructor(public readonly Config: Record<string, unknown>) {
            mocks.authConfigs.push(Config);
        }
    },
    TurnContext: { getConversationReference: vi.fn().mockReturnValue({}) },
    ActivityTypes: { Typing: 'typing', Message: 'message', Invoke: 'invoke', InvokeResponse: 'invokeResponse', InstallationUpdate: 'installationUpdate' },
}));

import { TeamsAdapter } from '../teams/TeamsAdapter.js';
import { ENV_MAIN_BOT_ID, TeamsBotHost } from '../teams/TeamsBotHost.js';
import type { MessagingAdapterSettings } from '../base/types.js';
import { FakeTeamsBotSources, MAIN_APP_ID, MAIN_BOT_ID, MainBotRecord, SAGE_APP_ID, SAGE_BOT_ID, SageBotRecord, TENANT_ID } from './fakes/teams-bot-fakes.js';

const baseSettings: MessagingAdapterSettings = { DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: '' };

function newHost(sources: FakeTeamsBotSources, onMainBotChanged = vi.fn()) {
    return new TeamsBotHost({ BaseSettings: baseSettings, Sources: sources, OnMainBotChanged: onMainBotChanged });
}

describe('TeamsBotHost', () => {
    beforeEach(() => {
        mocks.authConfigs.length = 0;
        vi.spyOn(TeamsAdapter.prototype, 'Initialize').mockResolvedValue(undefined);
    });

    it('builds one adapter for each active bot, each with its own app ID and tenant', async () => {
        const host = newHost(new FakeTeamsBotSources().WithMainAndSage());
        await host.Start();

        expect(host.Find(null)?.BotID).toBe(MAIN_BOT_ID);
        expect(host.Find('sage')?.BotID).toBe(SAGE_BOT_ID);
        expect(host.Find('SAGE')?.BotID).toBe(SAGE_BOT_ID);
        expect(host.Find('nope')).toBeUndefined();
        expect(mocks.authConfigs).toEqual([
            { MicrosoftAppId: MAIN_APP_ID, MicrosoftAppPassword: 'main-secret', MicrosoftAppType: 'SingleTenant', MicrosoftAppTenantId: TENANT_ID },
            { MicrosoftAppId: SAGE_APP_ID, MicrosoftAppPassword: 'sage-secret', MicrosoftAppType: 'MultiTenant', MicrosoftAppTenantId: '' },
        ]);
    });

    it('does not run a disabled bot', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records[1] = SageBotRecord({ Status: 'Disabled' });
        const host = newHost(sources);
        await host.Start();

        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((bot) => bot.Name === 'Sage')?.State).toBe('Disabled');
    });

    it('starts the other bots when one login fails, and reports the failure', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Logins.Set(SAGE_BOT_ID, new Error('The credential clientId is not the bot AppID'));
        const host = newHost(sources);
        await host.Start();

        expect(host.Find(null)).toBeDefined();
        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((bot) => bot.Name === 'Sage')).toMatchObject({ State: 'Failed', Reason: expect.stringContaining('clientId') });
    });

    it('rebuilds only the bot whose record changed', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();
        const mainBefore = host.Find(null);
        const sageBefore = host.Find('sage');

        sources.Records[1] = SageBotRecord({ Name: 'Sage 2' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find(null)).toBe(mainBefore);
        expect(host.Find('sage')).not.toBe(sageBefore);
        expect(host.Find('sage')?.Name).toBe('Sage 2');
    });

    it('removes a bot that is disabled while running', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();

        sources.Records[1] = SageBotRecord({ Status: 'Disabled' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find('sage')).toBeUndefined();
    });

    it('rebuilds a bot when its credential changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();
        const mainBefore = host.Find(null);
        const sageBefore = host.Find('sage');

        sources.Changes.next({ Kind: 'credential', CredentialID: SageBotRecord().CredentialID });
        await host.WhenIdle();

        expect(host.Find(null)).toBe(mainBefore);
        expect(host.Find('sage')).not.toBe(sageBefore);
    });

    it('tells the extension when the main bot starts and when it changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const onMainBotChanged = vi.fn();
        const host = newHost(sources, onMainBotChanged);
        await host.Start();
        expect(onMainBotChanged).toHaveBeenCalledTimes(1);
        expect(onMainBotChanged.mock.calls[0][0]?.BotID).toBe(MAIN_BOT_ID);

        sources.Records[0] = MainBotRecord({ Name: 'MJ Bot 2' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(onMainBotChanged).toHaveBeenCalledTimes(2);
        expect(onMainBotChanged.mock.calls[1][0]?.Name).toBe('MJ Bot 2');
    });

    it('runs the main bot from the environment login until a main bot record exists', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records = [SageBotRecord()];
        const host = new TeamsBotHost({
            BaseSettings: baseSettings,
            Sources: sources,
            FallbackMainLogin: { AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID },
            OnMainBotChanged: vi.fn(),
        });
        await host.Start();
        expect(host.Find(null)?.BotID).toBe(ENV_MAIN_BOT_ID);

        sources.Records.push(MainBotRecord());
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find(null)?.BotID).toBe(MAIN_BOT_ID);
    });
});
```

- [ ] **Step 3: Run them and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/TeamsBotHost.test.ts`
Expected: FAIL, because `../teams/TeamsBotHost.js` cannot be resolved.

- [ ] **Step 4: Write `TeamsBotHost`**

Create `packages/MessagingAdapters/src/teams/TeamsBotHost.ts`:
```ts
/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Bot Framework adapter for each Teams bot record and keeps them up to date.
 */

import { CloudAdapter, ConfigurationBotFrameworkAuthentication, type TurnContext } from 'botbuilder';
import { LogError } from '@memberjunction/core';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { Observable, Subscription } from 'rxjs';
import type { MessagingAdapterSettings } from '../base/types.js';
import { TeamsAdapter } from './TeamsAdapter.js';
import { BuildBotAdapterSettings, ToBotAuthConfig, type BotLogin, type TeamsBotRecord } from './teams-bot-settings.js';

/** Map key of the main bot that runs from the environment login when no main bot record exists. */
export const ENV_MAIN_BOT_ID = 'env-main-bot';

const ENV_MAIN_BOT_NAME = 'MJ Bot (environment settings)';

/** One running bot. A changed bot gets a new entry; requests in progress keep the old one. */
export interface TeamsBotEntry {
    readonly BotID: string;
    readonly Name: string;
    /** Null for the main bot. */
    readonly Path: string | null;
    readonly CloudAdapter: CloudAdapter;
    readonly Adapter: TeamsAdapter;
    /** The record fields the entry was built from. */
    readonly Snapshot: string;
}

export type TeamsBotState = 'Running' | 'Disabled' | 'Failed';

/** State of one bot, for the extension health check. */
export interface TeamsBotStatus {
    Name: string;
    Path: string | null;
    State: TeamsBotState;
    Reason?: string;
}

/** A change that can make bots start, stop or rebuild. */
export type TeamsBotChange = { Kind: 'bots' } | { Kind: 'credential'; CredentialID: string } | { Kind: 'credentials' };

/** Where the host gets bot records, logins and agent names. */
export interface TeamsBotSources {
    /** All Teams bot records, active and disabled. */
    LoadBots(): TeamsBotRecord[];
    /** The bot's login from its credential. Throws when it is missing or does not match the bot. */
    ReadLogin(bot: TeamsBotRecord): Promise<BotLogin>;
    /** The agent's name, or null when it was not found. */
    AgentName(agentID: string): string | null;
    /** Emits after bot records or credentials change, in this server or another one. */
    readonly Changes$: Observable<TeamsBotChange>;
    /** Saves the main bot record and its credential from the environment login. */
    SaveImportedMainBot(login: BotLogin): Promise<void>;
}

export interface TeamsBotHostOptions {
    /** The Teams extension settings from mj.config.cjs. */
    BaseSettings: MessagingAdapterSettings;
    Sources: TeamsBotSources;
    /** Runs the main bot from this login while no main bot record exists. */
    FallbackMainLogin?: BotLogin | null;
    /** Called with the new main bot after it starts, changes or stops (null). */
    OnMainBotChanged(entry: TeamsBotEntry | null): void;
}

/**
 * The map of running Teams bots, keyed by bot ID and found by path. Builds every active bot at
 * start, then rebuilds a bot when its record or credential changes. Updates run one at a time.
 */
export class TeamsBotHost {
    private readonly entries = new UUIDMap<TeamsBotEntry>();
    private readonly failures = new UUIDMap<string>();
    private mainEntry: TeamsBotEntry | null = null;
    private queue: Promise<void> = Promise.resolve();
    private subscription: Subscription | null = null;

    constructor(private readonly options: TeamsBotHostOptions) {}

    /** Builds the active bots and starts to follow changes. */
    public async Start(): Promise<void> {
        await this.enqueue(null);
        this.subscription ??= this.options.Sources.Changes$.subscribe((change) => {
            void this.enqueue(this.forcedBots(change));
        });
    }

    /** Stops following changes. */
    public Stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }

    /** Resolves when all queued updates are done. */
    public WhenIdle(): Promise<void> {
        return this.queue;
    }

    /** The running bot for a path. Null finds the main bot. Case is ignored. */
    public Find(path: string | null): TeamsBotEntry | undefined {
        if (path === null) {
            return this.mainEntry ?? undefined;
        }
        const wanted = path.toLowerCase();
        return this.Bots.find((entry) => entry.Path === wanted);
    }

    /** The running main bot, or null. */
    public get MainBot(): TeamsBotEntry | null {
        return this.mainEntry;
    }

    /** All running bots. */
    public get Bots(): TeamsBotEntry[] {
        return [...this.entries.Values()];
    }

    /** The state of each bot record, and of the environment main bot when it runs. */
    public get Status(): TeamsBotStatus[] {
        const statuses = this.options.Sources.LoadBots().map((record) => this.statusOf(record));
        if (this.entries.Has(ENV_MAIN_BOT_ID)) {
            statuses.push({ Name: ENV_MAIN_BOT_NAME, Path: null, State: 'Running' });
        }
        return statuses;
    }

    private statusOf(record: TeamsBotRecord): TeamsBotStatus {
        const base = { Name: record.Name, Path: record.Path };
        if (record.Status !== 'Active') {
            return { ...base, State: 'Disabled' };
        }
        if (this.entries.Has(record.ID)) {
            return { ...base, State: 'Running' };
        }
        return { ...base, State: 'Failed', Reason: this.failures.Get(record.ID) ?? 'The bot has not started.' };
    }

    private enqueue(forced: UUIDSet | 'all' | null): Promise<void> {
        this.queue = this.queue
            .then(() => this.sync(forced))
            .catch((error: Error) => LogError(`Teams: could not update the bots: ${error.message}`));
        return this.queue;
    }

    private forcedBots(change: TeamsBotChange): UUIDSet | 'all' | null {
        if (change.Kind === 'bots') {
            return null;
        }
        if (change.Kind === 'credentials') {
            return 'all';
        }
        const bots = this.options.Sources.LoadBots().filter((bot) => UUIDsEqual(bot.CredentialID, change.CredentialID));
        return new UUIDSet(bots.map((bot) => bot.ID));
    }

    private async sync(forced: UUIDSet | 'all' | null): Promise<void> {
        const records = this.options.Sources.LoadBots();
        const active = records.filter((record) => record.Status === 'Active');
        this.removeInactive(active);
        for (const record of active) {
            const current = this.entries.Get(record.ID);
            const isForced = forced === 'all' || (forced?.Has(record.ID) ?? false);
            if (!current || current.Snapshot !== BotSnapshot(record) || isForced) {
                await this.build(record);
            }
        }
        await this.syncFallback(records);
        this.updateMainBot(active);
    }

    private removeInactive(active: TeamsBotRecord[]): void {
        const keep = new UUIDSet(active.map((record) => record.ID));
        for (const id of [...this.entries.Keys()]) {
            if (id !== ENV_MAIN_BOT_ID && !keep.Has(id)) {
                this.entries.Delete(id);
            }
        }
        for (const id of [...this.failures.Keys()]) {
            if (!keep.Has(id)) {
                this.failures.Delete(id);
            }
        }
    }

    private async build(record: TeamsBotRecord): Promise<void> {
        try {
            const login = await this.options.Sources.ReadLogin(record);
            const agentName = record.AgentID ? this.options.Sources.AgentName(record.AgentID) : null;
            const settings = BuildBotAdapterSettings(this.options.BaseSettings, record, agentName, login);
            const entry = await CreateTeamsBotEntry(record.ID, record.Name, record.Path, settings, login, BotSnapshot(record));
            this.entries.Set(record.ID, entry);
            this.failures.Delete(record.ID);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.entries.Delete(record.ID);
            this.failures.Set(record.ID, message);
            LogError(`Teams: bot "${record.Name}" did not start: ${message}`);
        }
    }

    private async syncFallback(records: TeamsBotRecord[]): Promise<void> {
        const login = this.options.FallbackMainLogin;
        if (!login || records.some((record) => !record.AgentID)) {
            this.entries.Delete(ENV_MAIN_BOT_ID);
            return;
        }
        if (this.entries.Has(ENV_MAIN_BOT_ID)) {
            return;
        }
        try {
            const settings = BuildBotAdapterSettings(this.options.BaseSettings, null, null, login);
            this.entries.Set(ENV_MAIN_BOT_ID, await CreateTeamsBotEntry(ENV_MAIN_BOT_ID, ENV_MAIN_BOT_NAME, null, settings, login, ''));
        } catch (error) {
            LogError(`Teams: the main bot from the environment settings did not start: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private updateMainBot(active: TeamsBotRecord[]): void {
        const mainRecord = active.find((record) => !record.AgentID);
        const next = (mainRecord ? this.entries.Get(mainRecord.ID) : this.entries.Get(ENV_MAIN_BOT_ID)) ?? null;
        if (next !== this.mainEntry) {
            this.mainEntry = next;
            this.options.OnMainBotChanged(next);
        }
    }
}

/** The record fields that make a bot rebuild when they change. */
export function BotSnapshot(record: TeamsBotRecord): string {
    return JSON.stringify([record.Name, record.AgentID, record.AppID, record.CredentialID, record.Path, record.Status]);
}

/** Makes and starts the Bot Framework adapter and the Teams adapter of one bot. */
export async function CreateTeamsBotEntry(
    botID: string,
    name: string,
    path: string | null,
    settings: MessagingAdapterSettings,
    login: BotLogin,
    snapshot: string,
): Promise<TeamsBotEntry> {
    const cloudAdapter = new CloudAdapter(new ConfigurationBotFrameworkAuthentication({ ...ToBotAuthConfig(login) }));
    cloudAdapter.onTurnError = async (context: TurnContext, error: Error) => {
        LogError(`Teams bot "${name}" error: ${error.message}`, undefined, error);
        await context.sendActivity('Sorry, an error occurred processing your message.');
    };
    const adapter = new TeamsAdapter(settings, { BotAdapter: cloudAdapter });
    await adapter.Initialize();
    return { BotID: botID, Name: name, Path: path, CloudAdapter: cloudAdapter, Adapter: adapter, Snapshot: snapshot };
}
```
If `UUIDMap` refuses a key that is not a UUID (`ENV_MAIN_BOT_ID`), read `UUIDInput` in `packages/MJGlobal/src`. Then keep the env entry in its own private field instead, with the same behavior.

- [ ] **Step 5: Run them and see them pass**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/TeamsBotHost.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 6: Commit**

```bash
git add packages/MessagingAdapters/src/teams/TeamsBotHost.ts packages/MessagingAdapters/src/__tests__/fakes/teams-bot-fakes.ts \
  packages/MessagingAdapters/src/__tests__/TeamsBotHost.test.ts packages/MessagingAdapters/package.json pnpm-lock.yaml
git commit -m "feat(messaging-adapters): add TeamsBotHost to run one adapter per Teams bot

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Stage `pnpm-lock.yaml` only if its diff is the `rxjs` line for MessagingAdapters. Otherwise leave it unstaged and tell the user.

---

### Task 8: Import once, and the engine sources

**Files:**
- Create: `packages/MessagingAdapters/src/teams/teams-bot-import.ts`
- Create: `packages/MessagingAdapters/src/teams/teams-bot-sources.ts`
- Modify: `packages/MessagingAdapters/package.json` (add `"@memberjunction/credentials"` with the version the other `@memberjunction/*` entries use; run `pnpm install` at the root)
- Test: `packages/MessagingAdapters/src/__tests__/teams-bot-import.test.ts`

**Interfaces:**
- Consumes:
  - `TeamsBotSources`, `TeamsBotChange` (Task 7);
  - `ReadEnvBotLogin`, `ReadBotLogin`, `EnvBotValues` (Task 6);
  - `MessagingBotEngine`, `SaveMessagingBotWithCredential`, `BOT_CREDENTIAL_TYPE`, `IMPORTED_MAIN_BOT_NAME` (Tasks 2-4);
  - `CredentialEngine`.
- Produces:
  - `ImportMainBotOnce(settings, env: EnvBotValues, sources: Pick<TeamsBotSources, 'LoadBots' | 'SaveImportedMainBot'>): Promise<BotLogin | null>`. It returns the login to use as the fallback when the save failed, else null.
  - `class EngineTeamsBotSources implements TeamsBotSources`, with `constructor(contextUser: UserInfo, provider: IMetadataProvider)` and `Load(): Promise<void>`.
  - `ToCredentialChange(event: EngineDataChangeEvent): TeamsBotChange`.

- [ ] **Step 1: Write the failing tests**

Create `packages/MessagingAdapters/src/__tests__/teams-bot-import.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@memberjunction/core', () => ({ LogStatus: vi.fn(), LogWarning: vi.fn(), LogError: vi.fn() }));

import { LogWarning } from '@memberjunction/core';
import type { MessagingAdapterSettings } from '../base/types.js';
import { ImportMainBotOnce } from '../teams/teams-bot-import.js';
import { FakeTeamsBotSources, MAIN_APP_ID, MainBotRecord, SageBotRecord, TENANT_ID } from './fakes/teams-bot-fakes.js';

const settings: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: '',
    MicrosoftAppId: MAIN_APP_ID, MicrosoftAppPassword: 'env-secret', MicrosoftAppTenantId: TENANT_ID,
};

describe('ImportMainBotOnce', () => {
    it('saves the main bot from the settings when no main bot exists', async () => {
        const sources = new FakeTeamsBotSources();
        sources.Records = [SageBotRecord()];

        const fallback = await ImportMainBotOnce(settings, {}, sources);

        expect(fallback).toBeNull();
        expect(sources.SaveImportedMainBot).toHaveBeenCalledWith({ AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID });
    });

    it('does nothing when a main bot record exists', async () => {
        const sources = new FakeTeamsBotSources();
        sources.Records = [MainBotRecord({ Status: 'Disabled' })];

        expect(await ImportMainBotOnce(settings, {}, sources)).toBeNull();
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('does nothing when no app ID and secret are set', async () => {
        const sources = new FakeTeamsBotSources();
        const empty = { ...settings, MicrosoftAppId: undefined, MicrosoftAppPassword: undefined };

        expect(await ImportMainBotOnce(empty, {}, sources)).toBeNull();
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('returns the env login for this run when the save fails, and warns without the secret', async () => {
        const sources = new FakeTeamsBotSources();
        sources.SaveImportedMainBot.mockRejectedValueOnce(new Error('No encryption key'));

        const fallback = await ImportMainBotOnce(settings, {}, sources);

        expect(fallback).toEqual({ AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID });
        const warning = String(vi.mocked(LogWarning).mock.calls[0][0]);
        expect(warning).toContain('No encryption key');
        expect(warning).not.toContain('env-secret');
    });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/teams-bot-import.test.ts`
Expected: FAIL, because `../teams/teams-bot-import.js` cannot be resolved.

- [ ] **Step 3: Write the import**

Create `packages/MessagingAdapters/src/teams/teams-bot-import.ts`:
```ts
/**
 * @module @memberjunction/messaging-adapters
 * @description Saves the main Teams bot from the environment settings once.
 */

import { LogStatus, LogWarning } from '@memberjunction/core';
import type { MessagingAdapterSettings } from '../base/types.js';
import type { TeamsBotSources } from './TeamsBotHost.js';
import { ReadEnvBotLogin, type BotLogin, type EnvBotValues } from './teams-bot-settings.js';

/**
 * Saves the main bot record and its credential from `MicrosoftAppId`/`MicrosoftAppPassword` (or
 * `MICROSOFT_APP_ID`/`MICROSOFT_APP_PASSWORD`) when no Teams main bot record exists.
 * @returns The env login when the save failed, so this run can use it directly; else null.
 */
export async function ImportMainBotOnce(
    settings: MessagingAdapterSettings,
    env: EnvBotValues,
    sources: Pick<TeamsBotSources, 'LoadBots' | 'SaveImportedMainBot'>,
): Promise<BotLogin | null> {
    if (sources.LoadBots().some((bot) => !bot.AgentID)) {
        return null;
    }
    const login = ReadEnvBotLogin(settings, env);
    if (!login) {
        return null;
    }
    try {
        await sources.SaveImportedMainBot(login);
        LogStatus('Teams: saved the main bot "MJ Bot" from the app ID and secret settings. You can now remove MicrosoftAppId, MicrosoftAppPassword and MicrosoftAppTenantId (or MICROSOFT_APP_ID, MICROSOFT_APP_PASSWORD and MICROSOFT_APP_TENANT_ID).');
        return null;
    } catch (error) {
        LogWarning(`Teams: could not save the main bot from the app ID and secret settings, so this run uses them directly: ${error instanceof Error ? error.message : String(error)}`);
        return login;
    }
}
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/teams-bot-import.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Write the engine sources**

This class connects the host to the engines. The live test and the integration bundle check it. It gets no unit test, because each method is one engine call.

Create `packages/MessagingAdapters/src/teams/teams-bot-sources.ts`:
```ts
/**
 * @module @memberjunction/messaging-adapters
 * @description Gives TeamsBotHost the bot records, logins and changes from the MJ engines.
 */

import type { EngineDataChangeEvent, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BOT_CREDENTIAL_TYPE,
    IMPORTED_MAIN_BOT_NAME,
    MJCredentialEntity,
    MessagingBotEngine,
    SaveMessagingBotWithCredential,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { filter, map, merge, type Observable } from 'rxjs';
import type { TeamsBotChange, TeamsBotSources } from './TeamsBotHost.js';
import { ReadBotLogin, type BotLogin, type TeamsBotRecord } from './teams-bot-settings.js';

/** Subsystem name in the credential access log. */
const CREDENTIAL_SUBSYSTEM = 'Teams bot';

/** Bot records from `MessagingBotEngine`, logins from `CredentialEngine`, agent names from `AIEngineBase`. */
export class EngineTeamsBotSources implements TeamsBotSources {
    constructor(private readonly contextUser: UserInfo, private readonly provider: IMetadataProvider) {}

    /** Loads the three engines. */
    public async Load(): Promise<void> {
        await MessagingBotEngine.Instance.Config(false, this.contextUser, this.provider);
        await CredentialEngine.Instance.Config(false, this.contextUser, this.provider);
        await AIEngineBase.Instance.Config(false, this.contextUser, this.provider);
    }

    public LoadBots(): TeamsBotRecord[] {
        return MessagingBotEngine.Instance.Bots.filter((bot) => bot.Platform === 'Teams');
    }

    /** Reads the login with `CredentialEngine.GetCredential`. Reloads the credentials once if the cached values cannot be read. */
    public async ReadLogin(bot: TeamsBotRecord): Promise<BotLogin> {
        try {
            return await this.readLoginFromEngine(bot);
        } catch {
            await CredentialEngine.Instance.Config(true, this.contextUser, this.provider);
            return this.readLoginFromEngine(bot);
        }
    }

    public AgentName(agentID: string): string | null {
        return AIEngineBase.Instance.Agents.find((agent) => UUIDsEqual(agent.ID, agentID))?.Name ?? null;
    }

    public get Changes$(): Observable<TeamsBotChange> {
        const bots$ = MessagingBotEngine.Instance.DataChange$.pipe(map((): TeamsBotChange => ({ Kind: 'bots' })));
        const credentials$ = CredentialEngine.Instance.DataChange$.pipe(
            filter((event) => event.config.PropertyName === '_credentials'),
            map(ToCredentialChange),
        );
        return merge(bots$, credentials$);
    }

    public async SaveImportedMainBot(login: BotLogin): Promise<void> {
        const credentialType = CredentialEngine.Instance.GetCredentialTypeByName(BOT_CREDENTIAL_TYPE);
        if (!credentialType) {
            throw new Error(`The credential type "${BOT_CREDENTIAL_TYPE}" was not found`);
        }
        await SaveMessagingBotWithCredential(
            {
                BotID: null, Platform: 'Teams', Name: IMPORTED_MAIN_BOT_NAME, AgentID: null, Path: null,
                AppID: login.AppID, TenantID: login.TenantID, ClientSecret: login.Secret, AppSettings: null,
                CredentialTypeID: credentialType.ID,
            },
            this.provider,
            this.contextUser,
        );
    }

    private async readLoginFromEngine(bot: TeamsBotRecord): Promise<BotLogin> {
        const credential = CredentialEngine.Instance.GetCredentialById(bot.CredentialID);
        if (!credential) {
            throw new Error(`The credential ${bot.CredentialID} was not found`);
        }
        const resolved = await CredentialEngine.Instance.GetCredential(credential.Name, {
            credentialId: bot.CredentialID,
            contextUser: this.contextUser,
            subsystem: CREDENTIAL_SUBSYSTEM,
        });
        return ReadBotLogin(bot.AppID, resolved.values);
    }
}

/** One credential changed, or (after a reload) all of them may have. */
export function ToCredentialChange(event: EngineDataChangeEvent): TeamsBotChange {
    const credential = event.affectedEntity;
    return event.changeType !== 'refresh' && credential instanceof MJCredentialEntity
        ? { Kind: 'credential', CredentialID: credential.ID }
        : { Kind: 'credentials' };
}
```
Check that `EngineDataChangeEvent` is exported from `@memberjunction/core`: `grep -n "EngineDataChangeEvent" packages/MJCore/src/index.ts`. If it is not, import it from the path that exports it. Check `AIEngineBase.Instance.Agents` at `packages/AI/BaseAIEngine/src/BaseAIEngine.ts:1537`.

- [ ] **Step 6: Build**

Run: `cd packages/MessagingAdapters && pnpm run build; echo "EXIT=$?"`
Expected: `EXIT=0`.

- [ ] **Step 7: Commit**

```bash
git add packages/MessagingAdapters/src/teams/teams-bot-import.ts packages/MessagingAdapters/src/teams/teams-bot-sources.ts \
  packages/MessagingAdapters/src/__tests__/teams-bot-import.test.ts packages/MessagingAdapters/package.json pnpm-lock.yaml
git commit -m "feat(messaging-adapters): import the main Teams bot once and read bots from the engines

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The Teams extension runs the bot map

**Files:**
- Modify: `packages/MessagingAdapters/src/teams/TeamsMessagingExtension.ts`
- Modify: `packages/MessagingAdapters/src/index.ts` (export the new modules next to the other `./teams/...` exports)
- Modify: `packages/MessagingAdapters/README.md` (the Teams setup and the settings table)
- Test: `packages/MessagingAdapters/src/__tests__/TeamsMessagingExtension.test.ts`

**Interfaces:**
- Consumes:
  - `TeamsBotHost`, `TeamsBotEntry`, `TeamsBotSources` (Task 7);
  - `ImportMainBotOnce` and `EngineTeamsBotSources` (Task 8);
  - `UserCache.Instance.GetSystemUser()`.
- Produces:
  - Routes `POST {RootPath}` and `POST {RootPath}/:bot`.
  - `protected CreateTeamsBotSources(contextUser: UserInfo): Promise<TeamsBotSources>`, which tests override.
  - `HealthCheck().Details.bots: TeamsBotStatus[]`.

- [ ] **Step 1: Update the test mocks**

In `TeamsMessagingExtension.test.ts`:
- Change the `botbuilder` mock so each `CloudAdapter` keeps its auth config. Use the `mocks`/`botbuilder` block from Task 7 Step 2.
- Add `GetSystemUser` to `MockUserCache`: `GetSystemUser = vi.fn(() => ({ ID: 'system-user', Email: 'system@company.com' }))`.

Then add a test subclass and use it wherever the file now does `new TeamsMessagingExtension()`:
```ts
import { FakeTeamsBotSources, MAIN_APP_ID, SAGE_APP_ID, SAGE_BOT_ID, SageBotRecord, MainBotRecord } from './fakes/teams-bot-fakes.js';
import type { TeamsBotSources } from '../teams/TeamsBotHost.js';

class TestTeamsExtension extends TeamsMessagingExtension {
    constructor(public readonly Sources: FakeTeamsBotSources) {
        super();
    }
    protected override async CreateTeamsBotSources(): Promise<TeamsBotSources> {
        return this.Sources;
    }
}
```
`createConfig()` still has `MicrosoftAppId: 'ms-app-id'` and `MicrosoftAppPassword`. With empty fake sources, the import saves a main bot from them, so the existing tests still run through a main bot. `FakeTeamsBotSources.SaveImportedMainBot` adds the record and its login.

- [ ] **Step 2: Write the failing tests**

Add a `describe('bots', ...)` block. It uses the file's `createMockApp` and `createConfig`:
```ts
describe('bots', () => {
    function handlerFor(app: Application, index: number): Function {
        const call = vi.mocked(app.post).mock.calls[index];
        return call[call.length - 1] as Function;
    }

    function response() {
        return { status: vi.fn().mockReturnThis(), send: vi.fn(), headersSent: false };
    }

    beforeEach(() => {
        vi.spyOn(TeamsAdapter.prototype, 'Initialize').mockResolvedValue(undefined);
    });

    it('registers the main bot route and the agent bot route', async () => {
        const app = createMockApp();
        await new TestTeamsExtension(new FakeTeamsBotSources().WithMainAndSage()).Initialize(app, createConfig());
        expect(app.post).toHaveBeenCalledWith('/webhook/teams', expect.any(Function), expect.any(Function));
        expect(app.post).toHaveBeenCalledWith('/webhook/teams/:bot', expect.any(Function), expect.any(Function));
    });

    it('sends an agent bot path to that bot only', async () => {
        const app = createMockApp();
        await new TestTeamsExtension(new FakeTeamsBotSources().WithMainAndSage()).Initialize(app, createConfig());
        mocks.cloudAdapterProcess.mockResolvedValueOnce(undefined);

        await handlerFor(app, 1)({ params: { bot: 'sage' }, body: {} }, response());

        const used = mocks.cloudAdapterProcess.mock.contexts[0] as { Auth: { Config: Record<string, unknown> } };
        expect(used.Auth.Config.MicrosoftAppId).toBe(SAGE_APP_ID);
    });

    it('returns 404 for an unknown path', async () => {
        const app = createMockApp();
        await new TestTeamsExtension(new FakeTeamsBotSources().WithMainAndSage()).Initialize(app, createConfig());
        const res = response();

        await handlerFor(app, 1)({ params: { bot: 'nope' }, body: {} }, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(mocks.cloudAdapterProcess).not.toHaveBeenCalled();
    });

    it('registers the notification sender and starts job alerts for the main bot only', async () => {
        const start = vi.spyOn(TeamsJobAlerts.prototype, 'Start');
        await new TestTeamsExtension(new FakeTeamsBotSources().WithMainAndSage()).Initialize(createMockApp(), createConfig());
        expect(notificationEngine.RegisterMessagingSender).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it('registers the sender again when the main bot changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const stop = vi.spyOn(TeamsJobAlerts.prototype, 'Stop');
        await new TestTeamsExtension(sources).Initialize(createMockApp(), createConfig());

        sources.Records[0] = MainBotRecord({ Name: 'MJ Bot 2' });
        sources.Changes.next({ Kind: 'bots' });

        await vi.waitFor(() => expect(notificationEngine.RegisterMessagingSender).toHaveBeenCalledTimes(2));
        expect(notificationEngine.UnregisterMessagingSender).toHaveBeenCalledWith('Teams');
        expect(stop).toHaveBeenCalled();
    });

    it('starts with no bots, answers 404 and sends nothing', async () => {
        const app = createMockApp();
        const result = await new TestTeamsExtension(new FakeTeamsBotSources()).Initialize(app, createConfig({ MicrosoftAppId: undefined, MicrosoftAppPassword: undefined }));
        const res = response();

        await handlerFor(app, 0)({ params: {}, body: {} }, res);

        expect(result.Success).toBe(true);
        expect(res.status).toHaveBeenCalledWith(404);
        expect(notificationEngine.RegisterMessagingSender).not.toHaveBeenCalled();
    });

    it('lists each bot and its state in the health check', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records.push(SageBotRecord({ ID: 'B0000000-0000-0000-0000-000000000003', Name: 'Off', Path: 'off', Status: 'Disabled' }));
        const extension = new TestTeamsExtension(sources);
        await extension.Initialize(createMockApp(), createConfig());

        const health = await extension.HealthCheck();

        expect(health.Details).toEqual({ bots: [
            { Name: 'MJ Bot', Path: null, State: 'Running' },
            { Name: 'Sage', Path: 'sage', State: 'Running' },
            { Name: 'Off', Path: 'off', State: 'Disabled' },
        ] });
    });
});
```
Clear the mocks between tests the same way the file's existing `beforeEach`/`afterEach` does (for example `vi.clearAllMocks()`), so the call counts start at 0. Also import `SAGE_BOT_ID`/`MAIN_APP_ID` only if a test uses them; remove unused imports.

- [ ] **Step 3: Run them and see them fail**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/TeamsMessagingExtension.test.ts -t "bots"`
Expected: FAIL. `CreateTeamsBotSources` does not exist yet, so the subclass has no effect, and the second route is not registered.

- [ ] **Step 4: Change the extension**

In `TeamsMessagingExtension.ts`, make these changes:
1. Keep the header JSDoc and the imports. Add these imports:
   - `Metadata`, `type UserInfo` from `@memberjunction/core`;
   - `type Request`, `type Response` from `express`;
   - `TeamsBotHost`, `type TeamsBotEntry`, `type TeamsBotSources` from `./TeamsBotHost.js`;
   - `ImportMainBotOnce` from `./teams-bot-import.js`;
   - `EngineTeamsBotSources` from `./teams-bot-sources.js`.
   Remove `CloudAdapter` and `ConfigurationBotFrameworkAuthentication` from the `botbuilder` import.
2. Replace the fields `adapter` and `cloudAdapterInstance` with:
   ```ts
   /** The running bots. */
   private host: TeamsBotHost | null = null;
   /** The extension settings from mj.config.cjs. */
   private settings: MessagingAdapterSettings | null = null;
   ```
3. Replace `Initialize` with:
   ```ts
   async Initialize(app: Application, config: ServerExtensionConfig): Promise<ExtensionInitResult> {
       try {
           const settings = config.Settings as unknown as MessagingAdapterSettings;
           if (!settings.ExplorerBaseURL && process.env.MJ_EXPLORER_BASE_URL) {
               settings.ExplorerBaseURL = process.env.MJ_EXPLORER_BASE_URL;
           }
           const skipReason = this.detectUnconfigured(settings);
           if (skipReason) {
               return { Success: false, Skipped: true, Message: skipReason };
           }
           this.settings = settings;
           const sources = await this.CreateTeamsBotSources(UserCache.Instance.GetSystemUser());
           const fallback = await ImportMainBotOnce(settings, process.env, sources);
           this.host = new TeamsBotHost({ BaseSettings: settings, Sources: sources, FallbackMainLogin: fallback, OnMainBotChanged: (entry) => this.useMainBot(entry) });
           await this.host.Start();
           if (this.host.Bots.length === 0) {
               LogStatus('Teams: no Teams bots are set up. Add one in Explorer > Communication > Chat Apps.');
           }
           const handler = (req: Request, res: Response) => this.handleRequest(req, res);
           app.post(config.RootPath, express.json(), handler);
           app.post(`${config.RootPath}/:bot`, express.json(), handler);
           return {
               Success: true,
               Message: `Teams messaging extension loaded with ${this.host.Bots.length} bot(s)`,
               RegisteredRoutes: [`POST ${config.RootPath}`, `POST ${config.RootPath}/:bot`],
               Service: this.host.MainBot?.Adapter,
           };
       } catch (error) {
           const message = error instanceof Error ? error.message : String(error);
           LogError(`Failed to initialize Teams extension: ${message}`);
           return { Success: false, Message: `Failed to initialize Teams extension: ${message}` };
       }
   }

   /** The bot records, logins and changes. Tests override it. */
   protected async CreateTeamsBotSources(contextUser: UserInfo): Promise<TeamsBotSources> {
       // global-provider-ok: server extensions start once per process, before any request provider exists
       const sources = new EngineTeamsBotSources(contextUser, Metadata.Provider);
       await sources.Load();
       return sources;
   }

   private async handleRequest(req: Request, res: Response): Promise<void> {
       const path = typeof req.params?.bot === 'string' ? req.params.bot : null;
       const entry = this.host?.Find(path);
       if (!entry) {
           res.status(404).send('Not Found');
           return;
       }
       try {
           await entry.CloudAdapter.process(req, res, (turnContext: TurnContext) => this.handleTurn(entry.Adapter, turnContext));
       } catch (error) {
           LogError('Error processing Teams webhook:', undefined, error);
           if (!res.headersSent) {
               res.status(500).send('Internal Server Error');
           }
       }
   }
   ```
   Keep the existing message type of the extension result. If `ExtensionInitResult.Service` is typed as `TeamsAdapter | undefined`, pass `this.host.MainBot?.Adapter`.
4. Move the body of the old `cloudAdapter.process` callback into `private async handleTurn(adapter: TeamsAdapter, turnContext: TurnContext): Promise<void>`, unchanged except that it uses the `adapter` parameter. This covers tenant refusal, form submit, file offer, file consent, message, install and remove.
5. Replace `detectUnconfigured(settings, appId, appPassword)` with `detectUnconfigured(settings)`. It keeps only the `ContextUserEmail` check.
6. Add:
   ```ts
   /** Moves the DM sender and the job alerts to the new main bot, or stops them when there is none. */
   private useMainBot(entry: TeamsBotEntry | null): void {
       this.stopMainBotServices();
       if (!entry || !this.settings) {
           return;
       }
       this.startJobAlerts(this.settings, entry.Adapter);
       this.registerNotificationSender(entry.Adapter);
   }

   private stopMainBotServices(): void {
       this.jobAlerts?.Stop();
       this.jobAlerts = null;
       if (this.notificationSender) {
           NotificationEngine.Instance.UnregisterMessagingSender(this.notificationSender.PlatformName);
           this.notificationSender = null;
       }
   }
   ```
7. `Shutdown()`: `this.host?.Stop(); this.stopMainBotServices(); this.host = null; this.settings = null;` and keep the log line.
8. `HealthCheck()`:
   ```ts
   const bots = this.host?.Status ?? [];
   return { Healthy: this.host !== null, Name: 'TeamsMessagingExtension', Details: { bots } };
   ```
9. Remove `startJobAlerts`'s and `registerNotificationSender`'s old call sites in `Initialize`. They now run only from `useMainBot`.

In `packages/MessagingAdapters/src/index.ts`, add:
```ts
export * from './teams/teams-bot-settings.js';
export * from './teams/TeamsBotHost.js';
export * from './teams/teams-bot-import.js';
export * from './teams/teams-bot-sources.js';
```
Use the same specifier style as the lines next to them.

- [ ] **Step 5: Fix the old tests that this change makes wrong**

Run: `cd packages/MessagingAdapters && pnpm vitest run src/__tests__/TeamsMessagingExtension.test.ts`

Tests that expected a skip when `MicrosoftAppId` or `MicrosoftAppPassword` is missing now get `Success: true` with no bots. Change them to the new behavior:
- The result is `Success: true`.
- The main route answers 404.
- No sender is registered.

Old health check tests change to read `Details.bots`. Keep every other test. Fix only the setup, and only where it built `TeamsMessagingExtension` directly. Use `new TestTeamsExtension(new FakeTeamsBotSources())`.

Expected: PASS for the whole file.

- [ ] **Step 6: Update the README**

In `packages/MessagingAdapters/README.md`, after the `### Teams (minimal config)` code block, add:
```markdown
#### Teams bots

The Teams logins live in the `MJ: Messaging Bots` table, not in `mj.config.cjs`. Each bot record has an Azure Service Principal credential.

- The main bot (no agent) answers at `RootPath` (`/webhook/teams`). It sends the DM notifications and the job alerts.
- An agent bot answers at `RootPath/<path>` (for example `/webhook/teams/sage`) and always runs its own agent.
- On the first start, when no main bot record exists, MJAPI saves one from `MicrosoftAppId`, `MicrosoftAppPassword` and `MicrosoftAppTenantId`. After that, MJAPI reads only the records. You can then remove these settings.
- MJAPI rebuilds a bot when its record or credential changes. No restart is needed.
- Add and edit bots in Explorer > Communication > Chat Apps, or with the Publish to Teams button on an AI Agent form.
```
In the `## Settings Reference` table, change the descriptions of the four Microsoft rows:
- `MicrosoftAppId`: `Azure Bot App ID. Read once, to save the main bot record on the first start (Teams only)`
- `MicrosoftAppPassword`: `Azure Bot client secret. Read once, to save the main bot record on the first start (Teams only)`
- `MicrosoftAppTenantId`: `Azure tenant ID of a single-tenant main bot. Read once, with the two settings above (Teams only)`

- `MicrosoftAppType`: `` `'SingleTenant'` or `'MultiTenant'` of the main bot. Read once, with the settings above (Teams only) ``

- [ ] **Step 7: Run the whole package and the guards**

```bash
cd packages/MessagingAdapters && pnpm run build; echo "EXIT=$?"; pnpm test 2>&1 | tail -5; cd ../..
npm run check:guards 2>&1 | tail -15
```
Expected: `EXIT=0`, all tests pass, and the guards pass. The guard needs the `// global-provider-ok:` comment line above `Metadata.Provider`.

- [ ] **Step 8: Commit**

```bash
git add packages/MessagingAdapters/src/teams/TeamsMessagingExtension.ts packages/MessagingAdapters/src/index.ts \
  packages/MessagingAdapters/src/__tests__/TeamsMessagingExtension.test.ts packages/MessagingAdapters/README.md
git commit -m "feat(messaging-adapters): run every Teams bot record on its own path

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 10: Single-agent manifests, `NextAppVersion`, and the main bot agent list (TeamsAppManifest)

**Files:**
- Modify: `packages/TeamsAppManifest/src/manifest-types.ts` (add `ForSingleAgent` to `TeamsAppManifestOptions`)
- Modify: `packages/TeamsAppManifest/src/build-manifest.ts` (`buildBot`, new `SINGLE_AGENT_COMMANDS`)
- Modify: `packages/TeamsAppManifest/src/manifest-validation.ts` (`ValidateTeamsAppManifestOptions`)
- Create: `packages/TeamsAppManifest/src/app-version.ts`
- Create: `packages/TeamsAppManifest/src/main-bot-agents.ts` (moved from `packages/MJCLI/src/lib/teams-manifest.ts`)
- Modify: `packages/TeamsAppManifest/src/index.ts`
- Modify: `packages/TeamsAppManifest/package.json` (dependencies)
- Modify: `packages/MJCLI/src/lib/teams-manifest.ts` and `packages/MJCLI/src/__tests__/teams-manifest.test.ts` (remove the moved code and its tests)
- Test: `packages/TeamsAppManifest/src/__tests__/build-manifest.test.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/app-version.test.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/main-bot-agents.test.ts`

**Interfaces:**
- Produces:
  - `TeamsAppManifestOptions.ForSingleAgent?: boolean`.
  - `SINGLE_AGENT_COMMANDS: readonly TeamsBotCommand[]`, which holds only `new`.
  - `NextAppVersion(version: string): string`.
  - `type TeamsManifestAgentRow = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'InvocationMode' | 'ParentID' | 'InstantiationMode'>`.
  - `SelectManifestAgents<T extends TeamsManifestAgentRow>(activeAgents: T[], allowedAgentIds: string[] | undefined, excludeNames: string[]): T[]`. Same behavior as in MJCLI today.

- [ ] **Step 1: Add the dependencies**

In `packages/TeamsAppManifest/package.json`, add a `dependencies` block. Use the version that the other `@memberjunction/*` packages in the repo use. Read it from `packages/MJCLI/package.json`.
```json
  "dependencies": {
    "@memberjunction/ai-engine-base": "<same version>",
    "@memberjunction/core": "<same version>",
    "@memberjunction/core-entities": "<same version>",
    "@memberjunction/global": "<same version>"
  },
```
Then run `pnpm install` at the repo root.

- [ ] **Step 2: Write the failing tests**

Add to `build-manifest.test.ts`, inside `describe('BuildTeamsAppManifest', ...)`:
```ts
    it('gives a single-agent app a menu with only new, in each list', () => {
        const manifest = BuildTeamsAppManifest(options({ ForSingleAgent: true, Agents: [] }));
        expect(manifest.bots[0].commandLists).toEqual([
            { scopes: ['personal', 'team'], triggers: ['mention'], commands: [{ title: 'new', description: 'Start a new conversation' }] },
        ]);
    });

    it('refuses agents in a single-agent app', () => {
        expect(() => BuildTeamsAppManifest(options({ ForSingleAgent: true }))).toThrow(/single-agent app has no agent commands/);
    });
```

Create `packages/TeamsAppManifest/src/__tests__/app-version.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { NextAppVersion } from '../app-version.js';

describe('NextAppVersion', () => {
    it('raises the patch number', () => {
        expect(NextAppVersion('1.0.3')).toBe('1.0.4');
        expect(NextAppVersion('2.9.9')).toBe('2.9.10');
    });
    it('starts from 1.0.0 when the version is not MAJOR.MINOR.PATCH', () => {
        expect(NextAppVersion('')).toBe('1.0.0');
        expect(NextAppVersion('1.0')).toBe('1.0.0');
        expect(NextAppVersion('1.0.0-beta')).toBe('1.0.0');
    });
});
```

Create `packages/TeamsAppManifest/src/__tests__/main-bot-agents.test.ts`. Move the `agent()` helper, the five agent rows and the four `SelectManifestAgents` tests from `packages/MJCLI/src/__tests__/teams-manifest.test.ts` (the block at lines ~11-19 and `describe('SelectManifestAgents', ...)` at line ~61). Change only the import to:
```ts
import { describe, expect, it } from 'vitest';
import { SelectManifestAgents, type TeamsManifestAgentRow } from '../main-bot-agents.js';
```
Delete the moved block and the `ResolveBotAppId` describe block from the MJCLI test file. `ResolveBotAppId` is removed in Task 12. Keep the `ReadTeamsBotSettings` tests.

- [ ] **Step 3: Run them and see them fail**

Run: `cd packages/TeamsAppManifest && pnpm vitest run`
Expected: FAIL.
- `app-version.js` and `main-bot-agents.js` cannot be resolved.
- The single-agent test gets 3 commands instead of 1.
- The refusal test does not throw.

- [ ] **Step 4: Add the option and the command list**

In `manifest-types.ts`, add to `TeamsAppManifestOptions`, after `Agents`:
```ts
    /**
     * Builds the app of one agent: the command menu has only `new`, and {@link Agents} must be empty.
     * The agent answers every message, so it needs no agent commands.
     */
    ForSingleAgent?: boolean;
```

In `build-manifest.ts`, after `RESERVED_COMMANDS`, add:
```ts
/** Bot commands of a single-agent app. */
export const SINGLE_AGENT_COMMANDS: readonly TeamsBotCommand[] = RESERVED_COMMANDS.filter((command) => command.title === 'new');
```
and change `buildBot` to:
```ts
function buildBot(options: TeamsAppManifestOptions, scopes: TeamsAppScope[]): TeamsBot {
    const commands = options.ForSingleAgent
        ? SINGLE_AGENT_COMMANDS.map((command) => ({ ...command }))
        : BuildAgentCommands(options.Agents);
    return {
        botId: options.BotAppId,
        scopes,
        supportsFiles: true,
        isNotificationOnly: false,
        commandLists: splitIntoCommandLists(commands, scopes),
    };
}
```

In `manifest-validation.ts`, add `...singleAgentProblems(options),` to the `problems` list and add:
```ts
function singleAgentProblems(options: TeamsAppManifestOptions): string[] {
    return options.ForSingleAgent && options.Agents.length > 0
        ? ['A single-agent app has no agent commands, so give no agents.']
        : [];
}
```

- [ ] **Step 5: Write `NextAppVersion`**

Create `packages/TeamsAppManifest/src/app-version.ts`:
```ts
/**
 * @module @memberjunction/teams-app-manifest
 * @description The next version of a Teams app package.
 */

const SEMVER_PARTS = /^(\d+)\.(\d+)\.(\d+)$/;

/** The first version of an app package. */
export const FIRST_APP_VERSION = '1.0.0';

/** Raises the patch number: `1.0.3` → `1.0.4`. A value that is not `MAJOR.MINOR.PATCH` gives {@link FIRST_APP_VERSION}. */
export function NextAppVersion(version: string): string {
    const parts = SEMVER_PARTS.exec(version.trim());
    if (!parts) {
        return FIRST_APP_VERSION;
    }
    return `${Number(parts[1])}.${Number(parts[2])}.${Number(parts[3]) + 1}`;
}
```

- [ ] **Step 6: Move the agent selection**

Create `packages/TeamsAppManifest/src/main-bot-agents.ts` with the code moved from `packages/MJCLI/src/lib/teams-manifest.ts`:
```ts
/**
 * @module @memberjunction/teams-app-manifest
 * @description Chooses the agents that get a command in the main bot's menu.
 */

import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

/** The agent fields that the manifest and the bot's agent rule need. */
export type TeamsManifestAgentRow = Pick<
    MJAIAgentEntity,
    'ID' | 'Name' | 'Description' | 'InvocationMode' | 'ParentID' | 'InstantiationMode'
>;

/**
 * The agents that get a command: directly discoverable agents, narrowed by `AllowedAgentIDs` when
 * set, less the excluded names (compared without case). Keeps the input order.
 * @throws Error when an excluded name matches none of these agents.
 */
export function SelectManifestAgents<T extends TeamsManifestAgentRow>(
    activeAgents: T[],
    allowedAgentIds: string[] | undefined,
    excludeNames: string[],
): T[] {
    const allowed = allowedAgentIds === undefined ? null : new UUIDSet(allowedAgentIds);
    const runnable = activeAgents.filter(
        (agent) => AIAgentPermissionHelper.IsDirectlyDiscoverable(agent) && (allowed === null || allowed.Has(agent.ID)),
    );
    const excluded = new Set(excludeNames.map(normalizeName));
    const runnableNames = new Set(runnable.map((agent) => normalizeName(agent.Name ?? '')));
    const unknown = excludeNames.filter((name) => !runnableNames.has(normalizeName(name)));
    if (unknown.length > 0) {
        throw new Error(
            `--exclude-agent names no agent that the Teams bot can run: ${unknown.map((name) => `"${name.trim()}"`).join(', ')}.`,
        );
    }
    return runnable.filter((agent) => !excluded.has(normalizeName(agent.Name ?? '')));
}

function normalizeName(name: string): string {
    return name.trim().toLowerCase();
}
```
In `packages/MJCLI/src/lib/teams-manifest.ts`, delete `TeamsManifestAgentRow`, `SelectManifestAgents` and `normalizeName`, and remove the now-unused imports `AIAgentPermissionHelper`, `MJAIAgentEntity` and `UUIDSet`. Add:
```ts
import type { TeamsManifestAgentRow } from '@memberjunction/teams-app-manifest';
```
`LoadActiveAgents` keeps its return type through this import.

In `packages/TeamsAppManifest/src/index.ts`, add:
```ts
export * from './app-version.js';
export * from './main-bot-agents.js';
```

- [ ] **Step 7: Run the tests, then build both packages**

```bash
cd packages/TeamsAppManifest && pnpm vitest run && pnpm run build; echo "EXIT=$?"; cd ../..
cd packages/MJCLI && pnpm run build; echo "EXIT=$?"; cd ../..
```
Expected:
- All TeamsAppManifest tests pass, both `EXIT=0`.
- The MJCLI build fails only where `commands/teams/manifest.ts` imports `SelectManifestAgents` from `../../lib/teams-manifest.js`. Change that import to `@memberjunction/teams-app-manifest` and build again. Task 12 replaces this file's logic.

- [ ] **Step 8: Commit**

```bash
git add packages/TeamsAppManifest/package.json packages/TeamsAppManifest/src/manifest-types.ts packages/TeamsAppManifest/src/build-manifest.ts \
  packages/TeamsAppManifest/src/manifest-validation.ts packages/TeamsAppManifest/src/app-version.ts packages/TeamsAppManifest/src/main-bot-agents.ts \
  packages/TeamsAppManifest/src/index.ts packages/TeamsAppManifest/src/__tests__/build-manifest.test.ts \
  packages/TeamsAppManifest/src/__tests__/app-version.test.ts packages/TeamsAppManifest/src/__tests__/main-bot-agents.test.ts \
  packages/MJCLI/src/lib/teams-manifest.ts packages/MJCLI/src/__tests__/teams-manifest.test.ts packages/MJCLI/src/commands/teams/manifest.ts pnpm-lock.yaml
git commit -m "feat(teams-app-manifest): add single-agent apps, NextAppVersion and the main bot agent list

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Stage `pnpm-lock.yaml` only if its diff is the new TeamsAppManifest dependencies.

---

### Task 11: The shared package step (TeamsAppManifest)

**Files:**
- Create: `packages/TeamsAppManifest/src/messaging-bot-package.ts`
- Modify: `packages/TeamsAppManifest/src/index.ts`
- Test: `packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts`

**Interfaces:**
- Consumes:
  - `NextAppVersion`, `SelectManifestAgents`, `ForSingleAgent` (Task 10);
  - `BuildTeamsAppManifest`, `BuildTeamsAppPackage`, `TeamsAppPackageFileName`, `DefaultTeamsIconPaths` and the `MAX_*_LENGTH` constants (existing);
  - `MessagingBotEngine`, `MissingPublisherFields`, `ITeamsPublisherDetails`, `MessagingBotAppSettings`, `Base64ToBytes`, `MESSAGING_BOTS_ENTITY` (Tasks 2-3);
  - `AIEngineBase`.
- Produces:
  - `MAIN_BOT_TEXTS` with `ShortName`, `FullName`, `ShortDescription` and `FullDescription`, moved from the CLI flag defaults.
  - `FitText(text: string, maxLength: number): string`.
  - `interface MessagingBotPackageOverrides`, with the optional fields `AppVersion`, `AppID`, `ShortName`, `FullName`, `ShortDescription`, `FullDescription`, `DeveloperName`, `WebsiteUrl`, `PrivacyUrl`, `TermsOfUseUrl`, `AccentColor`, `Scopes`, `RequestFileUploadPermission`, `ColorIcon` and `OutlineIcon`.
  - `interface MessagingBotPackageInput` and `interface MessagingBotPackageContent { Manifest; FileName; Zip: Buffer; ColorIcon: Uint8Array; OutlineIcon: Uint8Array }`.
  - `BuildMessagingBotPackageContent(input): MessagingBotPackageContent`. It is pure.
  - `interface MessagingBotPackageOptions { ValidDomains: string[]; AllowedAgentIDs?: string[]; ExcludeAgentNames?: string[]; Overrides?: MessagingBotPackageOverrides }`.
  - `BuildMessagingBotAppPackage(botID, contextUser, provider, options): Promise<MessagingBotPackageContent>`. It saves the new version on the bot.

- [ ] **Step 1: Write the failing tests**

Create `packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts`:
```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engines = vi.hoisted(() => ({
    publisher: null as Record<string, string> | null,
    agents: [] as Array<Record<string, string | null>>,
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: { Instance: { Config: vi.fn(async () => undefined), get Agents() { return engines.agents; } } },
    AIAgentPermissionHelper: { IsDirectlyDiscoverable: () => true },
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingBotEngine: { Instance: { Config: vi.fn(async () => undefined), get TeamsPublisherDetails() { return engines.publisher; } } },
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ReadPngSize } from '../app-package.js';
import { BuildMessagingBotAppPackage, BuildMessagingBotPackageContent, MAIN_BOT_TEXTS, type MessagingBotPackageInput } from '../messaging-bot-package.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const PUBLISHER = { PublisherName: 'Example Org', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms' };

function png(size: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, size);
    new DataView(bytes.buffer).setUint32(20, size);
    return bytes;
}

const DEFAULT_ICONS = { Color: png(192), Outline: png(32) };

function input(overrides: Partial<MessagingBotPackageInput> = {}): MessagingBotPackageInput {
    return {
        Bot: { AppID: APP_ID, AgentID: AGENT_ID, AppVersion: '1.0.3', AppSettings: null },
        Agent: { Name: 'Sage', Description: 'Answers questions about your data. It can also build queries.' },
        MainBotAgents: [],
        Publisher: PUBLISHER,
        ValidDomains: ['mj.example.org'],
        Overrides: {},
        DefaultIcons: DEFAULT_ICONS,
        ...overrides,
    };
}

describe('BuildMessagingBotPackageContent', () => {
    it('builds an agent bot app from the agent name and description, with only the new command', () => {
        const content = BuildMessagingBotPackageContent(input());
        expect(content.Manifest.name).toEqual({ short: 'Sage', full: 'Sage' });
        expect(content.Manifest.description.short).toBe('Answers questions about your data.');
        expect(content.Manifest.description.full).toBe('Answers questions about your data. It can also build queries.');
        expect(content.Manifest.bots[0].commandLists.flatMap((list) => list.commands.map((c) => c.title))).toEqual(['new']);
        expect(content.Manifest.developer.name).toBe('Example Org');
        expect(content.Manifest.validDomains).toEqual(['mj.example.org']);
        expect(content.FileName).toBe('sage-1.0.4.zip');
    });

    it('uses the AppSettings texts, scopes and uploaded color icon', () => {
        const icon = png(192);
        icon[32] = 7;
        const base64 = Buffer.from(icon).toString('base64');
        const content = BuildMessagingBotPackageContent(input({
            Bot: { AppID: APP_ID, AgentID: AGENT_ID, AppVersion: '1.0.0', AppSettings: { ShortName: 'Sage AI', ShortDescription: 'Ask Sage.', ColorIconPngBase64: base64, Scopes: ['personal'] } },
        }));
        expect(content.Manifest.name.short).toBe('Sage AI');
        expect(content.Manifest.description.short).toBe('Ask Sage.');
        expect(content.Manifest.bots[0].scopes).toEqual(['personal']);
        expect(content.ColorIcon[32]).toBe(7);
        expect(ReadPngSize(content.OutlineIcon)).toEqual({ Width: 32, Height: 32 });
    });

    it('builds the main bot app with the default texts and one command for each agent', () => {
        const content = BuildMessagingBotPackageContent(input({
            Bot: { AppID: APP_ID, AgentID: null, AppVersion: '1.0.0', AppSettings: null },
            Agent: null,
            MainBotAgents: [{ Name: 'Sage', Description: null }],
        }));
        expect(content.Manifest.name.short).toBe(MAIN_BOT_TEXTS.ShortName);
        expect(content.Manifest.bots[0].commandLists[0].commands.map((c) => c.title)).toEqual(['agents', 'new', 'sage']);
    });

    it('lets overrides win, including the version', () => {
        const content = BuildMessagingBotPackageContent(input({ Overrides: { AppVersion: '2.0.0', ShortName: 'Sage (dev)', DeveloperName: 'Other Org' } }));
        expect(content.Manifest.version).toBe('2.0.0');
        expect(content.Manifest.name.short).toBe('Sage (dev)');
        expect(content.Manifest.developer.name).toBe('Other Org');
    });

    it('cuts long agent names and descriptions to the Teams limits', () => {
        const content = BuildMessagingBotPackageContent(input({ Agent: { Name: 'A very long agent name that does not fit', Description: null } }));
        expect(content.Manifest.name.short.length).toBeLessThanOrEqual(30);
        expect(content.Manifest.description.short.length).toBeLessThanOrEqual(80);
    });

    it('stops and names the missing publisher fields', () => {
        expect(() => BuildMessagingBotPackageContent(input({ Publisher: { ...PUBLISHER, PrivacyURL: '', TermsURL: '' } })))
            .toThrow(/PrivacyURL, TermsURL/);
        expect(() => BuildMessagingBotPackageContent(input({ Publisher: null }))).toThrow(/PublisherName, WebsiteURL, PrivacyURL, TermsURL/);
    });
});

describe('BuildMessagingBotAppPackage', () => {
    const user = { ID: 'user-1' } as unknown as UserInfo;

    function fakeBot(appVersion: string) {
        return {
            ID: 'B1', AppID: APP_ID, AgentID: AGENT_ID, AppVersion: appVersion, AppSettingsObject: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
            LatestResult: { CompleteMessage: '' },
        };
    }

    beforeEach(() => {
        engines.publisher = PUBLISHER;
        engines.agents = [{ ID: AGENT_ID, Name: 'Sage', Description: 'Answers questions.', Status: 'Active' }];
    });

    it('saves the raised version on the bot', async () => {
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        const result = await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] });

        expect(result.Manifest.version).toBe('1.0.4');
        expect(bot.AppVersion).toBe('1.0.4');
        expect(bot.Save).toHaveBeenCalled();
    });

    it('saves an override version', async () => {
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        await BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [], Overrides: { AppVersion: '3.1.0' } });

        expect(bot.AppVersion).toBe('3.1.0');
    });

    it('does not save when the package cannot be built', async () => {
        engines.publisher = null;
        const bot = fakeBot('1.0.3');
        const provider = { GetEntityObject: vi.fn(async () => bot) } as unknown as IMetadataProvider;

        await expect(BuildMessagingBotAppPackage('B1', user, provider, { ValidDomains: [] })).rejects.toThrow(/publisher/i);
        expect(bot.Save).not.toHaveBeenCalled();
    });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/TeamsAppManifest && pnpm vitest run src/__tests__/messaging-bot-package.test.ts`
Expected: FAIL, because `../messaging-bot-package.js` cannot be resolved.

- [ ] **Step 3: Write the package step**

Create `packages/TeamsAppManifest/src/messaging-bot-package.ts`:
```ts
/**
 * @module @memberjunction/teams-app-manifest
 * @description Builds the Teams app package of one `MJ: Messaging Bots` record.
 */

import { readFile } from 'node:fs/promises';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    Base64ToBytes,
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MissingPublisherFields,
    type ITeamsPublisherDetails,
    type MessagingBotAppSettings,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { BuildTeamsAppPackage, DefaultTeamsIconPaths, TeamsAppPackageFileName } from './app-package.js';
import { NextAppVersion } from './app-version.js';
import { BuildTeamsAppManifest } from './build-manifest.js';
import { SelectManifestAgents } from './main-bot-agents.js';
import {
    MAX_FULL_DESCRIPTION_LENGTH,
    MAX_FULL_NAME_LENGTH,
    MAX_SHORT_DESCRIPTION_LENGTH,
    MAX_SHORT_NAME_LENGTH,
} from './manifest-validation.js';
import type { TeamsAppManifest, TeamsAppScope, TeamsManifestAgent } from './manifest-types.js';

/** Texts of the main bot app when its `AppSettings` give none. */
export const MAIN_BOT_TEXTS = {
    ShortName: 'MemberJunction',
    FullName: 'MemberJunction Bot',
    ShortDescription: 'Chat with MemberJunction agents and get MJ notifications in Teams.',
    FullDescription:
        'Chat with MemberJunction AI agents and receive MemberJunction notifications in Microsoft Teams. Mention the bot to see the agents you can use.',
} as const;

const ELLIPSIS = '...';

/** Values that win over the record values for one package build. */
export interface MessagingBotPackageOverrides {
    AppVersion?: string;
    /** Teams app ID. Default: the bot's App ID. */
    AppID?: string;
    ShortName?: string;
    FullName?: string;
    ShortDescription?: string;
    FullDescription?: string;
    DeveloperName?: string;
    WebsiteUrl?: string;
    PrivacyUrl?: string;
    TermsOfUseUrl?: string;
    AccentColor?: string;
    Scopes?: TeamsAppScope[];
    RequestFileUploadPermission?: boolean;
    ColorIcon?: Uint8Array;
    OutlineIcon?: Uint8Array;
}

/** Everything {@link BuildMessagingBotPackageContent} needs. */
export interface MessagingBotPackageInput {
    Bot: { AppID: string; AgentID: string | null; AppVersion: string; AppSettings: MessagingBotAppSettings | null };
    /** The bot's agent. Null for the main bot. */
    Agent: { Name: string; Description: string | null } | null;
    /** The main bot's command menu agents. Empty for an agent bot. */
    MainBotAgents: TeamsManifestAgent[];
    Publisher: ITeamsPublisherDetails | null;
    ValidDomains: string[];
    Overrides: MessagingBotPackageOverrides;
    DefaultIcons: { Color: Uint8Array; Outline: Uint8Array };
}

/** A built app package. */
export interface MessagingBotPackageContent {
    Manifest: TeamsAppManifest;
    FileName: string;
    Zip: Buffer;
    ColorIcon: Uint8Array;
    OutlineIcon: Uint8Array;
}

/** Options of {@link BuildMessagingBotAppPackage}. */
export interface MessagingBotPackageOptions {
    /** Domains the app may open, for example the MJ Explorer host. */
    ValidDomains: string[];
    /** Main bot only: the `AllowedAgentIDs` of the Teams extension settings. */
    AllowedAgentIDs?: string[];
    /** Main bot only: agent names to leave out of the command menu. */
    ExcludeAgentNames?: string[];
    Overrides?: MessagingBotPackageOverrides;
}

/** Cuts text to `maxLength` characters, ending with an ellipsis when cut. */
export function FitText(text: string, maxLength: number): string {
    const oneLine = text.replace(/\s+/g, ' ').trim();
    if (oneLine.length <= maxLength) {
        return oneLine;
    }
    return oneLine.slice(0, maxLength - ELLIPSIS.length).trimEnd() + ELLIPSIS;
}

/**
 * Builds the manifest and the zip of one bot. Override values win, then `AppSettings`, then the
 * defaults: the agent's name and description for an agent bot, {@link MAIN_BOT_TEXTS} for the main bot.
 * The version is the override, else `NextAppVersion(Bot.AppVersion)`.
 * @throws Error that names the missing publisher fields, or any manifest or icon problem.
 */
export function BuildMessagingBotPackageContent(input: MessagingBotPackageInput): MessagingBotPackageContent {
    const publisher = publisherWithOverrides(input.Publisher, input.Overrides);
    const missing = MissingPublisherFields(publisher);
    if (missing.length > 0) {
        throw new Error(`Set the Teams publisher details first (Explorer > Communication > Chat Apps). Missing: ${missing.join(', ')}.`);
    }
    const settings = input.Bot.AppSettings ?? {};
    const texts = { ...defaultTexts(input.Agent), ...definedTexts(settings), ...definedTexts(input.Overrides) };
    const manifest = BuildTeamsAppManifest({
        AppVersion: input.Overrides.AppVersion ?? NextAppVersion(input.Bot.AppVersion),
        BotAppId: input.Bot.AppID,
        AppId: input.Overrides.AppID,
        ShortName: texts.ShortName,
        FullName: texts.FullName,
        ShortDescription: texts.ShortDescription,
        FullDescription: texts.FullDescription,
        DeveloperName: publisher.PublisherName,
        WebsiteUrl: publisher.WebsiteURL,
        PrivacyUrl: publisher.PrivacyURL,
        TermsOfUseUrl: publisher.TermsURL,
        AccentColor: input.Overrides.AccentColor ?? publisher.AccentColor ?? undefined,
        ValidDomains: input.ValidDomains,
        Scopes: input.Overrides.Scopes ?? settings.Scopes ?? undefined,
        ForSingleAgent: !!input.Bot.AgentID,
        Agents: input.Bot.AgentID ? [] : input.MainBotAgents,
        RequestFileUploadPermission: input.Overrides.RequestFileUploadPermission ?? settings.RequestFileUploadPermission ?? false,
    });
    const colorIcon = input.Overrides.ColorIcon ?? uploadedIcon(settings.ColorIconPngBase64) ?? input.DefaultIcons.Color;
    const outlineIcon = input.Overrides.OutlineIcon ?? input.DefaultIcons.Outline;
    return {
        Manifest: manifest,
        FileName: TeamsAppPackageFileName(manifest),
        Zip: BuildTeamsAppPackage({ Manifest: manifest, ColorIcon: colorIcon, OutlineIcon: outlineIcon }),
        ColorIcon: colorIcon,
        OutlineIcon: outlineIcon,
    };
}

/**
 * Builds the app package of one bot record as `contextUser`, then saves the package version on the bot.
 * Nothing is saved when the package cannot be built.
 * @throws Error when the bot or its agent is not found, the publisher details are missing, or the save fails.
 */
export async function BuildMessagingBotAppPackage(
    botID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: MessagingBotPackageOptions,
): Promise<MessagingBotPackageContent> {
    await MessagingBotEngine.Instance.Config(false, contextUser, provider);
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, contextUser);
    if (!(await bot.Load(botID))) {
        throw new Error(`The messaging bot ${botID} was not found.`);
    }
    const content = BuildMessagingBotPackageContent({
        Bot: { AppID: bot.AppID, AgentID: bot.AgentID, AppVersion: bot.AppVersion, AppSettings: bot.AppSettingsObject },
        Agent: findAgent(bot.AgentID),
        MainBotAgents: bot.AgentID ? [] : mainBotAgents(options),
        Publisher: MessagingBotEngine.Instance.TeamsPublisherDetails,
        ValidDomains: options.ValidDomains,
        Overrides: options.Overrides ?? {},
        DefaultIcons: await readDefaultIcons(),
    });
    bot.AppVersion = content.Manifest.version;
    if (!(await bot.Save())) {
        throw new Error(`Could not save the app version on the bot: ${bot.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return content;
}

type AppTexts = { ShortName: string; FullName: string; ShortDescription: string; FullDescription: string };

function defaultTexts(agent: MessagingBotPackageInput['Agent']): AppTexts {
    if (!agent) {
        return { ...MAIN_BOT_TEXTS };
    }
    const description = agent.Description?.replace(/\s+/g, ' ').trim() || `Chat with the ${agent.Name} agent of MemberJunction in Microsoft Teams.`;
    const firstSentence = description.split(/(?<=[.!?])\s/)[0];
    return {
        ShortName: FitText(agent.Name, MAX_SHORT_NAME_LENGTH),
        FullName: FitText(agent.Name, MAX_FULL_NAME_LENGTH),
        ShortDescription: FitText(firstSentence, MAX_SHORT_DESCRIPTION_LENGTH),
        FullDescription: FitText(description, MAX_FULL_DESCRIPTION_LENGTH),
    };
}

/** The non-empty texts of `AppSettings` or the overrides. */
function definedTexts(source: Partial<Record<keyof AppTexts, string | null | undefined>>): Partial<AppTexts> {
    const result: Partial<AppTexts> = {};
    for (const key of ['ShortName', 'FullName', 'ShortDescription', 'FullDescription'] as const) {
        const value = source[key]?.trim();
        if (value) {
            result[key] = value;
        }
    }
    return result;
}

function publisherWithOverrides(details: ITeamsPublisherDetails | null, overrides: MessagingBotPackageOverrides): ITeamsPublisherDetails {
    return {
        PublisherName: overrides.DeveloperName ?? details?.PublisherName ?? '',
        WebsiteURL: overrides.WebsiteUrl ?? details?.WebsiteURL ?? '',
        PrivacyURL: overrides.PrivacyUrl ?? details?.PrivacyURL ?? '',
        TermsURL: overrides.TermsOfUseUrl ?? details?.TermsURL ?? '',
        AccentColor: details?.AccentColor ?? null,
    };
}

function uploadedIcon(base64: string | null | undefined): Uint8Array | null {
    return base64 ? Base64ToBytes(base64) : null;
}

function findAgent(agentID: string | null): MessagingBotPackageInput['Agent'] {
    if (!agentID) {
        return null;
    }
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID));
    if (!agent?.Name) {
        throw new Error(`The agent ${agentID} of the bot was not found.`);
    }
    return { Name: agent.Name, Description: agent.Description ?? null };
}

function mainBotAgents(options: MessagingBotPackageOptions): TeamsManifestAgent[] {
    const active = AIEngineBase.Instance.Agents
        .filter((agent) => agent.Status === 'Active')
        .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
    return SelectManifestAgents(active, options.AllowedAgentIDs, options.ExcludeAgentNames ?? [])
        .map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description }));
}

async function readDefaultIcons(): Promise<{ Color: Uint8Array; Outline: Uint8Array }> {
    const paths = DefaultTeamsIconPaths();
    return { Color: await readFile(paths.Color), Outline: await readFile(paths.Outline) };
}
```
Add to `packages/TeamsAppManifest/src/index.ts`:
```ts
export * from './messaging-bot-package.js';
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/TeamsAppManifest && pnpm vitest run`
Expected: PASS, all files. If the `FileName` test fails with another short name form, read `AgentCommandName` (`src/agent-command-name.ts`) and fix the test's expected value only if the code is right: `sage-1.0.4.zip` is what `TeamsAppPackageFileName` gives for `Sage` at `1.0.4`.

- [ ] **Step 5: Build**

Run: `cd packages/TeamsAppManifest && pnpm run build; echo "EXIT=$?"`
Expected: `EXIT=0`.

- [ ] **Step 6: Commit**

```bash
git add packages/TeamsAppManifest/src/messaging-bot-package.ts packages/TeamsAppManifest/src/index.ts \
  packages/TeamsAppManifest/src/__tests__/messaging-bot-package.test.ts
git commit -m "feat(teams-app-manifest): build the app package of a messaging bot record

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: `mj teams manifest` records mode (MJCLI)

**Files:**
- Modify: `packages/MJCLI/src/lib/teams-manifest.ts`
- Modify: `packages/MJCLI/src/commands/teams/manifest.ts`
- Test: `packages/MJCLI/src/__tests__/teams-manifest.test.ts`

**Interfaces:**
- Consumes: `BuildMessagingBotAppPackage`, `MessagingBotPackageOverrides`, `MAIN_BOT_TEXTS`, `SelectManifestAgents` (Tasks 10-11); `MessagingBotEngine` (Task 3); `AIEngineBase`.
- Produces, in `lib/teams-manifest.ts`:
  - `NO_MAIN_BOT_MESSAGE`.
  - `interface RecordBot { ID: string; Platform: string; AgentID: string | null }` and `interface RecordAgent { ID: string; Name: string | null }`.
  - `FindRecordBot(bots: RecordBot[], agentName: string | undefined, agents: RecordAgent[]): string`, which returns the bot ID.
  - `interface ManifestOverrideFlags`, with the optional flag values.
  - `OverridesFromFlags(flags: ManifestOverrideFlags, icons: { Color?: Uint8Array; Outline?: Uint8Array }): MessagingBotPackageOverrides`.
  - `FLAGS_ONLY_REQUIRED`.
  - `MissingFlagsForFlagsOnlyMode(flags: Partial<Record<(typeof FLAGS_ONLY_REQUIRED)[number], string>>): string[]`.
- Removes: `ResolveBotAppId` and `TeamsBotEnvironment`.

- [ ] **Step 1: Write the failing tests**

Add to `packages/MJCLI/src/__tests__/teams-manifest.test.ts`. Change its import to:
```ts
import {
    FindRecordBot,
    MissingFlagsForFlagsOnlyMode,
    NO_MAIN_BOT_MESSAGE,
    OverridesFromFlags,
    ReadTeamsBotSettings,
} from '../lib/teams-manifest.js';
```
Then add:
```ts
const MAIN_ID = 'B0000000-0000-0000-0000-000000000001';
const SAGE_BOT_ID = 'B0000000-0000-0000-0000-000000000002';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const bots = [
    { ID: MAIN_ID, Platform: 'Teams', AgentID: null },
    { ID: SAGE_BOT_ID, Platform: 'Teams', AgentID: SAGE_ID },
];
const agents = [{ ID: SAGE_ID, Name: 'Sage' }, { ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Query Builder' }];

describe('FindRecordBot', () => {
    it('finds the main bot without --agent', () => {
        expect(FindRecordBot(bots, undefined, agents)).toBe(MAIN_ID);
    });
    it('finds the agent bot with --agent, without case', () => {
        expect(FindRecordBot(bots, ' sage ', agents)).toBe(SAGE_BOT_ID);
    });
    it('stops with the no main bot message', () => {
        expect(() => FindRecordBot([bots[1]], undefined, agents)).toThrow(NO_MAIN_BOT_MESSAGE);
    });
    it('stops when the agent is unknown or has no bot', () => {
        expect(() => FindRecordBot(bots, 'Nobody', agents)).toThrow('No agent is named "Nobody".');
        expect(() => FindRecordBot(bots, 'Query Builder', agents)).toThrow(/has no Teams bot/);
    });
});

describe('OverridesFromFlags', () => {
    it('keeps only the flags that were given', () => {
        expect(OverridesFromFlags({ 'app-version': '2.0.0', 'developer-name': 'Example Org' }, {})).toEqual({
            AppVersion: '2.0.0',
            DeveloperName: 'Example Org',
        });
    });
    it('maps every flag and the icons', () => {
        const color = new Uint8Array([1]);
        const overrides = OverridesFromFlags({
            'app-version': '1.2.3', 'app-id': 'id', 'short-name': 's', 'full-name': 'f', 'short-description': 'sd',
            'full-description': 'fd', 'developer-name': 'd', 'website-url': 'w', 'privacy-url': 'p', 'terms-url': 't',
            'accent-color': '#000000', scope: ['personal'], 'file-upload-permission': true,
        }, { Color: color });
        expect(overrides).toEqual({
            AppVersion: '1.2.3', AppID: 'id', ShortName: 's', FullName: 'f', ShortDescription: 'sd', FullDescription: 'fd',
            DeveloperName: 'd', WebsiteUrl: 'w', PrivacyUrl: 'p', TermsOfUseUrl: 't', AccentColor: '#000000',
            Scopes: ['personal'], RequestFileUploadPermission: true, ColorIcon: color,
        });
    });
});

describe('MissingFlagsForFlagsOnlyMode', () => {
    it('names the flags that flags-only mode needs', () => {
        expect(MissingFlagsForFlagsOnlyMode({ 'app-version': '1.0.0', 'website-url': 'https://example.org' })).toEqual([
            '--developer-name', '--privacy-url', '--terms-url',
        ]);
    });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/MJCLI && pnpm vitest run src/__tests__/teams-manifest.test.ts`
Expected: FAIL, because `FindRecordBot`, `OverridesFromFlags`, `MissingFlagsForFlagsOnlyMode` and `NO_MAIN_BOT_MESSAGE` are not exported.

- [ ] **Step 3: Write the helpers**

In `packages/MJCLI/src/lib/teams-manifest.ts`:
1. Delete `TeamsBotEnvironment` and `ResolveBotAppId`.
2. Change the file JSDoc first line to: `Helpers for \`mj teams manifest\`: read the Teams extension settings, find the bot record, and map flags to package overrides.`
3. Add the imports `UUIDsEqual` from `@memberjunction/global`, and `type MessagingBotPackageOverrides, type TeamsAppScope` from `@memberjunction/teams-app-manifest`.
4. Add:
```ts
/** Shown when records mode finds no Teams main bot. */
export const NO_MAIN_BOT_MESSAGE =
  'No Teams main bot found. Start MJAPI once to import it, or add it in Explorer > Communication > Chat Apps.';

/** The bot fields that records mode needs. */
export interface RecordBot {
  ID: string;
  Platform: string;
  AgentID: string | null;
}

/** The agent fields that records mode needs. */
export interface RecordAgent {
  ID: string;
  Name: string | null;
}

/** The flag values that override record values. */
export interface ManifestOverrideFlags {
  'app-version'?: string;
  'app-id'?: string;
  'short-name'?: string;
  'full-name'?: string;
  'short-description'?: string;
  'full-description'?: string;
  'developer-name'?: string;
  'website-url'?: string;
  'privacy-url'?: string;
  'terms-url'?: string;
  'accent-color'?: string;
  scope?: TeamsAppScope[];
  'file-upload-permission'?: boolean;
}

/** The flags that flags-only mode (`--bot-id`) needs. */
export const FLAGS_ONLY_REQUIRED = ['app-version', 'developer-name', 'website-url', 'privacy-url', 'terms-url'] as const;

/**
 * The ID of the Teams bot to package: the main bot, or with `agentName` the bot of that agent
 * (the name is compared without case).
 * @throws Error when the bot or the agent is not found.
 */
export function FindRecordBot(bots: RecordBot[], agentName: string | undefined, agents: RecordAgent[]): string {
  const teamsBots = bots.filter((bot) => bot.Platform === 'Teams');
  if (agentName === undefined) {
    const main = teamsBots.find((bot) => !bot.AgentID);
    if (!main) {
      throw new Error(NO_MAIN_BOT_MESSAGE);
    }
    return main.ID;
  }
  const wanted = agentName.trim().toLowerCase();
  const agent = agents.find((candidate) => (candidate.Name ?? '').trim().toLowerCase() === wanted);
  if (!agent) {
    throw new Error(`No agent is named "${agentName.trim()}".`);
  }
  const bot = teamsBots.find((candidate) => !!candidate.AgentID && UUIDsEqual(candidate.AgentID, agent.ID));
  if (!bot) {
    throw new Error(`The agent "${agent.Name}" has no Teams bot. Publish it in Explorer first (AI Agent form > Publish to Teams).`);
  }
  return bot.ID;
}

/** The package overrides from the flags that were given. Flags that were not given are left out. */
export function OverridesFromFlags(
  flags: ManifestOverrideFlags,
  icons: { Color?: Uint8Array; Outline?: Uint8Array }
): MessagingBotPackageOverrides {
  const overrides: MessagingBotPackageOverrides = {
    AppVersion: flags['app-version'],
    AppID: flags['app-id'],
    ShortName: flags['short-name'],
    FullName: flags['full-name'],
    ShortDescription: flags['short-description'],
    FullDescription: flags['full-description'],
    DeveloperName: flags['developer-name'],
    WebsiteUrl: flags['website-url'],
    PrivacyUrl: flags['privacy-url'],
    TermsOfUseUrl: flags['terms-url'],
    AccentColor: flags['accent-color'],
    Scopes: flags.scope,
    RequestFileUploadPermission: flags['file-upload-permission'] || undefined,
    ColorIcon: icons.Color,
    OutlineIcon: icons.Outline,
  };
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)) as MessagingBotPackageOverrides;
}

/** The required flags of flags-only mode that were not given, as `--name`. */
export function MissingFlagsForFlagsOnlyMode(flags: Partial<Record<(typeof FLAGS_ONLY_REQUIRED)[number], string>>): string[] {
  return FLAGS_ONLY_REQUIRED.filter((name) => !flags[name]?.trim()).map((name) => `--${name}`);
}
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/MJCLI && pnpm vitest run src/__tests__/teams-manifest.test.ts`
Expected: PASS.

- [ ] **Step 5: Change the command**

In `packages/MJCLI/src/commands/teams/manifest.ts`:
1. Flags:
   - Remove `required: true` from `app-version`, `developer-name`, `website-url`, `privacy-url` and `terms-url`.
   - Remove the `default` from `short-name`, `full-name`, `short-description`, `full-description` and `accent-color`. Without this, the defaults would always override the record values.
   - Change `file-upload-permission` to `Flags.boolean({ ..., allowNo: false })` with no `default`, so "not given" is `undefined`.
   - Add `agent: Flags.string({ description: 'Build the app of this agent\'s Teams bot. Default: the main bot' })`.
   - Change the `bot-id` description to: `'Microsoft App ID of the Azure Bot. Builds the main bot app from the flags only, without bot records. Needs --app-version and the publisher flags'`.
   - Change the `description` to: `'Make the Microsoft Teams app package (manifest.json, icons and zip) of a Teams bot record: the main bot, or with --agent the bot of one agent. The app version goes up by one patch number each time, or use --app-version. Other flags override the record values for this run. With --bot-id, builds the main bot app from the flags only.'`.
   - Change `examples` to:
     ```ts
     static examples = [
       '<%= config.bin %> teams manifest',
       '<%= config.bin %> teams manifest --agent "Sage"',
       '<%= config.bin %> teams manifest --bot-id 11111111-2222-3333-4444-555555555555 --app-version 1.0.0 --developer-name "Example Org" --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms',
     ];
     ```
2. Replace `run()` and `buildManifest()` with:
   ```ts
   async run(): Promise<void> {
     const { flags } = await this.parse(TeamsManifest);
     try {
       const settings = ReadTeamsBotSettings(GetRawConfig().config);
       const icons = await this.readIconFlags(flags);
       const content = flags['bot-id']
         ? await this.buildFromFlags(flags, flags['bot-id'], settings, icons)
         : await this.buildFromRecords(flags, settings, icons);
       const zipPath = await this.writeOutput(resolve(flags.output), content);
       this.printSummary(content.Manifest, zipPath);
     } catch (error) {
       this.error(error instanceof Error ? error.message : String(error));
     } finally {
       await CloseConnectionPool();
     }
   }

   /** Records mode: the main bot, or the bot of `--agent`. Saves the new app version on the bot. */
   private async buildFromRecords(flags: ManifestFlags, settings: TeamsBotSettings, icons: IconFlags): Promise<MessagingBotPackageContent> {
     const provider = await EnsureProviderInitialized();
     const contextUser = await BuildContextUser();
     await MessagingBotEngine.Instance.Config(false, contextUser, provider);
     await AIEngineBase.Instance.Config(false, contextUser, provider);
     const botID = FindRecordBot(MessagingBotEngine.Instance.Bots, flags.agent, AIEngineBase.Instance.Agents);
     return BuildMessagingBotAppPackage(botID, contextUser, provider, {
       ValidDomains: flags['valid-domain'] ?? [],
       AllowedAgentIDs: settings.AllowedAgentIDs,
       ExcludeAgentNames: flags['exclude-agent'] ?? [],
       Overrides: OverridesFromFlags(flags, icons),
     });
   }

   /** Flags-only mode: the main bot app from the flags, without bot records. */
   private async buildFromFlags(flags: ManifestFlags, botAppId: string, settings: TeamsBotSettings, icons: IconFlags): Promise<MessagingBotPackageContent> {
     if (flags.agent) {
       throw new Error('--agent works only without --bot-id.');
     }
     const missing = MissingFlagsForFlagsOnlyMode(flags);
     if (missing.length > 0) {
       throw new Error(`--bot-id needs these flags too: ${missing.join(', ')}.`);
     }
     const agents = SelectManifestAgents(await LoadActiveAgents(await BuildContextUser()), settings.AllowedAgentIDs, flags['exclude-agent'] ?? []);
     const defaults = DefaultTeamsIconPaths();
     return BuildMessagingBotPackageContent({
       Bot: { AppID: botAppId, AgentID: null, AppVersion: flags['app-version'] ?? '', AppSettings: null },
       Agent: null,
       MainBotAgents: agents.map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description })),
       Publisher: null,
       ValidDomains: flags['valid-domain'] ?? [],
       Overrides: OverridesFromFlags(flags, icons),
       DefaultIcons: { Color: await readFile(defaults.Color), Outline: await readFile(defaults.Outline) },
     });
   }

   private async readIconFlags(flags: ManifestFlags): Promise<IconFlags> {
     return {
       Color: flags['color-icon'] ? await readFile(flags['color-icon']) : undefined,
       Outline: flags['outline-icon'] ? await readFile(flags['outline-icon']) : undefined,
     };
   }
   ```
   With no record, `Publisher: null` plus the override flags gives the publisher values. `MissingFlagsForFlagsOnlyMode` already checked them.
3. Replace `IconFiles` with:
   ```ts
   /** Icon files given by flags. */
   interface IconFlags {
     Color?: Uint8Array;
     Outline?: Uint8Array;
   }
   ```
4. Change `writeOutput` to take the built content:
   ```ts
   /** Writes manifest.json, the icons and the zip. Returns the zip path. */
   private async writeOutput(outputDir: string, content: MessagingBotPackageContent): Promise<string> {
     const zipPath = join(outputDir, content.FileName);
     await mkdir(outputDir, { recursive: true });
     await writeFile(join(outputDir, MANIFEST_FILE_NAME), JSON.stringify(content.Manifest, null, 2) + '\n');
     await writeFile(join(outputDir, content.Manifest.icons.color), content.ColorIcon);
     await writeFile(join(outputDir, content.Manifest.icons.outline), content.OutlineIcon);
     await writeFile(zipPath, content.Zip);
     return zipPath;
   }
   ```
5. In `printSummary(manifest, zipPath)`, change the agent count line to:
   ```ts
   const agentCommands = manifest.bots[0].commandLists.flatMap((list) => list.commands).length - RESERVED_COMMANDS.length;
   this.log(`  Agent commands:    ${Math.max(agentCommands, 0)}`);
   ```
   and add `this.log(`  App:               ${manifest.name.short}`);` as the first summary line.
6. Fix the imports:
   - from `@memberjunction/teams-app-manifest`: `BuildMessagingBotAppPackage`, `BuildMessagingBotPackageContent`, `DEFAULT_TEAMS_SCOPES`, `DefaultTeamsIconPaths`, `MANIFEST_FILE_NAME`, `RESERVED_COMMANDS`, `SelectManifestAgents`, `type MessagingBotPackageContent`, `type TeamsAppManifest`, `type TeamsAppScope`;
   - `MessagingBotEngine` from `@memberjunction/core-entities`;
   - `AIEngineBase` from `@memberjunction/ai-engine-base`;
   - `BuildContextUser`, `CloseConnectionPool`, `EnsureProviderInitialized` from `../../utils/open-app-context.js`;
   - `FindRecordBot`, `LoadActiveAgents`, `MissingFlagsForFlagsOnlyMode`, `OverridesFromFlags`, `ReadTeamsBotSettings`, `type TeamsBotSettings` from `../../lib/teams-manifest.js`.
   Remove the imports that are no longer used. Check that `@memberjunction/ai-engine-base` and `@memberjunction/core-entities` are already in `packages/MJCLI/package.json`; add them with the repo version if not, and run `pnpm install` at the root.

- [ ] **Step 6: Build and run the MJCLI tests**

```bash
cd packages/MJCLI && pnpm run build; echo "EXIT=$?"; pnpm vitest run src/__tests__/teams-manifest.test.ts; cd ../..
```
Expected: `EXIT=0` and PASS. The build also runs `oclif manifest`, so the new `--agent` flag shows in `node packages/MJCLI/bin/run.js teams manifest --help`. Check this.

- [ ] **Step 7: Commit**

```bash
git add packages/MJCLI/src/lib/teams-manifest.ts packages/MJCLI/src/commands/teams/manifest.ts packages/MJCLI/src/__tests__/teams-manifest.test.ts
git add $(git diff --name-only -- packages/MJCLI/package.json pnpm-lock.yaml)
git commit -m "feat(mjcli): build Teams app packages from the messaging bot records

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Check `git diff --cached pnpm-lock.yaml` before the commit. Unstage it (`git restore --staged pnpm-lock.yaml`) if it holds other drift.

---
### Task 13: Remote operation metadata and types

**Files:**
- Create: `metadata/remote-operations/types/messaging-bots.types.ts`
- Create: `metadata/remote-operations/.messaging-bot-operations.json`
- Regenerated by CodeGen (commit it): `packages/MJCoreEntities/src/generated/remote_operations.ts`

**Interfaces:**
- Produces, in `@memberjunction/core-entities`, these generated base classes:
  - `MessagingBotsGetSetupInfoOperation`, `MessagingBotsCheckLoginOperation`, `MessagingBotsSaveOperation`, `MessagingBotsBuildAppPackageOperation` and `MessagingBotsDeleteOperation`.
- Produces these types:
  - The `MessagingBots<Op>Input` and `MessagingBots<Op>Output` pair for each operation.
  - `MessagingBotsFieldError`, `MessagingBotsPublisherDetails` and `MessagingBotsAppSettings`.

Metadata has no unit test. Task 14's tests use the generated classes, and Task 17 runs the operations against the database.

- [ ] **Step 1: Write the types**

Create `metadata/remote-operations/types/messaging-bots.types.ts`:
```ts
/** A problem with one input field of `MessagingBots.Save`. App settings fields are named `AppSettings.<Field>`. */
export interface MessagingBotsFieldError {
  Field: string;
  Message: string;
}

/** The Teams publisher details of this MJ instance. */
export interface MessagingBotsPublisherDetails {
  PublisherName: string;
  WebsiteURL: string;
  PrivacyURL: string;
  TermsURL: string;
  DefaultTenantID?: string | null;
  AccentColor?: string | null;
}

/** Teams app fields of a bot. Empty fields use the defaults from the agent and the publisher details. */
export interface MessagingBotsAppSettings {
  ShortName?: string | null;
  FullName?: string | null;
  ShortDescription?: string | null;
  FullDescription?: string | null;
  /** A 192×192 PNG as base64, without a data: prefix. */
  ColorIconPngBase64?: string | null;
  Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
  RequestFileUploadPermission?: boolean | null;
}

/** Input of `MessagingBots.GetSetupInfo`. The operation takes no values. */
export interface MessagingBotsGetSetupInfoInput {}

/** Output of `MessagingBots.GetSetupInfo`. */
export interface MessagingBotsGetSetupInfoOutput {
  /** True when this server runs the Teams extension. */
  TeamsEnabled: boolean;
  /** Public URL of the main bot's messaging endpoint. Agent bots add `/<path>`. Null when Teams is off. */
  EndpointBaseURL: string | null;
  PublisherDetails: MessagingBotsPublisherDetails | null;
  /** The required publisher fields that are empty. */
  MissingPublisherFields: string[];
}

/** Input of `MessagingBots.CheckLogin`. With `BotID`, empty values use the bot's stored values. */
export interface MessagingBotsCheckLoginInput {
  BotID?: string | null;
  AppID?: string | null;
  TenantID?: string | null;
  ClientSecret?: string | null;
}

/** Output of `MessagingBots.CheckLogin`. */
export interface MessagingBotsCheckLoginOutput {
  Success: boolean;
  /** Microsoft's error text when the login fails. Never holds the secret. */
  Message: string;
}

/** Input of `MessagingBots.Save`. */
export interface MessagingBotsSaveInput {
  /** Empty for a new bot. */
  BotID?: string | null;
  /** Empty for the main bot. An existing bot cannot change its agent. */
  AgentID?: string | null;
  Name: string;
  AppID: string;
  /** A tenant GUID, or botframework.com for a multi-tenant bot. Empty on an update keeps the stored tenant. */
  TenantID?: string | null;
  /** Empty on an update keeps the stored secret. */
  ClientSecret?: string | null;
  AppSettings?: MessagingBotsAppSettings | null;
}

/** Output of `MessagingBots.Save`. */
export interface MessagingBotsSaveOutput {
  /** False when a check failed. Then `Errors` names each field and nothing was saved. */
  Success: boolean;
  Errors: MessagingBotsFieldError[];
  BotID: string | null;
  Path: string | null;
  /** The messaging endpoint to paste in the Azure Bot. Null when Teams is off in this server. */
  EndpointURL: string | null;
}

/** Input of `MessagingBots.BuildAppPackage`. */
export interface MessagingBotsBuildAppPackageInput {
  BotID: string;
}

/** Output of `MessagingBots.BuildAppPackage`. */
export interface MessagingBotsBuildAppPackageOutput {
  FileName: string;
  ZipBase64: string;
  /** The version saved on the bot. */
  AppVersion: string;
}

/** Input of `MessagingBots.Delete`. */
export interface MessagingBotsDeleteInput {
  BotID: string;
}

/** Output of `MessagingBots.Delete`. */
export interface MessagingBotsDeleteOutput {
  /** False when the bot was not found. */
  Deleted: boolean;
}
```

- [ ] **Step 2: Write the operation records**

Make five IDs:
```bash
for i in 1 2 3 4 5; do uuidgen | tr '[:lower:]' '[:upper:]'; done
```
Create `metadata/remote-operations/.messaging-bot-operations.json`. Put the printed IDs in place of `ID_FROM_UUIDGEN_1` … `ID_FROM_UUIDGEN_5`:
```json
[
  {
    "fields": {
      "Name": "Get Messaging Bot Setup Info",
      "OperationKey": "MessagingBots.GetSetupInfo",
      "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
      "Description": "Returns whether this server runs the Teams extension, the public URL of the main bot's messaging endpoint, and the Teams publisher details. Needs read permission on MJ: Messaging Bots. Implemented by MessagingBotsGetSetupInfoServerOperation in @memberjunction/server.",
      "InputTypeName": "MessagingBotsGetSetupInfoInput",
      "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "InputTypeIsArray": false,
      "OutputTypeName": "MessagingBotsGetSetupInfoOutput",
      "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "OutputTypeIsArray": false,
      "ExecutionMode": "Sync",
      "RequiredScope": null,
      "RequiresSystemUser": false,
      "GenerationType": "Manual",
      "CodeApprovalStatus": "Approved",
      "Status": "Active"
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_1" }
  },
  {
    "fields": {
      "Name": "Check Messaging Bot Login",
      "OperationKey": "MessagingBots.CheckLogin",
      "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
      "Description": "Asks Microsoft for a Bot Framework token with a bot's App ID, tenant and client secret, and returns Microsoft's answer. With a bot ID, empty values use the bot's stored values. Never returns the secret. Needs create or update permission on MJ: Messaging Bots. Implemented by MessagingBotsCheckLoginServerOperation in @memberjunction/server.",
      "InputTypeName": "MessagingBotsCheckLoginInput",
      "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "InputTypeIsArray": false,
      "OutputTypeName": "MessagingBotsCheckLoginOutput",
      "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "OutputTypeIsArray": false,
      "ExecutionMode": "Sync",
      "RequiredScope": null,
      "RequiresSystemUser": false,
      "GenerationType": "Manual",
      "CodeApprovalStatus": "Approved",
      "Status": "Active"
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_2" }
  },
  {
    "fields": {
      "Name": "Save Messaging Bot",
      "OperationKey": "MessagingBots.Save",
      "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
      "Description": "Checks the values of a Teams bot, makes the path of a new agent bot, and saves the bot and its Azure Service Principal credential in one transaction, as the caller. Returns a message for each field that fails a check. Implemented by MessagingBotsSaveServerOperation in @memberjunction/server.",
      "InputTypeName": "MessagingBotsSaveInput",
      "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "InputTypeIsArray": false,
      "OutputTypeName": "MessagingBotsSaveOutput",
      "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "OutputTypeIsArray": false,
      "ExecutionMode": "Sync",
      "RequiredScope": null,
      "RequiresSystemUser": false,
      "GenerationType": "Manual",
      "CodeApprovalStatus": "Approved",
      "Status": "Active"
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_3" }
  },
  {
    "fields": {
      "Name": "Build Messaging Bot App Package",
      "OperationKey": "MessagingBots.BuildAppPackage",
      "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
      "Description": "Builds the Teams app package zip of a bot, raises the bot's app version and saves it. Needs update permission on MJ: Messaging Bots. Implemented by MessagingBotsBuildAppPackageServerOperation in @memberjunction/server.",
      "InputTypeName": "MessagingBotsBuildAppPackageInput",
      "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "InputTypeIsArray": false,
      "OutputTypeName": "MessagingBotsBuildAppPackageOutput",
      "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "OutputTypeIsArray": false,
      "ExecutionMode": "Sync",
      "RequiredScope": null,
      "RequiresSystemUser": false,
      "GenerationType": "Manual",
      "CodeApprovalStatus": "Approved",
      "Status": "Active"
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_4" }
  },
  {
    "fields": {
      "Name": "Delete Messaging Bot",
      "OperationKey": "MessagingBots.Delete",
      "CategoryID": "@lookup:MJ: Remote Operation Categories.Name=Communications",
      "Description": "Deletes a Teams bot and its credential in one transaction, as the caller. Needs delete permission on MJ: Messaging Bots. Implemented by MessagingBotsDeleteServerOperation in @memberjunction/server.",
      "InputTypeName": "MessagingBotsDeleteInput",
      "InputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "InputTypeIsArray": false,
      "OutputTypeName": "MessagingBotsDeleteOutput",
      "OutputTypeDefinition": "@file:types/messaging-bots.types.ts",
      "OutputTypeIsArray": false,
      "ExecutionMode": "Sync",
      "RequiredScope": null,
      "RequiresSystemUser": false,
      "GenerationType": "Manual",
      "CodeApprovalStatus": "Approved",
      "Status": "Active"
    },
    "primaryKey": { "ID": "ID_FROM_UUIDGEN_5" }
  }
]
```
Check: `grep -c ID_FROM_UUIDGEN metadata/remote-operations/.messaging-bot-operations.json` prints `0`.

- [ ] **Step 3: Push the metadata and generate the classes**

```bash
pnpm mj sync push --dir=metadata --ci
pnpm mj codegen --skipdb
grep -n "class MessagingBots[A-Za-z]*Operation\|interface MessagingBotsFieldError\|interface MessagingBotsAppSettings\|interface MessagingBotsPublisherDetails" packages/MJCoreEntities/src/generated/remote_operations.ts
```
Expected: five classes and the three shared types. If a shared type is missing, CodeGen copied only the input and output types. Then write the shared fields into the input and output types directly, and push and generate again.

- [ ] **Step 4: Build core-entities and clean up**

```bash
cd packages/MJCoreEntities && pnpm run build; echo "EXIT=$?"; cd ../..
git diff --name-only metadata | grep -v "messaging-bot" | xargs -I{} sh -c 'git show HEAD:{} > {}'
git status --short
```
Expected: `EXIT=0`. The changed files are:
- the two new metadata files;
- `remote_operations.ts`;
- possibly other generated files that list the operations.

Read any other change before going on. No `CodeGen_Run_*.sql` is made, because `--skipdb` does not write SQL. If one is made, delete it: this task has no DDL.

- [ ] **Step 5: Commit**

```bash
git add metadata/remote-operations/types/messaging-bots.types.ts metadata/remote-operations/.messaging-bot-operations.json \
  packages/MJCoreEntities/src/generated/remote_operations.ts
git commit -m "feat(messaging-bots): add the MessagingBots remote operations metadata

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: The five server operations (MJServer)

**Files:**
- Create: `packages/MJServer/src/operations/messaging-bot-operation-helpers.ts`
- Create: `packages/MJServer/src/operations/MessagingBotOperations.ts`
- Modify: `packages/MJServer/src/index.ts` (load and export, next to `LoadNotificationOperations`)
- Modify: `packages/MJServer/package.json` (add `@memberjunction/teams-app-manifest`; also `@memberjunction/ai-engine-base` and `@memberjunction/credentials` if they are not there)
- Test: `packages/MJServer/src/__tests__/messaging-bot-operation-helpers.test.ts`
- Test: `packages/MJServer/src/__tests__/MessagingBotOperations.test.ts`

**Interfaces:**
- Consumes:
  - Task 13: the generated classes and types.
  - Tasks 2-4: `CheckMessagingBotInput`, `MakeBotPath`, `IsGuid`, `IsValidBotTenant`, `SaveMessagingBotWithCredential`, `DeleteMessagingBotWithCredential`, `MessagingBotWriteError`, `MessagingBotEngine`, `MissingPublisherFields`, `BOT_CREDENTIAL_TYPE` and `MESSAGING_BOTS_ENTITY`.
  - Task 11: `BuildMessagingBotAppPackage`.
  - `ApiRoute` and `configInfo`.
- Produces:
  - Server classes registered for the five keys.
  - `LoadMessagingBotOperations(): void`.
  - The helpers:
    - `FindTeamsExtension(extensions, env): TeamsExtensionInfo | null`, with `TeamsExtensionInfo { RootPath: string; ExplorerBaseURL: string | null; AllowedAgentIDs: string[] | undefined }`;
    - `ValidDomainsFromURL(url): string[]`;
    - `BotEndpointSubpath(rootPath, botPath): string`;
    - `HasMessagingBotsAccess(provider, user, access): boolean`, with `access: 'read' | 'create' | 'update' | 'createOrUpdate' | 'delete'`;
    - `CheckMicrosoftLogin(login: { AppID; TenantID; Secret }, fetchFn?): Promise<MessagingBotsCheckLoginOutput>`.

- [ ] **Step 1: Write the failing helper tests**

Create `packages/MJServer/src/__tests__/messaging-bot-operation-helpers.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BOT_FRAMEWORK_SCOPE,
    BotEndpointSubpath,
    CheckMicrosoftLogin,
    FindTeamsExtension,
    HasMessagingBotsAccess,
    ValidDomainsFromURL,
} from '../operations/messaging-bot-operation-helpers.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

describe('FindTeamsExtension', () => {
    it('reads the root path, Explorer URL and allow-list of the Teams entry', () => {
        const info = FindTeamsExtension([
            { DriverClass: 'SlackMessagingExtension', RootPath: '/webhook/slack', Settings: {} },
            { DriverClass: 'TeamsMessagingExtension', RootPath: '/hooks/teams', Settings: { ExplorerBaseURL: 'https://mj.example.org', AllowedAgentIDs: [AGENT_ID] } },
        ], {});
        expect(info).toEqual({ RootPath: '/hooks/teams', ExplorerBaseURL: 'https://mj.example.org', AllowedAgentIDs: [AGENT_ID] });
    });
    it('uses /webhook/teams and MJ_EXPLORER_BASE_URL when the entry has none', () => {
        const info = FindTeamsExtension([{ DriverClass: 'TeamsMessagingExtension', Settings: {} }], { MJ_EXPLORER_BASE_URL: 'https://x.example.org' });
        expect(info).toEqual({ RootPath: '/webhook/teams', ExplorerBaseURL: 'https://x.example.org', AllowedAgentIDs: undefined });
    });
    it('returns null when Teams is missing or turned off', () => {
        expect(FindTeamsExtension([], {})).toBeNull();
        expect(FindTeamsExtension([{ DriverClass: 'TeamsMessagingExtension', Enabled: false, Settings: {} }], {})).toBeNull();
    });
});

describe('ValidDomainsFromURL and BotEndpointSubpath', () => {
    it('gives the host of the Explorer URL', () => {
        expect(ValidDomainsFromURL('https://mj.example.org:8443/app')).toEqual(['mj.example.org:8443']);
        expect(ValidDomainsFromURL('not a url')).toEqual([]);
        expect(ValidDomainsFromURL(null)).toEqual([]);
    });
    it('adds the bot path to the root path', () => {
        expect(BotEndpointSubpath('/webhook/teams', null)).toBe('/webhook/teams');
        expect(BotEndpointSubpath('/webhook/teams/', 'sage')).toBe('/webhook/teams/sage');
    });
});

describe('HasMessagingBotsAccess', () => {
    function provider(permissions: { CanRead: boolean; CanCreate: boolean; CanUpdate: boolean; CanDelete: boolean }) {
        return { EntityByName: vi.fn(() => ({ GetUserPermisions: () => permissions })) } as unknown as IMetadataProvider;
    }
    const user = { ID: 'u1' } as unknown as UserInfo;
    const readOnly = { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };

    it('checks the entity permission the operation needs', () => {
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'read')).toBe(true);
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'create')).toBe(false);
        expect(HasMessagingBotsAccess(provider({ ...readOnly, CanUpdate: true }), user, 'createOrUpdate')).toBe(true);
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'delete')).toBe(false);
    });
    it('refuses when there is no provider or user', () => {
        expect(HasMessagingBotsAccess(undefined, user, 'read')).toBe(false);
        expect(HasMessagingBotsAccess(provider(readOnly), undefined, 'read')).toBe(false);
    });
});

describe('CheckMicrosoftLogin', () => {
    it('asks the tenant token endpoint for a Bot Framework token', async () => {
        const fetchFn = vi.fn(async () => new Response(JSON.stringify({ access_token: 'token' }), { status: 200 }));

        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: TENANT_ID, Secret: 'the-secret' }, fetchFn);

        expect(result.Success).toBe(true);
        const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`);
        const body = new URLSearchParams(String(init.body));
        expect(body.get('grant_type')).toBe('client_credentials');
        expect(body.get('client_id')).toBe(APP_ID);
        expect(body.get('scope')).toBe(BOT_FRAMEWORK_SCOPE);
        expect(result.Message).not.toContain('the-secret');
    });

    it('returns the first line of Microsoft\'s error', async () => {
        const error = { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: abc' };
        const fetchFn = vi.fn(async () => new Response(JSON.stringify(error), { status: 401 }));

        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: 'botframework.com', Secret: 'the-secret' }, fetchFn);

        expect(result).toEqual({ Success: false, Message: 'AADSTS7000215: Invalid client secret provided.' });
    });

    it('refuses a bad tenant or App ID without calling Microsoft', async () => {
        const fetchFn = vi.fn();
        expect((await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: 'contoso.com', Secret: 's' }, fetchFn)).Success).toBe(false);
        expect((await CheckMicrosoftLogin({ AppID: 'abc', TenantID: TENANT_ID, Secret: 's' }, fetchFn)).Success).toBe(false);
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('reports a network failure', async () => {
        const fetchFn = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: TENANT_ID, Secret: 's' }, fetchFn);
        expect(result).toEqual({ Success: false, Message: 'Could not reach Microsoft: getaddrinfo ENOTFOUND' });
    });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/MJServer && pnpm vitest run src/__tests__/messaging-bot-operation-helpers.test.ts`
Expected: FAIL, because `../operations/messaging-bot-operation-helpers.js` cannot be resolved.

- [ ] **Step 3: Write the helpers**

Create `packages/MJServer/src/operations/messaging-bot-operation-helpers.ts`:
```ts
/**
 * Helpers of the `MessagingBots.*` operations: the Teams extension settings, endpoint paths,
 * entity permission checks and the Microsoft login check.
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsGuid, IsValidBotTenant, MESSAGING_BOTS_ENTITY, type MessagingBotsCheckLoginOutput } from '@memberjunction/core-entities';
import type { ServerExtensionConfig } from '../config.js';

/** The `DriverClass` of the Teams entry in `serverExtensions[]`. */
export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';

/** The main bot route when the Teams entry has no `RootPath`. */
export const DEFAULT_TEAMS_ROOT_PATH = '/webhook/teams';

/** The token scope of the Bot Framework. A token for it proves the App ID, tenant and secret work together. */
export const BOT_FRAMEWORK_SCOPE = 'https://api.botframework.com/.default';

/** Microsoft's token endpoint answers within a few seconds; 15 seconds stops a hung request without failing a slow one. */
const LOGIN_CHECK_TIMEOUT_MS = 15_000;

/** The Teams extension settings that the operations use. */
export interface TeamsExtensionInfo {
    RootPath: string;
    ExplorerBaseURL: string | null;
    /** Main bot only. Undefined when the setting is not a list of strings. */
    AllowedAgentIDs: string[] | undefined;
}

/** The entity permission an operation needs on `MJ: Messaging Bots`. */
export type MessagingBotsAccess = 'read' | 'create' | 'update' | 'createOrUpdate' | 'delete';

/** A bot login to check. */
export interface BotLoginToCheck {
    AppID: string;
    TenantID: string;
    Secret: string;
}

/** The Teams entry of the server extensions, or null when it is missing or turned off. */
export function FindTeamsExtension(
    extensions: readonly ServerExtensionConfig[],
    env: { MJ_EXPLORER_BASE_URL?: string },
): TeamsExtensionInfo | null {
    const entry = extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    if (!entry || entry.Enabled === false) {
        return null;
    }
    const settings = entry.Settings ?? {};
    const explorer = typeof settings.ExplorerBaseURL === 'string' && settings.ExplorerBaseURL.trim() ? settings.ExplorerBaseURL.trim() : env.MJ_EXPLORER_BASE_URL?.trim() || null;
    const allowed = settings.AllowedAgentIDs;
    return {
        RootPath: entry.RootPath?.trim() || DEFAULT_TEAMS_ROOT_PATH,
        ExplorerBaseURL: explorer,
        AllowedAgentIDs: isStringArray(allowed) ? [...allowed] : undefined,
    };
}

/** Narrows a value read from the server extension settings. */
function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The host of a URL as the app's valid domain list. Empty when there is no valid URL. */
export function ValidDomainsFromURL(url: string | null): string[] {
    if (!url) {
        return [];
    }
    try {
        return [new URL(url).host];
    } catch {
        return [];
    }
}

/** The route of a bot under MJAPI's base path: the root path, plus `/<path>` for an agent bot. */
export function BotEndpointSubpath(rootPath: string, botPath: string | null): string {
    const root = rootPath.replace(/\/+$/, '');
    return botPath ? `${root}/${botPath}` : root;
}

/** True when the user has the entity permission on `MJ: Messaging Bots`. */
export function HasMessagingBotsAccess(provider: IMetadataProvider | undefined, user: UserInfo | undefined, access: MessagingBotsAccess): boolean {
    const permissions = user ? provider?.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(user) : undefined;
    if (!permissions) {
        return false;
    }
    switch (access) {
        case 'read':
            return permissions.CanRead;
        case 'create':
            return permissions.CanCreate;
        case 'update':
            return permissions.CanUpdate;
        case 'createOrUpdate':
            return permissions.CanCreate || permissions.CanUpdate;
        case 'delete':
            return permissions.CanDelete;
    }
}

/**
 * Asks Microsoft for a Bot Framework token with the login. Returns Microsoft's first error line
 * when the login fails. The result never holds the secret.
 */
export async function CheckMicrosoftLogin(login: BotLoginToCheck, fetchFn: typeof fetch = fetch): Promise<MessagingBotsCheckLoginOutput> {
    if (!IsGuid(login.AppID)) {
        return { Success: false, Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' };
    }
    if (!IsValidBotTenant(login.TenantID)) {
        return { Success: false, Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant bot.' };
    }
    const url = `https://login.microsoftonline.com/${encodeURIComponent(login.TenantID.trim())}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: login.AppID.trim(),
        client_secret: login.Secret,
        scope: BOT_FRAMEWORK_SCOPE,
    });
    try {
        const response = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: AbortSignal.timeout(LOGIN_CHECK_TIMEOUT_MS),
        });
        if (response.ok) {
            return { Success: true, Message: 'Microsoft accepted the App ID, tenant ID and client secret.' };
        }
        return { Success: false, Message: await microsoftErrorText(response) };
    } catch (error) {
        return { Success: false, Message: `Could not reach Microsoft: ${error instanceof Error ? error.message : String(error)}` };
    }
}

async function microsoftErrorText(response: Response): Promise<string> {
    const parsed: { error?: string; error_description?: string } | null = await response.json().catch(() => null);
    const firstLine = parsed?.error_description?.split(/\r?\n/)[0]?.trim();
    return firstLine || parsed?.error || `Microsoft returned HTTP ${response.status}.`;
}
```

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/MJServer && pnpm vitest run src/__tests__/messaging-bot-operation-helpers.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing operation tests**

Create `packages/MJServer/src/__tests__/MessagingBotOperations.test.ts`:
```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    extensions: [] as Array<Record<string, unknown>>,
    bots: [] as Array<{ ID: string; Platform: string; AgentID: string | null; AppID: string; Path: string | null; CredentialID: string }>,
    agents: [] as Array<{ ID: string; Name: string; Status: string; InvocationMode: string }>,
    publisher: null as Record<string, string> | null,
}));

vi.mock('../config.js', () => ({ configInfo: { get serverExtensions() { return state.extensions; } } }));
vi.mock('../apiRoot.js', () => ({ ApiRoute: (subpath: string) => `https://api.example.org/api${subpath}` }));
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: { Instance: { Config: vi.fn(async () => undefined), get Agents() { return state.agents; } } },
    AIAgentPermissionHelper: { IsDirectlyDiscoverable: (agent: { InvocationMode: string }) => agent.InvocationMode !== 'Sub-Agent' },
}));
vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: { Instance: { Config: vi.fn(async () => undefined), GetCredentialTypeByName: vi.fn(() => ({ ID: 'TYPE-1' })) } },
}));
vi.mock('@memberjunction/teams-app-manifest', () => ({
    BuildMessagingBotAppPackage: vi.fn(async () => ({ FileName: 'sage-1.0.4.zip', Zip: Buffer.from('zip'), Manifest: { version: '1.0.4' } })),
}));
vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingBotEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get Bots() { return state.bots; },
            get TeamsPublisherDetails() { return state.publisher; },
        },
    },
    SaveMessagingBotWithCredential: vi.fn(async (write: { BotID: string | null; Path: string | null }) => ({ ID: write.BotID ?? 'NEW-BOT-ID', Path: write.Path })),
    DeleteMessagingBotWithCredential: vi.fn(async () => undefined),
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DeleteMessagingBotWithCredential, MessagingBotWriteError, SaveMessagingBotWithCredential, type MessagingBotsSaveInput } from '@memberjunction/core-entities';
import { BuildMessagingBotAppPackage } from '@memberjunction/teams-app-manifest';
import {
    MessagingBotsBuildAppPackageServerOperation,
    MessagingBotsCheckLoginServerOperation,
    MessagingBotsDeleteServerOperation,
    MessagingBotsGetSetupInfoServerOperation,
    MessagingBotsSaveServerOperation,
} from '../operations/MessagingBotOperations.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_APP_ID = '99999999-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const OTHER_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000002';
const user = { ID: 'user-1' } as unknown as UserInfo;
const FULL = { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true };
const READ_ONLY = { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };
const TEAMS = { DriverClass: 'TeamsMessagingExtension', RootPath: '/webhook/teams', Settings: { ExplorerBaseURL: 'https://mj.example.org' } };

function provider(permissions = FULL, entities: Record<string, unknown> = {}) {
    return {
        EntityByName: vi.fn(() => ({ GetUserPermisions: () => permissions })),
        GetEntityObject: vi.fn(async (name: string) => entities[name]),
    } as unknown as IMetadataProvider;
}

function context(permissions = FULL, entities: Record<string, unknown> = {}) {
    return { provider: provider(permissions, entities), user, emitProgress: vi.fn() };
}

function saveInput(overrides: Partial<MessagingBotsSaveInput> = {}): MessagingBotsSaveInput {
    return { BotID: null, AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'the-secret', AppSettings: null, ...overrides };
}

beforeEach(() => {
    vi.clearAllMocks();
    state.extensions = [TEAMS];
    state.bots = [];
    state.agents = [
        { ID: SAGE_ID, Name: 'Sage', Status: 'Active', InvocationMode: 'Any' },
        { ID: OTHER_AGENT_ID, Name: 'Helper', Status: 'Active', InvocationMode: 'Sub-Agent' },
    ];
    state.publisher = null;
});

describe('MessagingBots.GetSetupInfo', () => {
    it('builds the endpoint URL with the API base path and names the missing publisher fields', async () => {
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output).toEqual({
            TeamsEnabled: true,
            EndpointBaseURL: 'https://api.example.org/api/webhook/teams',
            PublisherDetails: null,
            MissingPublisherFields: ['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL'],
        });
    });

    it('reports Teams off when the extension is not set up', async () => {
        state.extensions = [];
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output).toMatchObject({ TeamsEnabled: false, EndpointBaseURL: null });
    });

    it('refuses a caller without read permission', async () => {
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context({ ...READ_ONLY, CanRead: false }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Save', () => {
    it('saves a new agent bot with a path made from the agent name', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());

        expect(result.Output).toEqual({
            Success: true, Errors: [], BotID: 'NEW-BOT-ID', Path: 'sage', EndpointURL: 'https://api.example.org/api/webhook/teams/sage',
        });
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(
            expect.objectContaining({ Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, Path: 'sage', CredentialTypeID: 'TYPE-1' }),
            expect.anything(),
            user,
        );
    });

    it('adds -2 when the path is taken', async () => {
        state.bots = [{ ID: 'B9', Platform: 'Teams', AgentID: OTHER_AGENT_ID, AppID: OTHER_APP_ID, Path: 'sage', CredentialID: 'C9' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(result.Output?.Path).toBe('sage-2');
    });

    it('keeps the path of an existing bot and passes an empty secret through', async () => {
        state.bots = [{ ID: 'B1', Platform: 'Teams', AgentID: SAGE_ID, AppID: APP_ID, Path: 'my-sage', CredentialID: 'C1' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ BotID: 'B1', ClientSecret: '' }), context());

        expect(result.Output?.Path).toBe('my-sage');
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(expect.objectContaining({ BotID: 'B1', ClientSecret: '', Path: 'my-sage' }), expect.anything(), user);
    });

    it('returns a message for each failed check and saves nothing', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AppID: 'abc', TenantID: 'contoso.com' }), context());

        expect(result.Output?.Success).toBe(false);
        expect(result.Output?.Errors.map((error) => error.Field)).toEqual(['AppID', 'TenantID']);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('refuses an agent that cannot be run directly', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AgentID: OTHER_AGENT_ID, Name: 'Helper' }), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'AgentID', Message: 'The agent cannot be run directly, so it cannot have its own app.' }]);
    });

    it('turns a store field error into a field message', async () => {
        vi.mocked(SaveMessagingBotWithCredential).mockRejectedValueOnce(new MessagingBotWriteError('TenantID', 'Enter the tenant ID.'));
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'TenantID', Message: 'Enter the tenant ID.' }]);
    });

    it('never returns the secret', async () => {
        const ok = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        const failed = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AppID: 'abc' }), context());
        expect(JSON.stringify([ok, failed])).not.toContain('the-secret');
    });

    it('refuses a new bot without create permission', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context({ ...READ_ONLY, CanUpdate: true }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.CheckLogin', () => {
    it('uses the stored tenant and secret of a bot when the input leaves them empty', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const bot = { AppID: APP_ID, CredentialID: 'C1', Load: vi.fn(async () => true) };
        const credential = { Values: JSON.stringify({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'stored-secret' }), Load: vi.fn(async () => true) };

        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer(
            { BotID: 'B1' },
            context(FULL, { 'MJ: Messaging Bots': bot, 'MJ: Credentials': credential }),
        );

        expect(result.Output?.Success).toBe(true);
        const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
        expect(body.get('client_secret')).toBe('stored-secret');
        expect(JSON.stringify(result)).not.toContain('stored-secret');
        vi.unstubAllGlobals();
    });
});

describe('MessagingBots.BuildAppPackage', () => {
    it('passes the Explorer host as the valid domain and returns the zip as base64', async () => {
        const result = await new MessagingBotsBuildAppPackageServerOperation().ExecuteServer({ BotID: 'B1' }, context());

        expect(result.Output).toEqual({ FileName: 'sage-1.0.4.zip', ZipBase64: Buffer.from('zip').toString('base64'), AppVersion: '1.0.4' });
        expect(BuildMessagingBotAppPackage).toHaveBeenCalledWith('B1', user, expect.anything(), { ValidDomains: ['mj.example.org'], AllowedAgentIDs: undefined });
    });

    it('refuses a caller without update permission', async () => {
        const result = await new MessagingBotsBuildAppPackageServerOperation().ExecuteServer({ BotID: 'B1' }, context(READ_ONLY));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Delete', () => {
    it('deletes the bot with its credential', async () => {
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'B1' }, context());
        expect(result.Output).toEqual({ Deleted: true });
        expect(DeleteMessagingBotWithCredential).toHaveBeenCalledWith('B1', expect.anything(), user);
    });

    it('returns Deleted false for an unknown bot', async () => {
        vi.mocked(DeleteMessagingBotWithCredential).mockRejectedValueOnce(new MessagingBotWriteError('BotID', 'The bot was not found.'));
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'nope' }, context());
        expect(result.Output).toEqual({ Deleted: false });
    });

    it('refuses a caller without delete permission', async () => {
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'B1' }, context(READ_ONLY));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});
```

- [ ] **Step 6: Run them and see them fail**

Run: `cd packages/MJServer && pnpm vitest run src/__tests__/MessagingBotOperations.test.ts`
Expected: FAIL, because `../operations/MessagingBotOperations.js` cannot be resolved.

- [ ] **Step 7: Write the operations**

Create `packages/MJServer/src/operations/MessagingBotOperations.ts`:
```ts
import { BaseRemotableOperation, type IMetadataProvider, type RemoteOpServerContext, type UserInfo } from '@memberjunction/core';
import {
  BOT_CREDENTIAL_TYPE,
  CheckMessagingBotInput,
  DeleteMessagingBotWithCredential,
  MakeBotPath,
  MESSAGING_BOTS_ENTITY,
  MessagingBotEngine,
  MessagingBotWriteError,
  MessagingBotsBuildAppPackageOperation,
  MessagingBotsCheckLoginOperation,
  MessagingBotsDeleteOperation,
  MessagingBotsGetSetupInfoOperation,
  MessagingBotsSaveOperation,
  MissingPublisherFields,
  SaveMessagingBotWithCredential,
  type MJCredentialEntity,
  type MJMessagingBotEntityExtended,
  type MessagingBotsBuildAppPackageInput,
  type MessagingBotsBuildAppPackageOutput,
  type MessagingBotsCheckLoginInput,
  type MessagingBotsCheckLoginOutput,
  type MessagingBotsDeleteInput,
  type MessagingBotsDeleteOutput,
  type MessagingBotsGetSetupInfoInput,
  type MessagingBotsGetSetupInfoOutput,
  type MessagingBotsSaveInput,
  type MessagingBotsSaveOutput,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { CredentialEngine } from '@memberjunction/credentials';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BuildMessagingBotAppPackage } from '@memberjunction/teams-app-manifest';
import { ApiRoute } from '../apiRoot.js';
import { configInfo } from '../config.js';
import {
  BotEndpointSubpath,
  CheckMicrosoftLogin,
  FindTeamsExtension,
  HasMessagingBotsAccess,
  ValidDomainsFromURL,
  type BotLoginToCheck,
  type TeamsExtensionInfo,
} from './messaging-bot-operation-helpers.js';

export const MESSAGING_BOTS_GET_SETUP_INFO_KEY = 'MessagingBots.GetSetupInfo';
export const MESSAGING_BOTS_CHECK_LOGIN_KEY = 'MessagingBots.CheckLogin';
export const MESSAGING_BOTS_SAVE_KEY = 'MessagingBots.Save';
export const MESSAGING_BOTS_BUILD_APP_PACKAGE_KEY = 'MessagingBots.BuildAppPackage';
export const MESSAGING_BOTS_DELETE_KEY = 'MessagingBots.Delete';

const CREDENTIALS_ENTITY = 'MJ: Credentials';

/** The Teams extension of this server, or null when it is off. */
function teamsExtension(): TeamsExtensionInfo | null {
  return FindTeamsExtension(configInfo.serverExtensions ?? [], process.env);
}

/** The public messaging endpoint of a bot, or null when Teams is off. */
function endpointURL(teams: TeamsExtensionInfo | null, botPath: string | null): string | null {
  return teams ? ApiRoute(BotEndpointSubpath(teams.RootPath, botPath), { absolute: true }) : null;
}

/** Returns whether Teams is on, the main bot endpoint URL and the publisher details. Needs read permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_GET_SETUP_INFO_KEY)
export class MessagingBotsGetSetupInfoServerOperation extends MessagingBotsGetSetupInfoOperation {
  protected override async Authorize(_input: MessagingBotsGetSetupInfoInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'read');
  }

  protected override async InternalExecute(
    _input: MessagingBotsGetSetupInfoInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsGetSetupInfoOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    const teams = teamsExtension();
    const details = MessagingBotEngine.Instance.TeamsPublisherDetails;
    return {
      TeamsEnabled: teams !== null,
      EndpointBaseURL: endpointURL(teams, null),
      PublisherDetails: details,
      MissingPublisherFields: MissingPublisherFields(details),
    };
  }
}

/** Checks a bot login against Microsoft. Needs create or update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_CHECK_LOGIN_KEY)
export class MessagingBotsCheckLoginServerOperation extends MessagingBotsCheckLoginOperation {
  protected override async Authorize(_input: MessagingBotsCheckLoginInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'createOrUpdate');
  }

  protected override async InternalExecute(
    input: MessagingBotsCheckLoginInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsCheckLoginOutput> {
    const login = await loginToCheck(input, provider, user);
    return typeof login === 'string' ? { Success: false, Message: login } : CheckMicrosoftLogin(login);
  }
}

/** The login to check: the input values, with the bot's stored values for empty ones. A string is a problem to show. */
async function loginToCheck(input: MessagingBotsCheckLoginInput, provider: IMetadataProvider, user: UserInfo): Promise<BotLoginToCheck | string> {
  let stored: { AppID?: string; TenantID?: string; Secret?: string } = {};
  if (input.BotID) {
    const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, user);
    if (!(await bot.Load(input.BotID))) {
      return 'The bot was not found.';
    }
    const credential = await provider.GetEntityObject<MJCredentialEntity>(CREDENTIALS_ENTITY, user);
    const values = (await credential.Load(bot.CredentialID)) ? parseCredentialValues(credential.Values) : {};
    stored = { AppID: bot.AppID, TenantID: values.tenantId, Secret: values.clientSecret };
  }
  const login = {
    AppID: input.AppID?.trim() || stored.AppID || '',
    TenantID: input.TenantID?.trim() || stored.TenantID || '',
    Secret: input.ClientSecret || stored.Secret || '',
  };
  return login.AppID && login.TenantID && login.Secret ? login : 'Enter the App ID, tenant ID and client secret.';
}

function parseCredentialValues(values: string | null): { tenantId?: string; clientSecret?: string } {
  if (!values) {
    return {};
  }
  try {
    const parsed: { tenantId?: string; clientSecret?: string } | null = JSON.parse(values);
    return parsed ?? {};
  } catch {
    return {};
  }
}

/** Checks and saves a bot and its credential, as the caller. Needs create (new bot) or update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_SAVE_KEY)
export class MessagingBotsSaveServerOperation extends MessagingBotsSaveOperation {
  protected override async Authorize(input: MessagingBotsSaveInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, input.BotID ? 'update' : 'create');
  }

  protected override async InternalExecute(input: MessagingBotsSaveInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsSaveOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    await AIEngineBase.Instance.Config(false, user, provider);
    await CredentialEngine.Instance.Config(false, user, provider);
    const bots = MessagingBotEngine.Instance.Bots;
    const agent = input.AgentID ? AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, input.AgentID)) : undefined;
    const errors = CheckMessagingBotInput(input, { Bots: bots, Platform: 'Teams', AgentProblem: agentProblem(input.AgentID, agent) });
    if (errors.length > 0) {
      return failed(errors);
    }
    const existing = input.BotID ? bots.find((bot) => UUIDsEqual(bot.ID, input.BotID)) : undefined;
    const takenPaths = bots.filter((bot) => bot.Platform === 'Teams' && bot.Path).map((bot) => bot.Path ?? '');
    const path = existing ? existing.Path : agent ? MakeBotPath(agent.Name ?? '', takenPaths) : null;
    const credentialType = CredentialEngine.Instance.GetCredentialTypeByName(BOT_CREDENTIAL_TYPE);
    if (!credentialType) {
      throw new Error(`The credential type "${BOT_CREDENTIAL_TYPE}" was not found.`);
    }
    try {
      const bot = await SaveMessagingBotWithCredential(
        {
          BotID: input.BotID || null,
          Platform: 'Teams',
          Name: input.Name.trim(),
          AgentID: input.AgentID || null,
          Path: path,
          AppID: input.AppID.trim(),
          TenantID: input.TenantID ?? null,
          ClientSecret: input.ClientSecret ?? null,
          AppSettings: input.AppSettings ?? null,
          CredentialTypeID: credentialType.ID,
        },
        provider,
        user,
      );
      return { Success: true, Errors: [], BotID: bot.ID, Path: bot.Path, EndpointURL: endpointURL(teamsExtension(), bot.Path) };
    } catch (error) {
      if (error instanceof MessagingBotWriteError) {
        return failed([{ Field: error.Field, Message: error.message }]);
      }
      throw error;
    }
  }
}

function agentProblem(agentID: string | null | undefined, agent: { Status: string; Name: string | null } | undefined): string | null {
  if (!agentID) {
    return null;
  }
  if (!agent) {
    return 'The agent was not found.';
  }
  if (agent.Status !== 'Active') {
    return 'The agent is not active.';
  }
  return AIAgentPermissionHelper.IsDirectlyDiscoverable(agent) ? null : 'The agent cannot be run directly, so it cannot have its own app.';
}

function failed(errors: MessagingBotsSaveOutput['Errors']): MessagingBotsSaveOutput {
  return { Success: false, Errors: errors, BotID: null, Path: null, EndpointURL: null };
}

/** Builds a bot's Teams app package and saves its new version. Needs update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_BUILD_APP_PACKAGE_KEY)
export class MessagingBotsBuildAppPackageServerOperation extends MessagingBotsBuildAppPackageOperation {
  protected override async Authorize(_input: MessagingBotsBuildAppPackageInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'update');
  }

  protected override async InternalExecute(
    input: MessagingBotsBuildAppPackageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsBuildAppPackageOutput> {
    const teams = teamsExtension();
    const content = await BuildMessagingBotAppPackage(input.BotID, user, provider, {
      ValidDomains: ValidDomainsFromURL(teams?.ExplorerBaseURL ?? null),
      AllowedAgentIDs: teams?.AllowedAgentIDs,
    });
    return { FileName: content.FileName, ZipBase64: content.Zip.toString('base64'), AppVersion: content.Manifest.version };
  }
}

/** Deletes a bot and its credential, as the caller. Needs delete permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_DELETE_KEY)
export class MessagingBotsDeleteServerOperation extends MessagingBotsDeleteOperation {
  protected override async Authorize(_input: MessagingBotsDeleteInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'delete');
  }

  protected override async InternalExecute(input: MessagingBotsDeleteInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsDeleteOutput> {
    try {
      await DeleteMessagingBotWithCredential(input.BotID, provider, user);
      return { Deleted: true };
    } catch (error) {
      if (error instanceof MessagingBotWriteError && error.Field === 'BotID') {
        return { Deleted: false };
      }
      throw error;
    }
  }
}

/** Prevents tree-shaking of the messaging bot operations. */
export function LoadMessagingBotOperations(): void {
  // registration happens through the decorators above
}
```
`AIAgentPermissionHelper.IsDirectlyDiscoverable` takes the agent fields it reads; `AIEngineBase.Instance.Agents` rows have them. If the TypeScript type of `agentProblem`'s `agent` parameter does not fit `IsDirectlyDiscoverable`, type the parameter as `MJAIAgentEntityExtended` (the type of `AIEngineBase.Instance.Agents` items).

In `packages/MJServer/src/index.ts`, next to the notification lines:
```ts
import { LoadMessagingBotOperations } from './operations/MessagingBotOperations.js';
LoadMessagingBotOperations();
```
Then check whether index.ts exports the operation modules: `grep -n "export \* from './operations" packages/MJServer/src/index.ts`. If it exports other operation files that way, add `export * from './operations/MessagingBotOperations.js';` too. Task 17 imports `LoadMessagingBotOperations` from `@memberjunction/server`, so it must be exported. If there are no such lines, add only that one.

In `packages/MJServer/package.json`, add `"@memberjunction/teams-app-manifest"` with the repo version. Check that `@memberjunction/ai-engine-base` and `@memberjunction/credentials` are already listed; add them if not. Run `pnpm install` at the root.

- [ ] **Step 8: Run them and see them pass**

Run: `cd packages/MJServer && pnpm vitest run src/__tests__/MessagingBotOperations.test.ts src/__tests__/messaging-bot-operation-helpers.test.ts`
Expected: PASS.

- [ ] **Step 9: Build, run the package tests and the guards**

```bash
cd packages/MJServer && pnpm run build; echo "EXIT=$?"; pnpm test 2>&1 | tail -5; cd ../..
npm run check:guards 2>&1 | tail -15
```
Expected: `EXIT=0`, all tests pass, and the guards pass. If the field-security guard (`fls-guard`) flags an entity value in an output, read the `mj-field-security` skill. The outputs here carry only IDs, paths, URLs and messages.

- [ ] **Step 10: Commit**

```bash
git add packages/MJServer/src/operations/messaging-bot-operation-helpers.ts packages/MJServer/src/operations/MessagingBotOperations.ts \
  packages/MJServer/src/index.ts packages/MJServer/src/__tests__/messaging-bot-operation-helpers.test.ts \
  packages/MJServer/src/__tests__/MessagingBotOperations.test.ts packages/MJServer/package.json pnpm-lock.yaml
git commit -m "feat(server): add the MessagingBots remote operations

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Stage `pnpm-lock.yaml` only if its diff is the new MJServer dependencies.

---
### Task 15: `@memberjunction/ng-messaging-bots` (the dialog, the list and the button)

**Files:**
- Create: `packages/Angular/Generic/messaging-bots/package.json`, `tsconfig.json`, `tsconfig.spec.json`, `vitest.config.ts`, `README.md`
- Create: `packages/Angular/Generic/messaging-bots/src/public-api.ts`
- Create: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.ts`
- Create: `packages/Angular/Generic/messaging-bots/src/lib/download-base64-file.ts`
- Create: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-dialog.component.ts`
- Create: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-list.component.ts`
- Create: `packages/Angular/Generic/messaging-bots/src/lib/publish-to-teams-button.component.ts`
- Test: `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.test.ts`

**Interfaces:**
- Consumes:
  - Tasks 2-3: `CheckMessagingBotInput`, `MakeBotPath`, `ReadPngImageSize`, `Base64ToBytes`, `TEAMS_APP_TEXT_LIMITS`, `TEAMS_COLOR_ICON_SIZE`, `MessagingBotEngine`, `MissingPublisherFields` and `ITeamsPublisherDetails`.
  - Task 13: the generated operation classes and types.
- Produces:
  - Pure helpers in `messaging-bot-form.ts`:
    - `NewBotForm(agent, defaultTenantID)` and `EditBotForm(bot)`;
    - `IconFromLogoURL(logoURL)`, `ToSaveInput(values)`, `CheckBotForm(values, bots)`, `EndpointPreview(baseURL, values, bots, agentName)` and `ErrorFor(errors, field)`.
  - `DownloadBase64File(fileName, base64, mimeType?)`.
  - Standalone components:
    - `<mj-messaging-bot-dialog [Visible] [AgentID] [BotID] (Saved) (Closed)>`;
    - `<mj-messaging-bot-list>`;
    - `<mj-publish-to-teams-button [AgentID]>`.

The components hold no logic beyond calling the helpers and the operations. The helpers get unit tests. Task 18's regression test covers the components in the browser.

- [ ] **Step 1: Make the package**

Create `packages/Angular/Generic/messaging-bots/package.json`. Use the version and the Angular versions of `packages/Angular/Generic/record-clone/package.json`:
```json
{
  "name": "@memberjunction/ng-messaging-bots",
  "version": "<same as record-clone>",
  "description": "MemberJunction: Teams bot setup for MJ agents: the publish dialog, the Chat Apps list and the Publish to Teams button",
  "main": "./dist/public-api.js",
  "typings": "./dist/public-api.d.ts",
  "files": ["/dist"],
  "scripts": {
    "test": "vitest run",
    "test:types": "tsc --noEmit -p tsconfig.spec.json",
    "build": "ngc",
    "test:watch": "vitest"
  },
  "keywords": ["memberjunction", "angular", "teams", "messaging-bots"],
  "author": "MemberJunction.com",
  "license": "BUSL-1.1",
  "devDependencies": {
    "@angular/compiler": "<same as record-clone>",
    "@angular/compiler-cli": "<same as record-clone>",
    "@memberjunction/ng-test-utils": "<same version>",
    "vitest": "<same as record-clone>"
  },
  "peerDependencies": {
    "@angular/common": "<same as record-clone>",
    "@angular/core": "<same as record-clone>",
    "@angular/forms": "<same as record-clone>"
  },
  "dependencies": {
    "@memberjunction/ai-engine-base": "<same version>",
    "@memberjunction/core": "<same version>",
    "@memberjunction/core-entities": "<same version>",
    "@memberjunction/global": "<same version>",
    "@memberjunction/ng-base-types": "<same version>",
    "@memberjunction/ng-ui-components": "<same version>",
    "tslib": "^2.8.1"
  },
  "sideEffects": false,
  "repository": { "type": "git", "url": "https://github.com/MemberJunction/MJ" },
  "mjUILayer": "widgets"
}
```
Copy `tsconfig.json` and `tsconfig.spec.json` from `packages/Angular/Generic/record-clone/` without changes. Create `vitest.config.ts`:
```ts
import { defineProject, mergeConfig } from 'vitest/config';
import domSharedConfig from '../../../../vitest.dom.shared';

export default mergeConfig(
  domSharedConfig,
  defineProject({
    test: {
      name: '@memberjunction/ng-messaging-bots',
    },
  })
);
```
Create `README.md`:
```markdown
# @memberjunction/ng-messaging-bots

Angular components that set up Microsoft Teams bots for MemberJunction agents.

- `<mj-messaging-bot-dialog>`: adds or edits a bot. It checks the Azure login, shows the messaging endpoint URL and downloads the Teams app package.
- `<mj-messaging-bot-list>`: lists the bots and edits the Teams publisher details.
- `<mj-publish-to-teams-button>`: opens the dialog for one agent, or downloads its app package when the agent already has a bot.

The components call the `MessagingBots.*` remote operations of MJAPI. They need the `TeamsMessagingExtension` entry in the MJAPI `mj.config.cjs`.
```
Run `pnpm install` at the repo root.

- [ ] **Step 2: Write the failing tests**

Create `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import type { MessagingBotRow } from '@memberjunction/core-entities';
import { CheckBotForm, EditBotForm, EndpointPreview, IconFromLogoURL, NewBotForm, ToSaveInput } from './messaging-bot-form';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const BASE = 'https://api.example.org/webhook/teams';

function pngBase64(size: number): string {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, size);
    new DataView(bytes.buffer).setUint32(20, size);
    return btoa(String.fromCharCode(...bytes));
}

const sage = { ID: SAGE_ID, Name: 'Sage', Description: 'Answers questions about your data. It also builds queries.', LogoURL: null };

describe('NewBotForm', () => {
    it('fills the Teams app fields from the agent and the tenant from the publisher details', () => {
        const form = NewBotForm(sage, TENANT_ID);
        expect(form).toMatchObject({
            BotID: null, AgentID: SAGE_ID, Name: 'Sage', TenantID: TENANT_ID, ClientSecret: '',
            ShortName: 'Sage', ShortDescription: 'Answers questions about your data.',
            FullDescription: 'Answers questions about your data. It also builds queries.', Scopes: ['personal', 'team'],
        });
    });
    it('leaves the main bot texts empty so the server defaults apply', () => {
        expect(NewBotForm(null, null)).toMatchObject({ AgentID: null, Name: 'MJ Bot', ShortName: '', ShortDescription: '', TenantID: '' });
    });
});

describe('IconFromLogoURL', () => {
    it('uses a 192x192 PNG data URL as the color icon', () => {
        expect(IconFromLogoURL(`data:image/png;base64,${pngBase64(192)}`)).toBe(pngBase64(192));
    });
    it('ignores other logos', () => {
        expect(IconFromLogoURL(`data:image/png;base64,${pngBase64(64)}`)).toBeNull();
        expect(IconFromLogoURL('https://example.org/logo.png')).toBeNull();
        expect(IconFromLogoURL(null)).toBeNull();
    });
});

describe('EditBotForm and ToSaveInput', () => {
    it('leaves the tenant and secret empty so the saved values are kept', () => {
        const form = EditBotForm({ ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, AppSettingsObject: { ShortName: 'Sage AI', Scopes: ['personal'] } });
        expect(form).toMatchObject({ BotID: 'B1', TenantID: '', ClientSecret: '', ShortName: 'Sage AI', Scopes: ['personal'] });
    });
    it('sends empty texts as null', () => {
        const input = ToSaveInput({ ...NewBotForm(null, null), AppID: ` ${APP_ID} `, TenantID: TENANT_ID, ClientSecret: 's' });
        expect(input.AppID).toBe(APP_ID);
        expect(input.AppSettings).toMatchObject({ ShortName: null, ShortDescription: null, FullDescription: null, Scopes: ['personal', 'team'] });
    });
});

describe('CheckBotForm', () => {
    it('reports the fields that fail the shared checks', () => {
        const errors = CheckBotForm({ ...NewBotForm(sage, null), AppID: 'abc', TenantID: TENANT_ID, ClientSecret: 's' }, []);
        expect(errors.map((error) => error.Field)).toEqual(['AppID']);
    });
});

describe('EndpointPreview', () => {
    const taken: MessagingBotRow[] = [{ ID: 'B9', Platform: 'Teams', AgentID: 'AAAAAAAA-0000-0000-0000-000000000009', AppID: APP_ID, Path: 'sage' }];

    it('shows the path a new agent bot will get', () => {
        expect(EndpointPreview(BASE, NewBotForm(sage, null), [], 'Sage')).toBe(`${BASE}/sage`);
        expect(EndpointPreview(BASE, NewBotForm(sage, null), taken, 'Sage')).toBe(`${BASE}/sage-2`);
    });
    it('shows the saved path of an existing bot and the base URL of the main bot', () => {
        const existing: MessagingBotRow = { ID: 'B1', Platform: 'Teams', AgentID: SAGE_ID, AppID: APP_ID, Path: 'my-sage' };
        expect(EndpointPreview(BASE, { ...NewBotForm(sage, null), BotID: 'B1' }, [existing], 'Sage')).toBe(`${BASE}/my-sage`);
        expect(EndpointPreview(BASE, NewBotForm(null, null), [], null)).toBe(BASE);
    });
    it('returns null when Teams is off', () => {
        expect(EndpointPreview(null, NewBotForm(sage, null), [], 'Sage')).toBeNull();
    });
});
```

- [ ] **Step 3: Run them and see them fail**

Run: `cd packages/Angular/Generic/messaging-bots && pnpm vitest run src/lib/messaging-bot-form.test.ts`
Expected: FAIL, because `./messaging-bot-form` cannot be resolved.

- [ ] **Step 4: Write the form helpers**

Create `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-form.ts`:
```ts
import {
    Base64ToBytes,
    CheckMessagingBotInput,
    MakeBotPath,
    ReadPngImageSize,
    TEAMS_APP_TEXT_LIMITS,
    TEAMS_COLOR_ICON_SIZE,
    type MessagingBotAppSettings,
    type MessagingBotFieldError,
    type MessagingBotRow,
    type MessagingBotsSaveInput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/** Places where people can use a Teams app. */
export type TeamsAppScope = 'personal' | 'team' | 'groupChat';

/** The values of the publish dialog. */
export interface MessagingBotFormValues {
    BotID: string | null;
    AgentID: string | null;
    Name: string;
    AppID: string;
    /** Empty on an edit keeps the saved tenant. */
    TenantID: string;
    /** Empty on an edit keeps the saved secret. */
    ClientSecret: string;
    ShortName: string;
    ShortDescription: string;
    FullDescription: string;
    ColorIconPngBase64: string | null;
    Scopes: TeamsAppScope[];
}

/** The agent fields the dialog uses. */
export interface FormAgent {
    ID: string;
    Name: string | null;
    Description: string | null;
    LogoURL: string | null;
}

/** The bot fields the dialog uses. */
export interface FormBot {
    ID: string;
    AgentID: string | null;
    Name: string;
    AppID: string;
    AppSettingsObject: MessagingBotAppSettings | null;
}

/** Scopes of a new app: 1:1 chat and teams. */
export const DEFAULT_FORM_SCOPES: readonly TeamsAppScope[] = ['personal', 'team'];

/** Name of a new main bot. */
export const DEFAULT_MAIN_BOT_NAME = 'MJ Bot';

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/** The values of a new bot. An agent bot gets its texts and icon from the agent; the main bot leaves them to the server defaults. */
export function NewBotForm(agent: FormAgent | null, defaultTenantID: string | null | undefined): MessagingBotFormValues {
    const description = (agent?.Description ?? '').replace(/\s+/g, ' ').trim();
    const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? '';
    const name = agent?.Name ?? DEFAULT_MAIN_BOT_NAME;
    return {
        BotID: null,
        AgentID: agent?.ID ?? null,
        Name: name,
        AppID: '',
        TenantID: defaultTenantID ?? '',
        ClientSecret: '',
        ShortName: agent ? name.slice(0, TEAMS_APP_TEXT_LIMITS.ShortName) : '',
        ShortDescription: agent ? firstSentence.slice(0, TEAMS_APP_TEXT_LIMITS.ShortDescription) : '',
        FullDescription: agent ? description.slice(0, TEAMS_APP_TEXT_LIMITS.FullDescription) : '',
        ColorIconPngBase64: agent ? IconFromLogoURL(agent.LogoURL) : null,
        Scopes: [...DEFAULT_FORM_SCOPES],
    };
}

/** The values of an existing bot. The tenant and secret stay empty, so the saved values are kept. */
export function EditBotForm(bot: FormBot): MessagingBotFormValues {
    const settings = bot.AppSettingsObject ?? {};
    return {
        BotID: bot.ID,
        AgentID: bot.AgentID,
        Name: bot.Name,
        AppID: bot.AppID,
        TenantID: '',
        ClientSecret: '',
        ShortName: settings.ShortName ?? '',
        ShortDescription: settings.ShortDescription ?? '',
        FullDescription: settings.FullDescription ?? '',
        ColorIconPngBase64: settings.ColorIconPngBase64 ?? null,
        Scopes: settings.Scopes?.length ? [...settings.Scopes] : [...DEFAULT_FORM_SCOPES],
    };
}

/** The base64 of an agent logo that is a 192×192 PNG data URL, else null. The browser never fetches a URL for this. */
export function IconFromLogoURL(logoURL: string | null): string | null {
    if (!logoURL?.startsWith(PNG_DATA_URL_PREFIX)) {
        return null;
    }
    const base64 = logoURL.slice(PNG_DATA_URL_PREFIX.length);
    const bytes = Base64ToBytes(base64);
    const size = bytes ? ReadPngImageSize(bytes) : null;
    return size?.Width === TEAMS_COLOR_ICON_SIZE && size.Height === TEAMS_COLOR_ICON_SIZE ? base64 : null;
}

/** The `MessagingBots.Save` input. Empty texts become null, so the server defaults apply. */
export function ToSaveInput(values: MessagingBotFormValues): MessagingBotsSaveInput {
    return {
        BotID: values.BotID,
        AgentID: values.AgentID,
        Name: values.Name.trim(),
        AppID: values.AppID.trim(),
        TenantID: values.TenantID.trim(),
        ClientSecret: values.ClientSecret,
        AppSettings: {
            ShortName: values.ShortName.trim() || null,
            ShortDescription: values.ShortDescription.trim() || null,
            FullDescription: values.FullDescription.trim() || null,
            ColorIconPngBase64: values.ColorIconPngBase64,
            Scopes: [...values.Scopes],
        },
    };
}

/** The shared save checks, run in the browser before the save. The server runs them again. */
export function CheckBotForm(values: MessagingBotFormValues, bots: readonly MessagingBotRow[]): MessagingBotFieldError[] {
    return CheckMessagingBotInput(ToSaveInput(values), { Bots: bots, Platform: 'Teams', AgentProblem: null });
}

/** The messaging endpoint the bot has or will get. Null when Teams is off in the server. */
export function EndpointPreview(
    baseURL: string | null,
    values: MessagingBotFormValues,
    bots: readonly MessagingBotRow[],
    agentName: string | null,
): string | null {
    if (!baseURL) {
        return null;
    }
    const existing = values.BotID ? bots.find((bot) => UUIDsEqual(bot.ID, values.BotID)) : undefined;
    const taken = bots.filter((bot) => bot.Platform === 'Teams' && bot.Path).map((bot) => bot.Path ?? '');
    const path = existing ? existing.Path : values.AgentID ? MakeBotPath(agentName ?? values.Name, taken) : null;
    return path ? `${baseURL.replace(/\/+$/, '')}/${path}` : baseURL;
}

/** The message for one field, or null. */
export function ErrorFor(errors: readonly MessagingBotFieldError[], field: string): string | null {
    return errors.find((error) => error.Field === field)?.Message ?? null;
}
```

- [ ] **Step 5: Run them and see them pass**

Run: `cd packages/Angular/Generic/messaging-bots && pnpm vitest run src/lib/messaging-bot-form.test.ts`
Expected: PASS.

- [ ] **Step 6: Write the download helper**

Create `packages/Angular/Generic/messaging-bots/src/lib/download-base64-file.ts`:
```ts
/** Saves base64 data as a file through the browser's download. */
export function DownloadBase64File(fileName: string, base64: string, mimeType = 'application/zip'): void {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    // The download starts from the click; the URL is released after the current task.
    setTimeout(() => URL.revokeObjectURL(url));
}
```

- [ ] **Step 7: Write the dialog**

Create `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-dialog.component.ts`:
```ts
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsCheckLoginOperation,
    MessagingBotsGetSetupInfoOperation,
    MessagingBotsSaveOperation,
    ReadPngImageSize,
    TEAMS_COLOR_ICON_SIZE,
    type MessagingBotFieldError,
    type MessagingBotsCheckLoginOutput,
    type MessagingBotsGetSetupInfoOutput,
    type MessagingBotsSaveOutput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import { DownloadBase64File } from './download-base64-file';
import { CheckBotForm, EditBotForm, EndpointPreview, ErrorFor, NewBotForm, ToSaveInput, type MessagingBotFormValues, type TeamsAppScope } from './messaging-bot-form';

interface ScopeOption {
    Value: TeamsAppScope;
    Label: string;
}

/**
 * Adds or edits a Teams bot. With `BotID` it edits that bot; with only `AgentID` it adds the agent's
 * bot; with neither it adds the main bot. After a save it shows the endpoint URL and downloads the app package.
 */
@Component({
    selector: 'mj-messaging-bot-dialog',
    standalone: true,
    imports: [FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-dialog [Visible]="Visible" [Title]="Title" [Width]="640" (Close)="Close()">
      @if (Busy && !SetupInfo) {
        <p class="mb-muted">Loading…</p>
      }
      @if (SetupInfo && !SetupInfo.TeamsEnabled) {
        <div class="mb-warning">Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs first.</div>
      }
      @if (SetupInfo && SetupInfo.MissingPublisherFields.length > 0) {
        <div class="mb-warning">The Teams publisher details are not set, so the app package cannot be built yet. Set them in Communication &gt; Chat Apps.</div>
      }
      @if (Message) {
        <div class="mb-error">{{ Message }}</div>
      }

      <h4>From Azure</h4>
      <label class="mb-field">Name
        <input type="text" name="Name" [(ngModel)]="Values.Name" />
        @if (FieldError('Name'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Microsoft App ID
        <input type="text" name="AppID" [(ngModel)]="Values.AppID" placeholder="00000000-0000-0000-0000-000000000000" />
        @if (FieldError('AppID'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Tenant ID
        <input type="text" name="TenantID" [(ngModel)]="Values.TenantID"
          [placeholder]="Values.BotID ? 'Leave empty to keep the saved tenant' : 'Tenant GUID, or botframework.com'" />
        @if (FieldError('TenantID'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Client secret
        <input type="password" name="ClientSecret" autocomplete="new-password" [(ngModel)]="Values.ClientSecret"
          [placeholder]="Values.BotID ? 'Leave empty to keep the saved secret' : ''" />
        @if (FieldError('ClientSecret'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <div class="mb-row">
        <button mjButton variant="secondary" size="sm" (click)="Check()" [disabled]="Busy">Check</button>
        @if (CheckResult) {
          <span [class.mb-ok]="CheckResult.Success" [class.mb-error-text]="!CheckResult.Success">{{ CheckResult.Message }}</span>
        }
      </div>

      <h4>Endpoint URL</h4>
      <div class="mb-row">
        <code class="mb-endpoint">{{ EndpointURL ?? 'Teams is not set up in this server' }}</code>
        <button mjButton variant="secondary" size="sm" (click)="CopyEndpoint()" [disabled]="!EndpointURL">Copy</button>
      </div>
      <p class="mb-muted">Paste this URL in the messaging endpoint of the Azure Bot.</p>

      <h4>Teams app</h4>
      <label class="mb-field">Short name
        <input type="text" name="ShortName" [(ngModel)]="Values.ShortName" />
        @if (FieldError('AppSettings.ShortName'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Short description
        <input type="text" name="ShortDescription" [(ngModel)]="Values.ShortDescription" />
        @if (FieldError('AppSettings.ShortDescription'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Full description
        <textarea name="FullDescription" rows="4" [(ngModel)]="Values.FullDescription"></textarea>
        @if (FieldError('AppSettings.FullDescription'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <div class="mb-field">Color icon (192×192 PNG)
        <div class="mb-row">
          @if (Values.ColorIconPngBase64) {
            <img class="mb-icon" [src]="'data:image/png;base64,' + Values.ColorIconPngBase64" alt="Color icon" />
          } @else {
            <span class="mb-muted">The MemberJunction icon</span>
          }
          <input type="file" accept="image/png" (change)="OnIconSelected($event)" />
        </div>
        @if (FieldError('AppSettings.ColorIconPngBase64'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </div>
      <div class="mb-field">Where people can use the app
        @for (scope of ScopeOptions; track scope.Value) {
          <label class="mb-check">
            <input type="checkbox" [checked]="Values.Scopes.includes(scope.Value)" (change)="ToggleScope(scope.Value, $event)" />
            {{ scope.Label }}
          </label>
        }
        @if (FieldError('AppSettings.Scopes'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </div>

      <mj-dialog-actions>
        @if (SaveResult) {
          <button mjButton variant="primary" (click)="DownloadPackage()" [disabled]="Busy || !CanBuildPackage">Download app package</button>
          <button mjButton variant="secondary" (click)="Close()">Close</button>
        } @else {
          <button mjButton variant="primary" (click)="Save()" [disabled]="Busy">{{ Values.BotID ? 'Save' : 'Publish' }}</button>
          <button mjButton variant="secondary" (click)="Close()">Cancel</button>
        }
      </mj-dialog-actions>
    </mj-dialog>
    `,
    styles: [`
      h4 { margin: var(--mj-space-4) 0 var(--mj-space-2); }
      .mb-field { display: flex; flex-direction: column; gap: var(--mj-space-1); margin-bottom: var(--mj-space-3); }
      .mb-field input[type=text], .mb-field input[type=password], .mb-field textarea {
        padding: var(--mj-space-2); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-sm); background: var(--mj-bg-surface);
      }
      .mb-row { display: flex; align-items: center; gap: var(--mj-space-2); flex-wrap: wrap; }
      .mb-check { display: flex; align-items: center; gap: var(--mj-space-2); }
      .mb-endpoint { padding: var(--mj-space-2); background: var(--mj-bg-surface-sunken); border-radius: var(--mj-radius-sm); word-break: break-all; }
      .mb-icon { width: 48px; height: 48px; border-radius: var(--mj-radius-sm); }
      .mb-muted { color: var(--mj-text-muted); }
      .mb-ok { color: var(--mj-status-success); }
      .mb-error-text, .mb-field-error { color: var(--mj-status-error); }
      .mb-warning, .mb-error { padding: var(--mj-space-2) var(--mj-space-3); border-radius: var(--mj-radius-sm); margin-bottom: var(--mj-space-3); }
      .mb-warning { border: 1px solid var(--mj-status-warning); }
      .mb-error { border: 1px solid var(--mj-status-error); }
    `],
})
export class MessagingBotDialogComponent extends BaseAngularComponent implements OnChanges {
    @Input() Visible = false;
    /** Agent of a new agent bot. Empty, with no `BotID`, adds the main bot. */
    @Input() AgentID: string | null = null;
    /** Bot to edit. */
    @Input() BotID: string | null = null;
    @Output() Saved = new EventEmitter<MessagingBotsSaveOutput>();
    @Output() Closed = new EventEmitter<void>();

    public Values: MessagingBotFormValues = NewBotForm(null, null);
    public Errors: MessagingBotFieldError[] = [];
    public SetupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    public AgentName: string | null = null;
    public CheckResult: MessagingBotsCheckLoginOutput | null = null;
    public SaveResult: MessagingBotsSaveOutput | null = null;
    public Busy = false;
    public Message: string | null = null;
    public readonly ScopeOptions: ScopeOption[] = [
        { Value: 'personal', Label: '1:1 chat' },
        { Value: 'team', Label: 'Teams and channels' },
        { Value: 'groupChat', Label: 'Group chats' },
    ];

    private readonly cdr = inject(ChangeDetectorRef);

    public async ngOnChanges(changes: SimpleChanges): Promise<void> {
        if (changes['Visible'] && this.Visible) {
            await this.load();
        }
    }

    public get Title(): string {
        if (this.Values.BotID) {
            return `Edit ${this.Values.Name}`;
        }
        return this.Values.AgentID ? `Publish ${this.AgentName ?? 'the agent'} to Teams` : 'Add the main Teams bot';
    }

    public get EndpointURL(): string | null {
        return this.SaveResult?.EndpointURL ?? EndpointPreview(this.SetupInfo?.EndpointBaseURL ?? null, this.Values, MessagingBotEngine.Instance.Bots, this.AgentName);
    }

    public get CanBuildPackage(): boolean {
        return (this.SetupInfo?.MissingPublisherFields.length ?? 1) === 0;
    }

    public FieldError(field: string): string | null {
        return ErrorFor(this.Errors, field);
    }

    public ToggleScope(scope: TeamsAppScope, event: Event): void {
        const on = (event.target as HTMLInputElement).checked;
        this.Values.Scopes = on ? [...this.Values.Scopes.filter((value) => value !== scope), scope] : this.Values.Scopes.filter((value) => value !== scope);
    }

    public async OnIconSelected(event: Event): Promise<void> {
        const file = (event.target as HTMLInputElement).files?.[0];
        if (!file) {
            return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const size = ReadPngImageSize(bytes);
        if (size?.Width !== TEAMS_COLOR_ICON_SIZE || size.Height !== TEAMS_COLOR_ICON_SIZE) {
            this.Errors = [...this.Errors.filter((error) => error.Field !== 'AppSettings.ColorIconPngBase64'),
                { Field: 'AppSettings.ColorIconPngBase64', Message: `The color icon must be a ${TEAMS_COLOR_ICON_SIZE}×${TEAMS_COLOR_ICON_SIZE} PNG.` }];
        } else {
            this.Values.ColorIconPngBase64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
            this.Errors = this.Errors.filter((error) => error.Field !== 'AppSettings.ColorIconPngBase64');
        }
        this.cdr.markForCheck();
    }

    public async Check(): Promise<void> {
        await this.run(async () => {
            const result = await new MessagingBotsCheckLoginOperation().Execute(
                { BotID: this.Values.BotID, AppID: this.Values.AppID, TenantID: this.Values.TenantID, ClientSecret: this.Values.ClientSecret },
                { provider: this.ProviderToUse },
            );
            this.CheckResult = result.Success && result.Output ? result.Output : { Success: false, Message: result.ErrorMessage ?? 'The check failed.' };
        });
    }

    public async Save(): Promise<void> {
        this.Errors = CheckBotForm(this.Values, MessagingBotEngine.Instance.Bots);
        if (this.Errors.length > 0) {
            this.cdr.markForCheck();
            return;
        }
        await this.run(async () => {
            const result = await new MessagingBotsSaveOperation().Execute(ToSaveInput(this.Values), { provider: this.ProviderToUse });
            if (!result.Success || !result.Output) {
                this.Message = result.ErrorMessage ?? 'The save failed.';
            } else if (!result.Output.Success) {
                this.Errors = result.Output.Errors;
            } else {
                this.SaveResult = result.Output;
                this.Values.BotID = result.Output.BotID;
                this.Values.ClientSecret = '';
                await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
                this.Saved.emit(result.Output);
            }
        });
    }

    public async DownloadPackage(): Promise<void> {
        const botID = this.Values.BotID;
        if (!botID) {
            return;
        }
        await this.run(async () => {
            const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: botID }, { provider: this.ProviderToUse });
            if (result.Success && result.Output) {
                DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
            } else {
                this.Message = result.ErrorMessage ?? 'The app package could not be built.';
            }
        });
    }

    public async CopyEndpoint(): Promise<void> {
        if (this.EndpointURL) {
            await navigator.clipboard.writeText(this.EndpointURL);
        }
    }

    public Close(): void {
        this.Closed.emit();
    }

    private async load(): Promise<void> {
        this.Errors = [];
        this.CheckResult = null;
        this.SaveResult = null;
        this.Message = null;
        await this.run(async () => {
            await MessagingBotEngine.Instance.Config(false, undefined, this.ProviderToUse);
            await AIEngineBase.Instance.Config(false, undefined, this.ProviderToUse);
            const setup = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
            this.SetupInfo = setup.Success && setup.Output ? setup.Output : null;
            if (!this.SetupInfo) {
                this.Message = setup.ErrorMessage ?? 'Could not read the Teams setup.';
            }
            const bot = this.BotID ? MessagingBotEngine.Instance.Bots.find((candidate) => UUIDsEqual(candidate.ID, this.BotID)) : undefined;
            const agentID = bot?.AgentID ?? this.AgentID;
            const agent = agentID ? AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID)) : undefined;
            this.AgentName = agent?.Name ?? null;
            this.Values = bot
                ? EditBotForm(bot)
                : NewBotForm(agent ? { ID: agent.ID, Name: agent.Name, Description: agent.Description, LogoURL: agent.LogoURL } : null, this.SetupInfo?.PublisherDetails?.DefaultTenantID);
        });
    }

    /** Runs one action with the busy flag on, and shows a thrown error. */
    private async run(action: () => Promise<void>): Promise<void> {
        this.Busy = true;
        this.cdr.markForCheck();
        try {
            await action();
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        } finally {
            this.Busy = false;
            this.cdr.markForCheck();
        }
    }
}
```
- [ ] **Step 8: Write the list**

Create `packages/Angular/Generic/messaging-bots/src/lib/messaging-bot-list.component.ts`:
```ts
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsDeleteOperation,
    MessagingBotsGetSetupInfoOperation,
    MissingPublisherFields,
    type ITeamsPublisherDetails,
    type MJMessagingBotEntityExtended,
    type MessagingBotsGetSetupInfoOutput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { DownloadBase64File } from './download-base64-file';
import { MessagingBotDialogComponent } from './messaging-bot-dialog.component';

interface AgentOption {
    ID: string;
    Name: string;
}

/** Lists the Teams bots, opens the dialog to add or edit one, and edits the Teams publisher details. */
@Component({
    selector: 'mj-messaging-bot-list',
    standalone: true,
    imports: [FormsModule, MJButtonDirective, MessagingBotDialogComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (Message) {
      <div class="mb-error">{{ Message }}</div>
    }
    @if (SetupInfo && !SetupInfo.TeamsEnabled) {
      <div class="mb-warning">Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs.</div>
    }

    <section class="mb-section">
      <div class="mb-row mb-header">
        <h3>Teams bots</h3>
        @if (!MainBot) {
          <button mjButton variant="primary" size="sm" (click)="OpenDialog(null, null)">Add main bot</button>
        }
        <select [(ngModel)]="NewAgentID" name="NewAgentID">
          <option [ngValue]="null">Select an agent…</option>
          @for (agent of AgentsWithoutBot; track agent.ID) {
            <option [ngValue]="agent.ID">{{ agent.Name }}</option>
          }
        </select>
        <button mjButton variant="secondary" size="sm" [disabled]="!NewAgentID" (click)="OpenDialog(null, NewAgentID)">Add agent bot</button>
      </div>
      <table class="mb-table">
        <thead><tr><th>Name</th><th>Agent</th><th>Status</th><th>Endpoint URL</th><th>App version</th><th></th></tr></thead>
        <tbody>
          @for (bot of Bots; track bot.ID) {
            <tr>
              <td>{{ bot.Name }}</td>
              <td>{{ AgentNameFor(bot) }}</td>
              <td>{{ bot.Status }}</td>
              <td><code>{{ EndpointFor(bot) }}</code></td>
              <td>{{ bot.AppVersion }}</td>
              <td class="mb-actions">
                <button mjButton variant="secondary" size="sm" (click)="OpenDialog(bot.ID, bot.AgentID)">Edit</button>
                <button mjButton variant="secondary" size="sm" (click)="ToggleStatus(bot)">{{ bot.Status === 'Active' ? 'Disable' : 'Enable' }}</button>
                <button mjButton variant="secondary" size="sm" [disabled]="!PublisherComplete" (click)="DownloadPackage(bot)">Download app package</button>
                @if (DeletingID === bot.ID) {
                  <button mjButton variant="primary" size="sm" (click)="Delete(bot)">Delete</button>
                  <button mjButton variant="secondary" size="sm" (click)="DeletingID = null">Keep</button>
                } @else {
                  <button mjButton variant="secondary" size="sm" (click)="DeletingID = bot.ID">Delete…</button>
                }
              </td>
            </tr>
          } @empty {
            <tr><td colspan="6" class="mb-muted">No Teams bots yet. Add the main bot first.</td></tr>
          }
        </tbody>
      </table>
    </section>

    <section class="mb-section">
      <h3>Publisher details</h3>
      <p class="mb-muted">Every Teams app package of this MJ instance uses these values.</p>
      <label class="mb-field">Publisher name (at most 32 characters)<input type="text" name="PublisherName" maxlength="32" [(ngModel)]="Publisher.PublisherName" /></label>
      <label class="mb-field">Website URL<input type="url" name="WebsiteURL" [(ngModel)]="Publisher.WebsiteURL" /></label>
      <label class="mb-field">Privacy URL<input type="url" name="PrivacyURL" [(ngModel)]="Publisher.PrivacyURL" /></label>
      <label class="mb-field">Terms of use URL<input type="url" name="TermsURL" [(ngModel)]="Publisher.TermsURL" /></label>
      <label class="mb-field">Default tenant ID for new bots<input type="text" name="DefaultTenantID" [(ngModel)]="Publisher.DefaultTenantID" /></label>
      <label class="mb-field">Icon background color (#RRGGBB)<input type="text" name="AccentColor" [(ngModel)]="Publisher.AccentColor" /></label>
      <div class="mb-row">
        <button mjButton variant="primary" size="sm" (click)="SavePublisher()">Save publisher details</button>
        @if (PublisherMessage) { <span class="mb-muted">{{ PublisherMessage }}</span> }
      </div>
    </section>

    <mj-messaging-bot-dialog [Visible]="DialogVisible" [BotID]="DialogBotID" [AgentID]="DialogAgentID" [Provider]="Provider"
      (Saved)="OnSaved()" (Closed)="DialogVisible = false"></mj-messaging-bot-dialog>
    `,
    styles: [`
      .mb-section { margin-bottom: var(--mj-space-6); }
      .mb-row { display: flex; align-items: center; gap: var(--mj-space-2); flex-wrap: wrap; }
      .mb-header h3 { margin: 0 auto 0 0; }
      .mb-table { width: 100%; border-collapse: collapse; margin-top: var(--mj-space-3); }
      .mb-table th, .mb-table td { text-align: left; padding: var(--mj-space-2); border-bottom: 1px solid var(--mj-border-subtle); vertical-align: top; }
      .mb-actions { display: flex; gap: var(--mj-space-1); flex-wrap: wrap; }
      .mb-field { display: flex; flex-direction: column; gap: var(--mj-space-1); margin-bottom: var(--mj-space-3); max-width: 520px; }
      .mb-field input { padding: var(--mj-space-2); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-sm); background: var(--mj-bg-surface); }
      .mb-muted { color: var(--mj-text-muted); }
      .mb-warning, .mb-error { padding: var(--mj-space-2) var(--mj-space-3); border-radius: var(--mj-radius-sm); margin-bottom: var(--mj-space-3); }
      .mb-warning { border: 1px solid var(--mj-status-warning); }
      .mb-error { border: 1px solid var(--mj-status-error); }
    `],
})
export class MessagingBotListComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    public Bots: MJMessagingBotEntityExtended[] = [];
    public SetupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    public Publisher: ITeamsPublisherDetails = { PublisherName: '', WebsiteURL: '', PrivacyURL: '', TermsURL: '', DefaultTenantID: '', AccentColor: '' };
    public PublisherMessage: string | null = null;
    public Message: string | null = null;
    public NewAgentID: string | null = null;
    public DeletingID: string | null = null;
    public DialogVisible = false;
    public DialogBotID: string | null = null;
    public DialogAgentID: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;

    public async ngOnInit(): Promise<void> {
        try {
            await MessagingBotEngine.Instance.Config(false, undefined, this.ProviderToUse);
            await AIEngineBase.Instance.Config(false, undefined, this.ProviderToUse);
            this.subscription = MessagingBotEngine.Instance.Bots$.subscribe((bots) => {
                this.Bots = bots.filter((bot) => bot.Platform === 'Teams');
                this.cdr.markForCheck();
            });
            await this.loadSetupInfo();
            const details = MessagingBotEngine.Instance.TeamsPublisherDetails;
            this.Publisher = { ...this.Publisher, ...details };
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        }
        this.cdr.markForCheck();
    }

    public ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    public get MainBot(): MJMessagingBotEntityExtended | undefined {
        return this.Bots.find((bot) => !bot.AgentID);
    }

    public get PublisherComplete(): boolean {
        return MissingPublisherFields(this.Publisher).length === 0;
    }

    /** Active, directly runnable agents that have no Teams bot yet. */
    public get AgentsWithoutBot(): AgentOption[] {
        return AIEngineBase.Instance.Agents
            .filter((agent) => agent.Status === 'Active' && !!agent.Name && AIAgentPermissionHelper.IsDirectlyDiscoverable(agent))
            .filter((agent) => !this.Bots.some((bot) => !!bot.AgentID && UUIDsEqual(bot.AgentID, agent.ID)))
            .map((agent) => ({ ID: agent.ID, Name: agent.Name ?? '' }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public AgentNameFor(bot: MJMessagingBotEntityExtended): string {
        if (!bot.AgentID) {
            return 'All agents (main bot)';
        }
        return AIEngineBase.Instance.Agents.find((agent) => UUIDsEqual(agent.ID, bot.AgentID))?.Name ?? bot.AgentID;
    }

    public EndpointFor(bot: MJMessagingBotEntityExtended): string {
        const base = this.SetupInfo?.EndpointBaseURL;
        if (!base) {
            return 'Teams is not set up in this server';
        }
        return bot.Path ? `${base.replace(/\/+$/, '')}/${bot.Path}` : base;
    }

    public OpenDialog(botID: string | null, agentID: string | null): void {
        this.DialogBotID = botID;
        this.DialogAgentID = agentID;
        this.DialogVisible = true;
        this.cdr.markForCheck();
    }

    public async OnSaved(): Promise<void> {
        this.NewAgentID = null;
        await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
    }

    /** Disables or enables a bot with a normal entity save. */
    public async ToggleStatus(bot: MJMessagingBotEntityExtended): Promise<void> {
        const record = await this.ProviderToUse.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY);
        if (!(await record.Load(bot.ID))) {
            this.Message = 'The bot was not found.';
        } else {
            record.Status = record.Status === 'Active' ? 'Disabled' : 'Active';
            if (!(await record.Save())) {
                this.Message = record.LatestResult?.CompleteMessage ?? 'The save failed.';
            }
        }
        this.cdr.markForCheck();
    }

    public async DownloadPackage(bot: MJMessagingBotEntityExtended): Promise<void> {
        const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
        if (result.Success && result.Output) {
            DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
            await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
        } else {
            this.Message = result.ErrorMessage ?? 'The app package could not be built.';
        }
        this.cdr.markForCheck();
    }

    public async Delete(bot: MJMessagingBotEntityExtended): Promise<void> {
        const result = await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
        this.DeletingID = null;
        if (!result.Success) {
            this.Message = result.ErrorMessage ?? 'The delete failed.';
        }
        await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
        this.cdr.markForCheck();
    }

    public async SavePublisher(): Promise<void> {
        const saved = await MessagingBotEngine.Instance.SaveTeamsPublisherDetails({
            ...this.Publisher,
            DefaultTenantID: this.Publisher.DefaultTenantID?.trim() || null,
            AccentColor: this.Publisher.AccentColor?.trim() || null,
        });
        this.PublisherMessage = saved ? 'Saved.' : 'The save failed.';
        await this.loadSetupInfo();
        this.cdr.markForCheck();
    }

    private async loadSetupInfo(): Promise<void> {
        const setup = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
        this.SetupInfo = setup.Success && setup.Output ? setup.Output : null;
        if (!this.SetupInfo) {
            this.Message = setup.ErrorMessage ?? 'Could not read the Teams setup.';
        }
    }
}
```
`AIAgentPermissionHelper.IsDirectlyDiscoverable` already runs in the browser (`packages/Angular/Generic/conversations` uses it). If the browser build reports a Node-only import from `@memberjunction/ai-engine-base`, stop and tell the user.

- [ ] **Step 9: Write the button**

Create `packages/Angular/Generic/messaging-bots/src/lib/publish-to-teams-button.component.ts`:
```ts
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, inject } from '@angular/core';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { DownloadBase64File } from './download-base64-file';
import { MessagingBotDialogComponent } from './messaging-bot-dialog.component';

/**
 * The agent form button. Opens the publish dialog for an agent with no Teams bot. For an agent with
 * a bot it shows "In Teams" and downloads the app package. Hidden when the user cannot create bots.
 */
@Component({
    selector: 'mj-publish-to-teams-button',
    standalone: true,
    imports: [MJButtonDirective, MessagingBotDialogComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (CanPublish) {
      @if (Bot) {
        <span class="mb-in-teams"><i class="fa-brands fa-microsoft"></i> In Teams</span>
        <button mjButton size="lg" (click)="DownloadPackage()" [disabled]="Busy" title="Download the Teams app package">
          <i class="fa-solid fa-download"></i> Download app package
        </button>
      } @else {
        <button mjButton size="lg" (click)="DialogVisible = true" title="Publish this agent as its own Teams app">
          <i class="fa-brands fa-microsoft"></i> Publish to Teams
        </button>
      }
      @if (Message) { <span class="mb-error-text">{{ Message }}</span> }
      <mj-messaging-bot-dialog [Visible]="DialogVisible" [AgentID]="AgentID" [Provider]="Provider"
        (Saved)="Refresh()" (Closed)="DialogVisible = false"></mj-messaging-bot-dialog>
    }
    `,
    styles: [`
      :host { display: contents; }
      .mb-in-teams { display: inline-flex; align-items: center; gap: var(--mj-space-1); color: var(--mj-status-success); }
      .mb-error-text { color: var(--mj-status-error); }
    `],
})
export class PublishToTeamsButtonComponent extends BaseAngularComponent implements OnChanges, OnDestroy {
    @Input() AgentID: string | null = null;

    public Bot: MJMessagingBotEntityExtended | undefined;
    public CanPublish = false;
    public DialogVisible = false;
    public Busy = false;
    public Message: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;

    public async ngOnChanges(): Promise<void> {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanPublish = !!this.AgentID && !!permissions && (permissions.CanCreate || permissions.CanUpdate);
        if (this.CanPublish) {
            await MessagingBotEngine.Instance.Config(false, undefined, provider);
            this.subscription ??= MessagingBotEngine.Instance.Bots$.subscribe(() => this.findBot());
            this.findBot();
        }
        this.cdr.markForCheck();
    }

    public ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    public async Refresh(): Promise<void> {
        await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
        this.findBot();
    }

    public async DownloadPackage(): Promise<void> {
        if (!this.Bot) {
            return;
        }
        this.Busy = true;
        this.Message = null;
        this.cdr.markForCheck();
        const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: this.Bot.ID }, { provider: this.ProviderToUse });
        if (result.Success && result.Output) {
            DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
        } else {
            this.Message = result.ErrorMessage ?? 'The app package could not be built.';
        }
        this.Busy = false;
        this.cdr.markForCheck();
    }

    private findBot(): void {
        this.Bot = this.AgentID ? MessagingBotEngine.Instance.BotForAgent(this.AgentID, 'Teams') : undefined;
        this.cdr.markForCheck();
    }
}
```

- [ ] **Step 10: Export and build**

Create `packages/Angular/Generic/messaging-bots/src/public-api.ts`:
```ts
/**
 * Public API Surface of @memberjunction/ng-messaging-bots
 */

export * from './lib/messaging-bot-form';
export * from './lib/download-base64-file';
export * from './lib/messaging-bot-dialog.component';
export * from './lib/messaging-bot-list.component';
export * from './lib/publish-to-teams-button.component';
```
Run:
```bash
cd packages/Angular/Generic/messaging-bots && pnpm run build; echo "EXIT=$?"; pnpm test; cd ../../../..
npm run check:standards 2>&1 | tail -15
```
Expected: `EXIT=0`, tests pass, and the standards check passes. If the standards check flags a member name or a magic number, fix it the way it says.

- [ ] **Step 11: Commit**

```bash
git add packages/Angular/Generic/messaging-bots/package.json packages/Angular/Generic/messaging-bots/tsconfig.json \
  packages/Angular/Generic/messaging-bots/tsconfig.spec.json packages/Angular/Generic/messaging-bots/vitest.config.ts \
  packages/Angular/Generic/messaging-bots/README.md packages/Angular/Generic/messaging-bots/src pnpm-lock.yaml
git commit -m "feat(ng-messaging-bots): add the Teams bot dialog, list and Publish to Teams button

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Stage `pnpm-lock.yaml` only if its diff is the new package.

---

### Task 16: Explorer: the Chat Apps tab and the agent form button

**Files:**
- Create: `packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts`
- Modify: `packages/Angular/Explorer/dashboards/src/communication-dashboards.module.ts`
- Modify: `packages/Angular/Explorer/dashboards/src/public-api.ts`
- Modify: `packages/Angular/Explorer/dashboards/package.json`
- Modify: `metadata/applications/.communication-application.json` (the Chat Apps nav item)
- Modify: `packages/Angular/Explorer/core-entity-forms/src/lib/custom/custom-forms.module.ts`
- Modify: `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html`
- Modify: `packages/Angular/Explorer/core-entity-forms/package.json`
- Regenerated: the class-registration manifests

**Interfaces:**
- Consumes: `MessagingBotListComponent`, `PublishToTeamsButtonComponent` (Task 15).
- Produces: the resource class `CommunicationChatAppsResource`.

This task only places the Task 15 components. It has no unit test. Task 18's regression test opens the tab.

- [ ] **Step 1: Write the resource component**

Create `packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts`:
```ts
import { Component, OnInit } from '@angular/core';
import type { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** The Chat Apps tab of the Communication app: Teams bots and the Teams publisher details. */
@RegisterClass(BaseResourceComponent, 'CommunicationChatAppsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-chat-apps-resource',
    template: `
    <mj-page-layout>
      <mj-page-header
        Title="Chat Apps"
        Icon="fa-brands fa-microsoft"
        Subtitle="Teams bots for MJ agents: the main bot, one app per agent, and the publisher details">
      </mj-page-header>
      <mj-page-body>
        <mj-messaging-bot-list [Provider]="ProviderToUse"></mj-messaging-bot-list>
      </mj-page-body>
    </mj-page-layout>
    `,
})
export class CommunicationChatAppsResourceComponent extends BaseResourceComponent implements OnInit {
    public override ngOnInit(): void {
        super.ngOnInit();
        this.NotifyLoadComplete();
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Chat Apps';
    }

    public async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-brands fa-microsoft';
    }
}
```
`BaseResourceComponent` (`packages/Angular/Explorer/shared/src/lib/base-resource-component.ts`) extends `BaseNavigationComponent`, which extends `BaseAngularComponent`, so `ProviderToUse` is there. Its `ngOnInit()` is public.

- [ ] **Step 2: Register it in the module**

In `packages/Angular/Explorer/dashboards/src/communication-dashboards.module.ts`:
- Import `CommunicationChatAppsResourceComponent` from `./Communication/communication-chat-apps-resource.component`, and `MessagingBotListComponent` from `@memberjunction/ng-messaging-bots`.
- Add `CommunicationChatAppsResourceComponent` to `declarations` and `exports`, next to `CommunicationProvidersResourceComponent`.
- Add `MessagingBotListComponent` to `imports`.

In `packages/Angular/Explorer/dashboards/src/public-api.ts`, add the export next to the other Communication exports:
```ts
export * from './Communication/communication-chat-apps-resource.component';
```
In `packages/Angular/Explorer/dashboards/package.json`, add `"@memberjunction/ng-messaging-bots": "<same version>"`.

- [ ] **Step 3: Add the nav item**

In `metadata/applications/.communication-application.json`, add after the `Providers` item:
```json
      {
        "Label": "Chat Apps",
        "Icon": "fa-brands fa-microsoft",
        "ResourceType": "Custom",
        "DriverClass": "CommunicationChatAppsResource"
      },
```

- [ ] **Step 4: Add the button to the agent form**

In `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html`, inside `@if (record.ID) { ... }` in `<div class="agent-actions">`, after the permissions button:
```html
                <mj-publish-to-teams-button [AgentID]="record.ID"></mj-publish-to-teams-button>
```
In `packages/Angular/Explorer/core-entity-forms/src/lib/custom/custom-forms.module.ts`, import `PublishToTeamsButtonComponent` from `@memberjunction/ng-messaging-bots` and add it to `imports`. In `packages/Angular/Explorer/core-entity-forms/package.json`, add `"@memberjunction/ng-messaging-bots": "<same version>"`.

- [ ] **Step 5: Install, build and regenerate the manifests**

```bash
pnpm install
cd packages/Angular/Explorer/dashboards && pnpm run build; echo "EXIT=$?"; cd ../../../..
cd packages/Angular/Explorer/core-entity-forms && pnpm run build; echo "EXIT=$?"; cd ../../../..
pnpm run mj:manifest:ng-bootstrap
pnpm run mj:manifest:ng-bootstrap-lite
pnpm mj sync push --dir=metadata --ci
git status --short
```
Expected:
- Both builds give `EXIT=0`.
- The ng-bootstrap manifest lists `CommunicationChatAppsResourceComponent`.
- The ng-bootstrap-lite manifest may not change, because it leaves the dashboards out.
- `sync push` updates the Communication application.

Restore the `sync` write-backs in `metadata/**` except `.communication-application.json`. Read the diff of that file, then restore only any `sync` block that the push added to it.

- [ ] **Step 6: Run the Explorer unit tests and the gates**

```bash
cd packages/Angular/Explorer/core-entity-forms && pnpm vitest run src/lib/custom/AIAgents; cd ../../../..
npm run check:standards 2>&1 | tail -15
npm run check:guards 2>&1 | tail -15
```
Expected: PASS. If an AI Agent form DOM test fails because the new button needs a provider, provide the `MessagingBotEngine` spy the test file already uses for other engines, or stub `PublishToTeamsButtonComponent` in that test the same way it stubs other child components. Do not change the button for a test.

- [ ] **Step 7: Commit**

```bash
git add packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts \
  packages/Angular/Explorer/dashboards/src/communication-dashboards.module.ts packages/Angular/Explorer/dashboards/src/public-api.ts \
  packages/Angular/Explorer/dashboards/package.json metadata/applications/.communication-application.json \
  packages/Angular/Explorer/core-entity-forms/src/lib/custom/custom-forms.module.ts \
  packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html \
  packages/Angular/Explorer/core-entity-forms/package.json packages/Angular/Bootstrap/src/generated/mj-class-registrations.ts pnpm-lock.yaml
git commit -m "feat(explorer): add the Chat Apps tab and the Publish to Teams button

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Stage the lock file only if its diff is the new package links. Stage `packages/Angular/BootstrapLite/src/generated/mj-class-registrations.ts` too if it changed, and a changed AI Agent form test file if Step 6 needed a change.

---
### Task 17: Integration bundle IT195 `messaging-bots`

**Files:**
- Create: `packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts`
- Modify: `packages/TestingFramework/integration-test-suite/src/index.ts` (export the new file next to `messaging-adapters.checks`)
- Modify: `packages/TestingFramework/integration-test-suite/package.json` (add `@memberjunction/teams-app-manifest` only if the check file needs it; it does not, so normally no change)
- Create: `metadata-optional/integration-test/tests/integration/.IT195-messaging-bots.json`

**Interfaces:**
- Consumes:
  - Task 13: the generated operation classes.
  - Task 14: `LoadMessagingBotOperations` from `@memberjunction/server`.
  - Task 3: `MessagingBotEngine` and `TEAMS_PUBLISHER_DETAILS_SETTING`.
  - `ApplicationSettingEngine`.
  - The test framework: `IntegrationCheckRegistry`, `Assert`, `AssertEqual`, `SkipCheck`, and `MutationTierOn` and `EncryptionUnavailableReason` from `./fixture-gates`.

This bundle is the test. It fails before Tasks 1-14 exist, because the entity and the operations are missing.

- [ ] **Step 1: Write the bundle**

Create `packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts`:
```ts
/**
 * messaging-bots.checks.ts: the 'messaging-bots' bundle (MB1–MB4). Runs the MessagingBots remote
 * operations against the live database: Save checks, Save → BuildAppPackage → Delete, and the
 * entity permission refusal. Deterministic, no model calls, server transport.
 *
 * Every bot is named 'mj-it-mb-…'. Setup removes leftovers of an interrupted run; Teardown removes
 * them again and puts the Teams publisher details back.
 */
import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, type RemoteOpResult } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsDeleteOperation,
    MessagingBotsSaveOperation,
    TEAMS_PUBLISHER_DETAILS_SETTING,
    type MJCredentialEntity,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { EscapeSQLString } from '@memberjunction/global';
import { LoadMessagingBotOperations } from '@memberjunction/server';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { EncryptionUnavailableReason, MUTATION_TIER_OFF_REASON, MutationTierOn } from './fixture-gates';

LoadMessagingBotOperations();

const BUNDLE = 'messaging-bots';
const PREFIX = 'mj-it-mb-';
const TEST_SECRET = 'mj-it-secret-not-real';
const TEST_PUBLISHER = {
    PublisherName: 'MJ Integration Test',
    WebsiteURL: 'https://example.org',
    PrivacyURL: 'https://example.org/privacy',
    TermsURL: 'https://example.org/terms',
};

interface Fixture {
    AgentID: string;
    /** The publisher details value before Setup, to put back in Teardown. Undefined when there was none. */
    OldPublisherValue: string | undefined;
}

let fixture: Fixture | undefined;
let skipReason: string | undefined;

function fx(): Fixture {
    if (skipReason) {
        SkipCheck(skipReason);
    }
    Assert(!!fixture, `${BUNDLE}: Setup did not run`);
    return fixture!;
}

function output<T>(result: RemoteOpResult<T>, key: string): T {
    Assert(result.Success && result.Output !== undefined, `${key} failed (${result.ResultCode}): ${result.ErrorMessage}`);
    return result.Output!;
}

/** MB1: Save refuses bad values with a message for each field and writes nothing. */
async function checkMb1SaveChecks(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const result = output(
        await new MessagingBotsSaveOperation().Execute(
            { AgentID: f.AgentID, Name: `${PREFIX}bad`, AppID: 'not-a-guid', TenantID: 'contoso.com', ClientSecret: TEST_SECRET },
            { provider: ctx.Provider, user: ctx.User },
        ),
        'MessagingBots.Save',
    );
    AssertEqual(result.Success, false, 'MB1: Save must refuse the values');
    AssertEqual(result.Errors.map((error) => error.Field).join(','), 'AppID,TenantID', 'MB1: one message for AppID and one for TenantID');
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView({ EntityName: 'MJ: Messaging Bots', ExtraFilter: `Name='${PREFIX}bad'`, ResultType: 'simple' }, ctx.User);
    AssertEqual(rows.Results.length, 0, 'MB1: no bot row is saved');
}

/** MB2: Save → BuildAppPackage → Delete, with the credential saved and removed with the bot. */
async function checkMb2SavePackageDelete(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}${Date.now()}`;
    const saveResult = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: name, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingBots.Save');
    Assert(saved.Success && !!saved.BotID && !!saved.Path, `MB2: Save must succeed: ${JSON.stringify(saved.Errors)}`);
    Assert(!JSON.stringify(saveResult).includes(TEST_SECRET), 'MB2: the Save result must not hold the secret');

    const bot = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
    Assert(await bot.Load(saved.BotID!), 'MB2: the saved bot loads');
    const credential = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
    Assert(await credential.Load(bot.CredentialID), 'MB2: the bot credential loads');
    AssertEqual(credential.Name, `Teams bot: ${name}`, 'MB2: the credential name');

    const appPackage = output(await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: bot.ID }, options), 'MessagingBots.BuildAppPackage');
    AssertEqual(appPackage.AppVersion, '1.0.1', 'MB2: the first package raises 1.0.0 to 1.0.1');
    Assert(Buffer.from(appPackage.ZipBase64, 'base64').subarray(0, 2).toString('latin1') === 'PK', 'MB2: the package is a zip');
    Assert(await bot.Load(bot.ID), 'MB2: the bot loads again');
    AssertEqual(bot.AppVersion, '1.0.1', 'MB2: the version is saved on the bot');

    const deleted = output(await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, options), 'MessagingBots.Delete');
    AssertEqual(deleted.Deleted, true, 'MB2: Delete reports the delete');
    const botAfter = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
    AssertEqual(await botAfter.Load(bot.ID), false, 'MB2: the bot row is gone');
    const credentialAfter = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
    AssertEqual(await credentialAfter.Load(bot.CredentialID), false, 'MB2: the credential row is gone');
}

/** MB3: a UI-role user can read bots but cannot save, package or delete them. */
async function checkMb3UiRoleRefused(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const uiRole = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string; Name: string }>(
        { EntityName: 'MJ: Roles', ExtraFilter: `Name='UI'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
        ctx.User,
    );
    Assert(uiRole.Success && uiRole.Results.length === 1, 'MB3: the UI role exists');
    const uiUser = new UserInfo(undefined, {
        ID: ctx.User.ID,
        Name: 'mj-it-mb-ui-user',
        Email: 'mj-it-mb-ui-user@example.test',
        Type: 'User',
        IsActive: true,
        UserRoles: [{ Role: 'UI', RoleID: uiRole.Results[0].ID }],
    });
    const options = { provider: ctx.Provider, user: uiUser };
    const save = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: `${PREFIX}ui`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    AssertEqual(save.ResultCode, 'FORBIDDEN', 'MB3: Save is refused for the UI role');
    const build = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: randomUUID() }, options);
    AssertEqual(build.ResultCode, 'FORBIDDEN', 'MB3: BuildAppPackage is refused for the UI role');
    const remove = await new MessagingBotsDeleteOperation().Execute({ BotID: randomUUID() }, options);
    AssertEqual(remove.ResultCode, 'FORBIDDEN', 'MB3: Delete is refused for the UI role');
}

/** MB4: a second bot for the same agent is refused. */
async function checkMb4OneBotPerAgent(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const first = output(await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: `${PREFIX}first-${Date.now()}`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    ), 'MessagingBots.Save');
    Assert(first.Success, `MB4: the first bot saves: ${JSON.stringify(first.Errors)}`);
    try {
        const second = output(await new MessagingBotsSaveOperation().Execute(
            { AgentID: f.AgentID, Name: `${PREFIX}second`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
            options,
        ), 'MessagingBots.Save');
        AssertEqual(second.Success, false, 'MB4: a second bot for the agent is refused');
        AssertEqual(second.Errors[0]?.Field, 'AgentID', 'MB4: the refusal names AgentID');
    } finally {
        output(await new MessagingBotsDeleteOperation().Execute({ BotID: first.BotID! }, options), 'MessagingBots.Delete');
    }
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        if (!MutationTierOn(ctx)) {
            skipReason = MUTATION_TIER_OFF_REASON;
            return;
        }
        skipReason = undefined;
        await MessagingBotEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
        await removeLeftovers(ctx);
        const agent = AIEngineBase.Instance.Agents.find((candidate) =>
            candidate.Status === 'Active'
            && AIAgentPermissionHelper.IsDirectlyDiscoverable(candidate)
            && !MessagingBotEngine.Instance.BotForAgent(candidate.ID, 'Teams'));
        Assert(!!agent, `${BUNDLE} Setup: no active, directly runnable agent without a Teams bot`);
        const oldValue = ApplicationSettingEngine.Instance.GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING);
        Assert(
            await MessagingBotEngine.Instance.SaveTeamsPublisherDetails(TEST_PUBLISHER, ctx.User),
            `${BUNDLE} Setup: could not save the Teams publisher details`,
        );
        fixture = { AgentID: agent!.ID, OldPublisherValue: oldValue };
    },
    Teardown: async (ctx: IntegrationCheckContext) => {
        const f = fixture;
        fixture = undefined;
        if (!f) {
            return;
        }
        await removeLeftovers(ctx);
        if (f.OldPublisherValue !== undefined) {
            await ApplicationSettingEngine.Instance.SetSetting(TEAMS_PUBLISHER_DETAILS_SETTING, f.OldPublisherValue, undefined, ctx.User);
        } else {
            const setting = ApplicationSettingEngine.Instance.GetSettingEntity(TEAMS_PUBLISHER_DETAILS_SETTING);
            await setting?.Delete().catch(() => false);
        }
    },
});

/** Deletes every 'mj-it-mb-' bot and its credential through the Delete operation. */
async function removeLeftovers(ctx: IntegrationCheckContext): Promise<void> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: Messaging Bots', ExtraFilter: `Name LIKE '${EscapeSQLString(PREFIX)}%'`, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    for (const row of rows.Results ?? []) {
        await new MessagingBotsDeleteOperation().Execute({ BotID: row.ID }, { provider: ctx.Provider, user: ctx.User }).catch(() => undefined);
    }
}

export const MessagingBotsChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.MB1`, Name: 'MB1: Save refuses bad values with field messages and writes nothing', Fn: checkMb1SaveChecks, RequiresMutation: true },
    { Id: `${BUNDLE}.MB2`, Name: 'MB2: Save → BuildAppPackage → Delete keeps the bot and credential together', Fn: checkMb2SavePackageDelete, RequiresMutation: true },
    { Id: `${BUNDLE}.MB3`, Name: 'MB3: the UI role cannot save, package or delete bots', Fn: checkMb3UiRoleRefused, RequiresMutation: true },
    { Id: `${BUNDLE}.MB4`, Name: 'MB4: one bot per agent', Fn: checkMb4OneBotPerAgent, RequiresMutation: true },
];

for (const check of MessagingBotsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
```
Before you write it, check these names in the code and use the real ones:
- `grep -n "export function SkipCheck\|RequiresMutation\|export interface NamedCheck" -r packages/TestingFramework/integration/src | head`.
- If `ApplicationSettingEngine.GetSettingEntity` does not take a name only, read its signature (`packages/MJCoreEntities/src/engines/ApplicationSettingEngine.ts:207`).

In `packages/TestingFramework/integration-test-suite/src/index.ts`, after the `messaging-adapters.checks` line, add:
```ts
export * from './checks/messaging-bots.checks';
```

- [ ] **Step 2: Write the bundle record**

Make one ID with `uuidgen | tr '[:lower:]' '[:upper:]'`. Create `metadata-optional/integration-test/tests/integration/.IT195-messaging-bots.json`, with that ID in place of `ID_FROM_UUIDGEN`:
```json
{
  "fields": {
    "TypeID": "@lookup:MJ: Test Types.Name=Integration Test",
    "Name": "IT195 - Messaging Bots Save, Package and Delete",
    "Description": "Runs the MessagingBots remote operations against the live database: Save refuses bad values with a message for each field, Save → BuildAppPackage → Delete saves and removes the bot with its credential and raises the app version, one bot per agent, and the UI role cannot save, package or delete bots. Needs MJ_BASE_ENCRYPTION_KEY.",
    "InputDefinition": {},
    "ExpectedOutcomes": {
      "summary": "Field checks, the Save → BuildAppPackage → Delete round trip, the one-bot-per-agent rule and the UI-role refusal all pass deterministically."
    },
    "Configuration": {
      "tier": "deterministic",
      "transport": "server",
      "checks": [
        {
          "type": "messaging-bots"
        }
      ]
    },
    "Status": "Active"
  },
  "primaryKey": {
    "ID": "ID_FROM_UUIDGEN"
  }
}
```
If `ls -a metadata-optional/integration-test/tests/integration/ | sort -V | tail -1` shows a number above IT194 when you run this task, use the next free number in the file name and `Name`.

- [ ] **Step 3: Build, then run the bundle against the test database**

```bash
cd packages/TestingFramework/integration-test-suite && pnpm run build; echo "EXIT=$?"; cd ../../..
pnpm mj sync push --dir=metadata-optional/integration-test --ci
MJ_INTEGRATION_TEST=1 RUN_MUTATION_TESTS=1 pnpm mj test run --name "IT195 - Messaging Bots Save, Package and Delete"
```
Expected: `EXIT=0`, then 4/4 checks pass. The `.env` must point at `MJ_6_3_CLEAN_teams_bots`: check it with `grep "^DB_DATABASE=" .env` before the push. If `mj test run --name` is not the right form, read `pnpm mj test run --help` and use the flag that runs one test by name.

If MB2 skips with "no base encryption key", the `.env` has no `MJ_BASE_ENCRYPTION_KEY`. Stop and tell the user.

- [ ] **Step 4: Run the whole deterministic tier**

```bash
MJ_INTEGRATION_TEST=1 RUN_MUTATION_TESTS=1 pnpm mj test suite "Integration Tests — Deterministic"
```
Expected: the same pass count as before this branch, plus IT195. Write down the real numbers (`N/M passed`) and the name of each failure. Compare failures with a run on the channel branch before you call one new.

- [ ] **Step 5: Commit**

```bash
git add packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts \
  packages/TestingFramework/integration-test-suite/src/index.ts \
  metadata-optional/integration-test/tests/integration/.IT195-messaging-bots.json
git commit -m "test(integration): add the messaging-bots bundle (IT195)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Restore any `sync` write-back in `metadata-optional/**` before the commit.

---

### Task 18: Explorer regression test (Chat Apps)

The lead session does this task with the `author-regression-test` skill, because the skill asks the user to accept the test.

**Files:**
- Create (with the CLI): `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json` (the CLI picks the next free number)
- Modify (with the CLI): `metadata-optional/regression-test/test-suites/.regression-suite.json`

The regression stack (`docker/regression`) does not run the Teams extension. So the dialog shows "Teams is not set up" in place of the endpoint URL. The test checks the tab and the dialog and saves nothing. The MJServer tests (Task 14) and the live test (Task 19) cover the endpoint URL.

- [ ] **Step 1: Load the skill and propose the test**

Invoke the `author-regression-test` skill. Propose this test and ask the user to accept, edit or drop it:
- **Name:** `Communication Chat Apps`
- **Goal:** `Open the Communication app and select the Chat Apps tab. Pages can take 10-30s to load — wait, don't navigate away. The page shows a "Teams bots" section and a "Publisher details" section. In the "Select an agent…" list, select any agent, then click "Add agent bot". A dialog titled "Publish <agent name> to Teams" opens with the fields Microsoft App ID, Tenant ID and Client secret, a Check button, an "Endpoint URL" section and a "Teams app" section. Close the dialog with Cancel. Do not click Publish.`
- **Criteria:**
  - `The Chat Apps tab shows the Teams bots section and the Publisher details section`
  - `The publish dialog opens with the Microsoft App ID, Tenant ID and Client secret fields and the Endpoint URL and Teams app sections`
  - `The dialog closes with Cancel and nothing is saved`
  - `No error messages, blank screens, or crash pages`
- **Priority:** `P2`. **Tags:** `communication`. **Max steps:** `25`. **From:** `T123`. **Start path:** empty.

- [ ] **Step 2: Scaffold it**

After the user accepts:
```bash
pnpm mj test regression new --name "Communication Chat Apps" \
  --goal "<the accepted goal>" \
  --criteria "<criterion 1>" --criteria "<criterion 2>" --criteria "<criterion 3>" --criteria "<criterion 4>" \
  --priority P2 --tags communication --max-steps 25 --from T123 --dry-run
```
Show the output to the user. Then run it again without `--dry-run`, read the new file, and run `pnpm run check:regression-suite`. Expected: the check passes. Do not run the "next steps" that the command prints.

- [ ] **Step 3: Commit (after the user approves)**

```bash
git add metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json \
  metadata-optional/regression-test/test-suites/.regression-suite.json
git commit -m "test(regression): add the Communication Chat Apps test

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
Use the file name that the CLI wrote, if its number is not T156.

---

### Task 19: Changeset, gates, clean rebuild and live test

The lead session does this task. Steps 4-6 need the user.

**Files:**
- Create: `.changeset/teams-agent-bots.md`

- [ ] **Step 1: Write the changeset**

Create `.changeset/teams-agent-bots.md`:
```markdown
---
'@memberjunction/core-entities': minor
'@memberjunction/messaging-adapters': minor
'@memberjunction/server': minor
'@memberjunction/teams-app-manifest': minor
'@memberjunction/cli': minor
'@memberjunction/ng-messaging-bots': minor
'@memberjunction/ng-dashboards': minor
'@memberjunction/ng-core-entity-forms': minor
'@memberjunction/integration-test-suite': minor
---

Run one Microsoft Teams bot for each MJ agent. The new table MJ: Messaging Bots holds the main Teams bot and one bot for each published agent; each bot's login is an Azure Service Principal credential. MJAPI runs every active bot on its own path (`/webhook/teams` for the main bot, `/webhook/teams/<path>` for an agent bot) and rebuilds a bot when its record or credential changes. On the first start, MJAPI saves the main bot from the existing app ID and secret settings. Explorer gets a Chat Apps tab in the Communication app and a Publish to Teams button on the AI Agent form. `mj teams manifest` builds the app package from the bot records; `--agent` builds one agent's app, and `--bot-id` keeps the flags-only mode.
```
Check every package name: `for p in MJCoreEntities MessagingAdapters MJServer TeamsAppManifest MJCLI Angular/Generic/messaging-bots Angular/Explorer/dashboards Angular/Explorer/core-entity-forms TestingFramework/integration-test-suite; do grep -m1 '"name"' packages/$p/package.json; done`. Add `@memberjunction/ng-bootstrap` if Task 16 changed its generated manifest.

- [ ] **Step 2: Run the gates**

```bash
pnpm run build > /tmp/teams-bots-build.log 2>&1; echo "EXIT=$?"
npm run check:guards 2>&1 | tail -15
npm run check:standards 2>&1 | tail -15
node .github/scripts/check-migration-entityfield-sequence.mjs
npm run check:codegen-tail
pnpm run check:regression-suite
for p in MJCoreEntities MessagingAdapters MJServer TeamsAppManifest MJCLI Angular/Generic/messaging-bots; do (cd packages/$p && pnpm test 2>&1 | grep -E "Tests +[0-9]" | sed "s|^|$p: |"); done
```
Expected: `EXIT=0`, every check passes, and every test count is the Task 0 baseline plus the new tests, with 0 failures. Report the real numbers.

- [ ] **Step 3: Rebuild the database from scratch**

Use the `bootstrap-clean-db` skill on a new database, `MJ_6_3_CLEAN_teams_bots_verify`, with a copy of `.env` (`.env.verify`). This proves the migration and metadata work from nothing. Run the four steps, the build, and the deterministic tier with `RUN_MUTATION_TESTS=1`. Read the regenerated diff: it must be empty. Tell the user whether the verify database was kept or dropped.

- [ ] **Step 4: Live test, part 1: import and the main bot**

Ask the user before each server action. Port 4000 (the pre-auth MJAPI) must not be stopped. Ask the user before stopping the channel servers (MJAPI 4001 and Explorer 4200).
1. Point `mj.config.cjs` of this worktree at port 4001 and the `TeamsMessagingExtension` entry with the main bot's `MicrosoftAppId`/`MicrosoftAppPassword` env values. This is the same Azure Bot as the channel live test.
2. Start MJAPI and Explorer from this worktree. Wait until each accepts a connection.
3. Ask the user to restart ngrok: `ngrok http 4001 --url <your-ngrok-domain>`.
4. Check the MJAPI log: it has "saved the main bot "MJ Bot"" and no secret. Check the health status: it lists `MJ Bot` as `Running`.
5. The user sends a DM-type notification and runs a scheduled job with an alert. Both still arrive in Teams.
6. Restart MJAPI. The log has no second import.

- [ ] **Step 5: Live test, part 2: an agent bot**

1. The user makes a second Azure Bot in the Azure portal (App ID, tenant, secret, Teams channel on).
2. In Explorer > Communication > Chat Apps, the user fills in the publisher details.
3. On the Sage agent form, the user selects **Publish to Teams**, enters the three values, selects **Check** (it must say Microsoft accepted them), then **Publish**.
4. The user pastes the endpoint URL (`https://<your-ngrok-domain>/webhook/teams/sage`) into the second Azure Bot's messaging endpoint.
5. The user selects **Download app package**, uploads the zip in Teams, and chats with Sage. Sage answers; `@Sage` in a channel works.
6. The user asks Sage for something that needs a handoff. The handoff works, and the follow-up in the same thread goes to the agent that took over.

- [ ] **Step 6: Live test, part 3: changes while MJAPI runs**

1. The user makes a new client secret for the Sage Azure Bot and saves it in the Chat Apps dialog. With no restart, Sage still answers.
2. The user disables the Sage bot in Chat Apps. A message to Sage gets no answer, and `curl -s -o /dev/null -w "%{http_code}" -X POST http://localhost:4001/webhook/teams/sage` prints `404`. The user enables it again.

Write down each result. If a step fails, use the `systematic-debugging` skill before any fix, and write the test for the fix first.

- [ ] **Step 7: Commit, then report**

```bash
git add .changeset/teams-agent-bots.md
git commit -m "chore: add the changeset for Teams agent bots

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git log --oneline CB-teams-notification-channel..HEAD
git status --short
```
Do not push. Tell the user that the branch is ready, with:
- the real test numbers;
- the live test results;
- the next step: push and open the PR, after the connector and channel PRs merge and the branch is rebased onto `next`.

---

## Decisions made during implementation

Each decision gives what was decided, the reason, and the cost if it is wrong.

### Branch, database and process

1. **Branch base.** The branch starts from the connector branch head (9d8905f43c) plus two snapshot commits of the connector and channel work that was not committed. The plan needs that work. Cost if wrong: after the connector and channel PRs are committed, rebase with `git rebase --onto <channel head> 3f9dda5425`, and drop or move the DataArtifactPreviewer fix and the lock file commit.
2. **Private database.** The work database is `MJ_6_3_CLEAN_teams_bots` in a private Docker SQL Server container (`mj-teams-bots-sql`, 127.0.0.1:14335, sa login). The shared logins cannot create a database. Cost if wrong: the tests run as sa, so a permission gap of the MJ logins stays hidden. Remove it with `docker rm -f mj-teams-bots-sql`.
3. **Commits.** Each task ends with a local commit. Nothing is pushed.
4. **DataArtifactPreviewer export.** The MessagingAdapters index exports `DataArtifactPreviewer`, because the manifest generator imports every registered class from the package root. This is a defect of the connector branch. Cost if wrong: the connector author can remove `@RegisterClass` instead.
5. **Regression test.** T156 "Communication Chat Apps" is accepted as proposed (P2, communication, 25 steps, from T123). The regression stack was not run; the next suite harvest records its replay script.
6. **Live test.** Task 19 Steps 4-6 (Azure portal, Teams, ngrok) wait for the user.
7. **Gates after the final fixes.** The full build, the gates, the verify database and the integration tier run once, after the final review fixes, so the numbers describe the final code.
8. **Local test settings.** The worktree `.env` (not committed) uses `GRAPHQL_PORT=4011` and a random `MJ_FROZEN_BLOCK_HMAC_SECRET`. The integration tier runs against an MJAPI from this worktree on port 4011.

### Database and metadata

9. **Grants.** Only `cdp_Developer` gets the create, update and delete procedures of `MJ: Messaging Bots`. `cdp_Integration` gets read only.
10. **Agent delete.** Deleting an AI agent deletes its bot rows but leaves the bot's credential row, and the running MJAPI stops the bot only at its next engine refresh or restart. This is accepted. The MessagingAdapters README names the limit. Cost if wrong: an unused encrypted secret stays until an admin deletes it in Credentials.
11. **Bot names.** A bot name is unique per platform, ignoring case. The store also refuses a credential name that another credential of the bot type already has. Reason: the credential name `Teams bot: <name>` has a unique index. Cost if wrong: users must pick distinct bot names.
12. **Changeset.** Every listed package is `minor`, and `@memberjunction/core`, the four bootstrap packages and `@memberjunction/ng-explorer-core` are listed. Reason: `.claude/rules/changesets.md` (a migration branch uses one level and lists every changed package).

### Teams bot runtime

13. **Tenants.** Agent bots use the extension's `AllowedTenantIDs`, like the main bot. A multi-tenant bot (tenant `botframework.com`) accepts messages only from those tenants. Cost if wrong: a per-bot tenant list is a later setting.
14. **Login type.** Bot records hold only client-secret logins (single-tenant or multi-tenant). `UserAssignedMsi` is not supported. Cost if wrong: an install that used MSI for the main bot must add a client secret.
15. **Agent lock.** `LockToDefaultAgent` uses one shared private method in the base adapter, not two copies.
16. **Path match.** `TeamsBotHost` compares bot paths in lower case.
17. **Disabled main bot.** A disabled main bot record also stops the main bot that runs from the environment login.
18. **Server config load.** Importing `@memberjunction/server/messaging-bot-operations` does not load the MJServer config. A small context module holds the Teams extension and endpoint URL functions. MJServer sets them at start. Without them, Teams is off and the URL is null.

### Server operations

19. **Save checks.** Save returns field errors, not exceptions, for these cases:
    - a `Name` that is not a string;
    - a client secret of only spaces;
    - a `BotID` that is not found (no other check runs and the store is not called);
    - an App ID change on update with no new client secret.
20. **Provider.** The operations give the per-request read-write provider to the store, so the bot and credential rows save in one transaction.
21. **Permissions.**
    - BuildAppPackage needs update permission, because the build saves a new app version.
    - CheckLogin needs update permission when it uses a stored bot's secret, and create or update permission otherwise.

### Explorer

22. **Errors.** The bot dialog shows every Save error that has no field slot (BotID, AgentID and others) in the general error block.
23. **Angular rules.** The components use `@Input` setters, not `ngOnChanges`. They extend `BaseAngularComponent` and read the engines through the component's provider.
24. **Small fixes.**
    - `Busy` is always reset.
    - `ToggleStatus` passes the current user.
    - Delete uses the danger style.
    - The list shows a message when Delete does not delete.
25. **Button permissions.** Publish to Teams needs create permission for a new bot and update permission for an existing one.
26. **Edit keeps settings.** On edit, the dialog keeps the app settings it does not show (`FullName`, `RequestFileUploadPermission` and others).
27. **Publisher details.** `MessagingBotEngine` reads the application setting engine through the given provider. The Chat Apps list uses the engine methods and has no copy of them.
28. **Lazy loading.** The Chat Apps resource is in the Explorer lazy feature list (`lazy-feature-config.ts`), so the tab loads.

### Tests

29. **IT195 checks.** IT195 (MB1-MB4) runs the operations against the database. MB2 and MB4 skip when there is no base encryption key. MB2 removes its bot in a `finally` block.
30. **Failures outside the branch.** A failure in the integration tier is called pre-existing only when its check does not touch a file this branch changed. The channel database is not used for comparison.
