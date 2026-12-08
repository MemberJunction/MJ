# Agent Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put MJ agents in Microsoft Teams and Slack from one Explorer app, Agent Relay, with one app for each agent on each platform. All app secrets are kept in MJ: Credentials through `CredentialEngine`.

**Architecture:**
- **Records:** `MJ: Messaging Bots` rows (`Platform` = `Teams` or `Slack`) are the apps. Their logins are `MJ: Credentials` rows, written and read only through `CredentialEngine`.
- **Runtime:** MessagingAdapters runs one adapter for each app. `TeamsBotHost` serves Teams, and a new `SlackAppHost` serves Slack. Both share a generic host base.
- **Operations:** MJServer remote operations save, check, delete, and make packages and manifests.
- **UI:** the generic components in `@memberjunction/ng-messaging-bots` get a `Platform` input. The Explorer dashboards package shows them in the Agent Relay app.

**Tech Stack:** TypeScript, MJ entities/engines, Bot Framework (`botbuilder`), `@slack/web-api` + `@slack/socket-mode`, Express, Angular 18, Vitest, SQL Server migrations, mj-sync metadata.

**Spec:** [`plans/agent-relay.md`](agent-relay.md). Also read [`plans/teams-agent-bots.md`](teams-agent-bots.md), which describes the Teams runtime that this plan extends. Where the two specs differ, `agent-relay.md` is correct.

## Global Constraints

- **Words that users see:** use the "Words" table of the spec. The UI never says "bot" or "publish" for an MJ thing. Only "Azure Bot" and "Bot User OAuth Token" may show, in setup steps and field labels.
- **Internal names do not change:** the entity `MJ: Messaging Bots`, the `MessagingBots.*` operation keys, the package `@memberjunction/ng-messaging-bots`, class names and component selectors.
- **Secrets:**
  - Code outside `packages/Credentials` never reads or sets `MJ: Credentials.Values`.
  - Writes go through `CredentialEngine.StoreCredential` and `UpdateCredential`.
  - Reads go through `CredentialEngine.GetCredential` with the subsystem label `Agent Relay`.
  - No code logs or returns a secret, a token or a tenant ID.
- **Import from the environment:** settings are imported once. MJ never runs an app from `MicrosoftAppPassword`, `SLACK_BOT_TOKEN`, or any other environment secret.
- **Tests first (user rule):**
  - Write each test, run it, and see it fail because the behavior is missing. Then write the code.
  - Write only tests that fail before the change.
- **Repo rules:**
  - Read `CLAUDE.md` and `.claude/rules/*.md`.
  - No `any`, no `as any`, no `.Get()`/`.Set()`.
  - Compare UUIDs with the `@memberjunction/global` helpers.
  - Keep functions to about 40 lines.
  - Public members are PascalCase and private members are camelCase.
  - Exported functions are PascalCase.
  - Document each static numeric literal.
  - Generic Angular code imports no router and no Explorer package.
  - Use design tokens in CSS.
  - `mjButton` for buttons.
- **Comments (user rule):** keep them short. Say only what the code does now, not what changed or why it changed. Use JSDoc on important functions.
- **Docs and specs (user rule):** describe the current state only, with no history.
- **Git:**
  - Stage files by name.
  - Never stage ` M pnpm-lock.yaml` or `mj.config.cjs`.
  - Never commit `packages/MJAPI/src/generated/**`, `packages/GeneratedEntities/**`, `packages/MJExplorer/src/app/generated/**` or `.env`.
  - Never run `git add -A`/`.`, `git checkout --`, `git restore`, `git reset --hard` or a bare `git stash`.
  - Never push.
- **Commit messages:** short, and say what the code does now. Each ends with exactly `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No session links.
- **Servers and database:**
  - Do not start, stop or call ports 4000, 4001 or 4200.
  - The only database is `MJ_6_3_CLEAN_teams_bots` (container `mj-teams-bots-sql`, port 14335); `.env` points at it.
  - Do not edit `.env` or `mj.config.cjs`.
- **Builds:** build a package with `cd packages/<Pkg> && pnpm run build; echo EXIT=$?`, and test it with `pnpm test`. Check the exit code, not grep output.
- **Gates:** before a task's last commit, run `npm run check:guards` and `npm run check:naming` from the repo root. UI tasks also run `npm run check:ui`.

---

## File map

| Area | Files |
|---|---|
| Credential engine | `packages/Credentials/Engine/src/CredentialEngine.ts`, `packages/Credentials/Engine/src/types.ts` |
| Shared rules (client + server) | `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts`, `messaging-bot-store.ts`, `messaging-bot-input.ts`, `MJMessagingBotEntityExtended.ts`, new `slack-app-manifest.ts`, new `slack-login.ts` |
| Schema and metadata | `migrations/v6/V202612030046__v6.3.x__Messaging_Bot.sql`, `metadata/credential-types/.credential-types.json` + `schemas/slack-app.schema.json`, `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts`, `metadata/remote-operations/.messaging-bot-operations.json`, `metadata/remote-operations/types/messaging-bots.types.ts`, `metadata/applications/.agent-relay-application.json`, `metadata/applications/.communication-application.json` |
| Icons | `packages/TeamsAppManifest/src/agent-icons.ts` |
| Runtime | `packages/MessagingAdapters/src/base/messaging-app-host.ts` (new), `src/teams/TeamsBotHost.ts`, `teams-bot-sources.ts`, `teams-bot-import.ts`, `teams-bot-settings.ts`, `TeamsMessagingExtension.ts`, `src/slack/SlackAppHost.ts` (new), `slack-app-sources.ts` (new), `slack-app-import.ts` (new), `SlackMessagingExtension.ts`, `SlackAdapter.ts` |
| Operations | `packages/MJServer/src/operations/MessagingBotOperations.ts`, `messaging-bot-operation-helpers.ts`, `messaging-bot-server-context.ts`, `packages/MJServer/src/index.ts` |
| UI | `packages/Angular/Generic/messaging-bots/src/lib/*`, `packages/Angular/Explorer/dashboards/src/AgentRelay/*` (new), `packages/Angular/Explorer/dashboards/src/communication-dashboards.module.ts`, `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html` |
| Tests outside packages | `packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts`, `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json` |
| Docs | `plans/teams-agent-bots.md`, `packages/MessagingAdapters/README.md`, `packages/MessagingAdapters/SETUP_GUIDE.md`, `packages/Angular/Generic/messaging-bots/README.md`, `.changeset/teams-agent-bots.md` |

---

### Task 1: App logins go through CredentialEngine, and Teams env settings are imported once

**Files:**
- Modify: `packages/Credentials/Engine/src/CredentialEngine.ts`, `packages/Credentials/Engine/src/types.ts`
- Modify: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-store.ts`, `messaging-bot-rules.ts`
- Modify: `packages/MJServer/src/operations/MessagingBotOperations.ts`
- Modify: `packages/MessagingAdapters/src/teams/teams-bot-sources.ts`, `teams-bot-import.ts`, `TeamsBotHost.ts`, `TeamsMessagingExtension.ts`, `teams-bot-settings.ts`
- Test: `packages/Credentials/Engine/src/__tests__/` (add to the existing engine test file), `packages/MJCoreEntities/src/__tests__/messaging-bot-store.test.ts`, `packages/MJServer/src/__tests__/MessagingBotOperations.test.ts`, `packages/MessagingAdapters/src/__tests__/teams-bot-import.test.ts`, `TeamsBotHost.test.ts`
- Docs: `plans/teams-agent-bots.md` ("Secrets", "Start" step 2, "Errors" row "The import save fails")

**Interfaces:**
- Produces, in `@memberjunction/credentials`:
  ```ts
  // types.ts
  export interface StoreCredentialOptions { /* existing fields */ provider?: IMetadataProvider; }
  export interface UpdateCredentialOptions {
      /** Provider whose entity transaction the update joins. Default: the engine's provider. */
      provider?: IMetadataProvider;
      /** New credential name. Default: the name does not change. */
      name?: string;
  }
  // CredentialEngine
  UpdateCredential(credentialId: string, values: Record<string, string>, contextUser: UserInfo, options?: UpdateCredentialOptions): Promise<void>
  ```
  When `provider` is given:
  - the entity load, the save and the access log row all use it;
  - the method does not call `RefreshItem('_credentials')` (a read inside an open transaction can wait on its own rows). The engine's entity-event subscription still updates the cache.
- Produces, in `@memberjunction/core-entities` (`messaging-bot-store.ts`). This is a structural subset of `CredentialEngine`, so callers pass `CredentialEngine.Instance`, and core-entities gets no new dependency:
  ```ts
  export interface MessagingBotCredentialStore {
      GetCredentialById(id: string): { ID: string; Name: string } | undefined;
      GetCredential(name: string, options: { credentialId: string; contextUser: UserInfo; subsystem: string }): Promise<{ values: Record<string, string> }>;
      StoreCredential(typeName: string, name: string, values: Record<string, string>, options: { provider?: IMetadataProvider }, contextUser: UserInfo): Promise<{ ID: string }>;
      UpdateCredential(credentialId: string, values: Record<string, string>, contextUser: UserInfo, options?: { provider?: IMetadataProvider; name?: string }): Promise<void>;
  }
  export interface MessagingBotWrite {
      BotID: string | null; Platform: MessagingBotPlatform; Name: string;
      AgentID: string | null; Path: string | null; AppID: string;
      /** Credential field values. An empty or null value on an update keeps the stored value. */
      Login: Record<string, string | null>;
      AppSettings: MessagingBotAppSettings | null;
  }
  export async function SaveMessagingBotWithCredential(write: MessagingBotWrite, provider: IMetadataProvider, contextUser: UserInfo, credentials: MessagingBotCredentialStore): Promise<MJMessagingBotEntityExtended>
  /** Reads an app's login values through the store. */
  export async function ReadMessagingBotLogin(bot: Pick<MJMessagingBotEntity, 'CredentialID'>, contextUser: UserInfo, credentials: MessagingBotCredentialStore): Promise<Record<string, string>>
  ```
- Produces, in `messaging-bot-rules.ts`:
  ```ts
  export const AGENT_RELAY_CREDENTIAL_SUBSYSTEM = 'Agent Relay';
  export const IMPORTED_MAIN_BOT_NAME = 'MJ';                 // was 'MJ Bot'
  export const CREDENTIAL_TYPE_BY_PLATFORM: Readonly<Record<MessagingBotPlatform, string>> = { Teams: 'Azure Service Principal' };
  export function CredentialNameForBot(platform: MessagingBotPlatform, botName: string): string // 'Teams app: Sage'
  ```
  `BOT_CREDENTIAL_TYPE` is removed. Its users read `CREDENTIAL_TYPE_BY_PLATFORM.Teams`.
- Produces, in MessagingAdapters: `ImportMainBotOnce(settings, env, sources): Promise<void>`. `TeamsBotHostOptions.FallbackMainLogin`, `syncFallback` and `ENV_MAIN_BOT_ID` are removed.

- [ ] **Step 1: Write the failing CredentialEngine tests.** In the existing CredentialEngine test file, use its mock provider pattern:
  ```ts
  it('StoreCredential saves through the given provider and does not refresh inside the call', async () => {
      const txProvider = makeMockProvider();               // the same helper the file uses
      const refresh = vi.spyOn(engine, 'RefreshItem');
      await engine.StoreCredential('Azure Service Principal', 'Teams app: Sage',
          { tenantId: 't', clientId: 'c', clientSecret: 's' }, { provider: txProvider }, user);
      expect(txProvider.GetEntityObject).toHaveBeenCalledWith('MJ: Credentials', user);
      expect(refresh).not.toHaveBeenCalled();
  });
  it('UpdateCredential renames the credential when options.name is set', async () => { /* load → Name === 'Teams app: New' on save */ });
  it('UpdateCredential uses options.provider for the load and the save', async () => { /* ... */ });
  ```
- [ ] **Step 2: Run them and see them fail:** `cd packages/Credentials/Engine && pnpm test`. Expected: FAIL. Today the provider option is ignored, there is no `name`, and `RefreshItem` is called.
- [ ] **Step 3: Implement the options** in `types.ts` and `CredentialEngine.ts`. Move the access-log write into the same provider. Then build: `pnpm run build; echo EXIT=$?`.
- [ ] **Step 4: Write the failing store tests** in `packages/MJCoreEntities/src/__tests__/messaging-bot-store.test.ts`. Replace the tests that set `Values` with tests against a fake `MessagingBotCredentialStore`:
  ```ts
  it('stores a new login through the credential store, in the save transaction', async () => {
      const store = fakeCredentialStore();                 // records calls; StoreCredential returns { ID: 'CRED-1' }
      const bot = await SaveMessagingBotWithCredential(teamsWrite({ BotID: null }), provider, user, store);
      expect(store.StoreCredential).toHaveBeenCalledWith('Azure Service Principal', 'Teams app: Sage',
          { tenantId: 'TENANT', clientId: APP_ID, clientSecret: 'SECRET' }, { provider }, user);
      expect(bot.CredentialID).toBe('CRED-1');
  });
  it('an update with an empty secret keeps the stored secret and renames the credential', async () => {
      const store = fakeCredentialStore({ values: { tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' } });
      await SaveMessagingBotWithCredential(teamsWrite({ BotID: BOT_ID, Name: 'Sage 2', Login: { tenantId: 'T0', clientId: APP_ID, clientSecret: '' } }), provider, user, store);
      expect(store.UpdateCredential).toHaveBeenCalledWith(CRED_ID, { tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' }, user, { provider, name: 'Teams app: Sage 2' });
  });
  it('a failed bot save rolls back: the error propagates from inside the transaction', async () => { /* bot.Save → false; expect rejects; RunInEntityTransaction rollback called */ });
  it('no code outside packages/Credentials sets or parses MJ: Credentials Values', () => {
      // read every *.ts under packages/MJCoreEntities/src/custom/MessagingBots, packages/MJServer/src/operations,
      // packages/MessagingAdapters/src (not __tests__); expect no match of /\.Values\s*=|JSON\.parse\([^)]*\.Values/
  });
  ```
- [ ] **Step 5: Run and see them fail:** `cd packages/MJCoreEntities && pnpm test -- messaging-bot-store`. Expected: FAIL. The function has no `credentials` argument, and the grep finds `credential.Values =` in the store and `parseCredentialValues` in MJServer.
- [ ] **Step 6: Implement the store.**
  - Remove all direct credential entity writes from `messaging-bot-store.ts`, and remove the credential-name check: `StoreCredential` already refuses a duplicate name. If it does not, keep the name check, but read names through `GetCredentialById`/engine data, not `Values`.
  - Keep `DeleteMessagingBotWithCredential`. Deleting the credential entity is not a `Values` read.
  - Rename the `CredentialNameForBot` callers.
  - Build core-entities.
- [ ] **Step 7: Write the failing MJServer and MessagingAdapters tests:**
  - `MessagingBotOperations.test.ts`: `CheckLogin` with `BotID` reads the stored login through `CredentialEngine.GetCredential` with subsystem `Agent Relay`. Mock `@memberjunction/credentials` the way the file mocks other modules. `Save` passes `CredentialEngine.Instance` to the store.
  - `teams-bot-import.test.ts`: a failed `SaveImportedMainBot` logs an error and resolves `undefined`. The env login is not returned.
  - `TeamsBotHost.test.ts`: with no main bot record and a failed import, `Find(null)` is `undefined`. No adapter is made from env values.
- [ ] **Step 8: Run and see them fail**, then implement:
  - In `loginToCheck`, use `ReadMessagingBotLogin(bot, user, CredentialEngine.Instance)` after `CredentialEngine.Instance.Config(false, user, provider)`, and delete `parseCredentialValues`.
  - Remove `FallbackMainLogin`/`syncFallback`/`ENV_MAIN_BOT_ID`.
  - Make `ImportMainBotOnce` log with `LogError` and return `void`.
  - `teams-bot-settings.ts` reads the app ID and secret only from the record login.
  - `SaveImportedMainBot` passes `CredentialEngine.Instance`.
  - Rename the subsystem to `AGENT_RELAY_CREDENTIAL_SUBSYSTEM`.
- [ ] **Step 9: Update `plans/teams-agent-bots.md`** ("Secrets": name `Teams app: <name>`, written through `CredentialEngine`; "Start" step 2: no fallback, the main app is named MJ; "Errors": "The import save fails" → an error in the log, and no main app runs).
- [ ] **Step 10: Build and test** Credentials/Engine, MJCoreEntities, MJServer and MessagingAdapters (`pnpm run build; echo EXIT=$?` and `pnpm test` in each). Then run `npm run check:guards` and `npm run check:naming`.
- [ ] **Step 11: Run IT195 once:** `MJ_INTEGRATION_TEST=1 RUN_MUTATION_TESTS=1 pnpm mj test run "IT195 - Messaging Bots Save, Package and Delete"`. Expected: all MB checks pass.
- [ ] **Step 12: Commit:**
  ```bash
  git add packages/Credentials/Engine/src/CredentialEngine.ts packages/Credentials/Engine/src/types.ts <test files> \
    packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-store.ts packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts \
    packages/MJServer/src/operations/MessagingBotOperations.ts packages/MessagingAdapters/src/teams/*.ts plans/teams-agent-bots.md
  git commit -m "feat(messaging-bots): app logins are read and written through CredentialEngine; env logins are imported once"
  ```

---

### Task 2: Slack in the data model

**Files:**
- Modify: `migrations/v6/V202612030046__v6.3.x__Messaging_Bot.sql`. This migration is only on this branch, so edit it in place: the `CK_MessagingBot_Platform` value list becomes `N'Teams', N'Slack'`, and the `MS_Description` texts of the table, `Platform`, `AppID`, `CredentialID`, `Path` and `AppVersion` name both platforms.
- Modify: `metadata/credential-types/.credential-types.json` (new record) + create `metadata/credential-types/schemas/slack-app.schema.json`
- Modify: `metadata/entities/JSONType-interfaces/IMessagingBotAppSettings.ts` (add `SocketMode?: boolean | null`, and doc lines for the Slack limits)
- Modify: `packages/MJCoreEntities/src/custom/MessagingBots/messaging-bot-rules.ts`, `messaging-bot-input.ts`, `MJMessagingBotEntityExtended.ts`
- Generated (commit): `packages/MJCoreEntities/src/generated/**` changes from CodeGen, and the appended CodeGen block of the migration
- Test: `packages/MJCoreEntities/src/__tests__/messaging-bot-rules.test.ts`, `messaging-bot-input.test.ts` (or the existing files that test them)

**Interfaces:**
- Produces:
  ```ts
  // messaging-bot-rules.ts
  export const CREDENTIAL_TYPE_BY_PLATFORM = { Teams: 'Azure Service Principal', Slack: 'Slack App' } as const;
  export const SLACK_APP_TEXT_LIMITS = { AppName: 35, ShortDescription: 140, LongDescriptionMin: 175, LongDescriptionMax: 4000 } as const; // Slack app manifest limits
  export const SLACK_APP_ICON_SIZE = 512;   // Slack app icons must be 512-2000 px square
  export function IsSlackAppID(value: string | null | undefined): boolean   // /^A[A-Z0-9]+$/
  export function MessagingBotFieldProblems(fields: Pick<MJMessagingBotEntity, 'Platform' | 'AppID' | 'Path'>): MessagingBotFieldError[]
  ```
- `MJMessagingBotEntity['Platform']` becomes `'Teams' | 'Slack'` (generated).
- Slack credential fields: `botToken` (required), `signingSecret` (required), `appToken` (optional). All are secret strings in the JSON schema, in the same form as `azure-service-principal.schema.json`.

- [ ] **Step 1: Write the failing rule tests:**
  ```ts
  it('accepts a Slack App ID for a Slack row and refuses a GUID', () => {
      expect(MessagingBotFieldProblems({ Platform: 'Slack', AppID: 'A0123ABCDEF', Path: 'sage' })).toEqual([]);
      expect(MessagingBotFieldProblems({ Platform: 'Slack', AppID: '00000000-0000-0000-0000-000000000000', Path: 'sage' })[0].Field).toBe('AppID');
  });
  it('names a Slack credential "Slack app: <name>"', () => expect(CredentialNameForBot('Slack', 'Sage')).toBe('Slack app: Sage'));
  it('checks Slack text limits: app name 35, short description 140, long description empty or 175-4000', () => { /* CheckMessagingBotInput with Platform 'Slack' */ });
  ```
  The `'Slack'` literal does not compile until CodeGen runs. Write the tests first, run them, and record the compile failure as the failing run.
- [ ] **Step 2: Run and see them fail:** `cd packages/MJCoreEntities && pnpm test -- messaging-bot`. Expected: a type or assertion failure.
- [ ] **Step 3: Edit the migration and the metadata** as described in "Files". Do not add a second migration.
- [ ] **Step 4: Rebuild the database.** Run `bash <scratchpad>/rebuild-teams-bots-db.sh`. It drops and creates `MJ_6_3_CLEAN_teams_bots`, then runs `mj migrate`, `mj codegen --skipfiles`, `mj sync push --dir=metadata --ci` and `mj codegen --skipdb`. Each step must finish with no error.
- [ ] **Step 5: Read the regenerated diff.**
  - Fold the new `CodeGen_Run_*.sql` lines about the Platform value list into the migration's appended CodeGen block (see `migrations/CLAUDE.md`), then delete the `CodeGen_Run_*.sql` file.
  - Put back metadata files whose only change is a `sync` block: `git show HEAD:<path> > <path>`, for tracked files only.
  - Keep the generated core-entities changes (the `Platform` union and any field docs).
- [ ] **Step 6: Implement the rules**, and make `checkAppID`/`checkAppSettings` in `messaging-bot-input.ts` platform-aware. Run the tests and see them pass.
- [ ] **Step 7: Build and test** MJCoreEntities, then build MJServer and MessagingAdapters. They must still compile: `CREDENTIAL_TYPE_BY_PLATFORM` now has `Slack`. Run `npm run check:guards`, `npm run check:naming` and `npm run check:codegen-tail`.
- [ ] **Step 8: Commit** the migration, the metadata, the schema file, the JSON type, the rules, the tests and the generated core-entities files:
  `git commit -m "feat(messaging-bots): Slack apps in MJ: Messaging Bots, with the Slack App credential type"`.

---

### Task 3: Slack manifest, Slack login check and the 512 px icon

**Files:**
- Create: `packages/MJCoreEntities/src/custom/MessagingBots/slack-app-manifest.ts`, `slack-login.ts`. Export both from the core-entities index, where the other MessagingBots files are exported.
- Modify: `packages/TeamsAppManifest/src/agent-icons.ts`
- Test: `packages/MJCoreEntities/src/__tests__/slack-app-manifest.test.ts`, `slack-login.test.ts`, `packages/TeamsAppManifest/src/__tests__/agent-icons.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // slack-app-manifest.ts
  export interface SlackManifestSlashCommand { Command: string; Description: string; URL: string; }
  export interface SlackAppManifestOptions {
      AppName: string; ShortDescription: string; LongDescription: string | null;
      BackgroundColor: string;            // #RRGGBB
      SendArtifactFiles: boolean; SocketMode: boolean;
      EventsURL: string | null;            // null with SocketMode
      InteractURL: string | null;          // null with SocketMode
      SlashCommands: SlackManifestSlashCommand[] | null;   // All agents app only
  }
  /** Slack's manifest JSON. Keys keep Slack's casing. */
  export interface SlackAppManifest { display_information: {...}; features: {...}; oauth_config: {...}; settings: {...} } // mark vendor keys with `// case-violation-ok-legacy-back-compat: Slack manifest JSON`
  export function BuildSlackAppManifest(options: SlackAppManifestOptions): SlackAppManifest
  export function SlackCreateAppURL(manifest: SlackAppManifest): string  // https://api.slack.com/apps?new_app=1&manifest_json=<encodeURIComponent(JSON)>
  // slack-login.ts
  export type SlackLoginResult = { Success: true; AppID: string; TeamName: string } | { Success: false; Message: string };
  export type FetchFunction = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{ json(): Promise<unknown> }>;
  /** auth.test, then bots.info: returns the App ID of the bot token's app. */
  export async function ReadSlackAppLogin(botToken: string, fetchFn: FetchFunction): Promise<SlackLoginResult>
  // agent-icons.ts
  export async function GetAgentColorIcon(request: AgentIconRequest, size: number): Promise<{ Png: Uint8Array; Source: AgentIconSource }>
  ```
- Manifest content (exact, from the spec):
  - `display_information`: `name`, `description`, `long_description` (only when set) and `background_color`.
  - `features.bot_user`: `{ display_name: AppName, always_online: true }`.
  - `features.app_home`: `{ messages_tab_enabled: true, messages_tab_read_only_enabled: false, home_tab_enabled: false }`.
  - `features.slash_commands`: each command `{ command, url, description, should_escape: false }`, only when `SlashCommands` has items.
  - `oauth_config.scopes.bot`: `app_mentions:read`, `channels:history`, `groups:history`, `im:history`, `chat:write`, `users:read` and `users:read.email`. Add `files:write` when `SendArtifactFiles` is on. Add `chat:write.customize` and `commands` when `SlashCommands` is not null.
  - `settings.event_subscriptions.bot_events`: `app_mention`, `message.im`, `message.channels` and `message.groups`.
  - `settings.interactivity.is_enabled`: true.
  - `settings.socket_mode_enabled`: equals `SocketMode`.
  - `settings.org_deploy_enabled`: false.
  - `settings.token_rotation_enabled`: false.
  - With Request URL: `event_subscriptions.request_url = EventsURL` and `interactivity.request_url = InteractURL`. With Socket Mode, there are no URLs.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  it('builds a Request URL manifest for an agent app', () => {
      const m = BuildSlackAppManifest(opts({ SocketMode: false, EventsURL: 'https://x/api/webhook/slack/apps/sage', InteractURL: 'https://x/api/webhook/slack/apps/sage/interact' }));
      expect(m.settings.event_subscriptions.request_url).toBe('https://x/api/webhook/slack/apps/sage');
      expect(m.settings.socket_mode_enabled).toBe(false);
      expect(m.oauth_config.scopes.bot).not.toContain('commands');
      expect(m.features.slash_commands).toBeUndefined();
  });
  it('a Socket Mode manifest has no URLs', () => { /* request_url undefined, socket_mode_enabled true */ });
  it('adds files:write only with SendArtifactFiles', () => { /* ... */ });
  it('the All agents manifest has the slash commands, commands and chat:write.customize', () => { /* ... */ });
  it('leaves out long_description when it is null', () => { /* ... */ });
  it('SlackCreateAppURL encodes the JSON', () => {
      const url = SlackCreateAppURL(m);
      expect(url.startsWith('https://api.slack.com/apps?new_app=1&manifest_json=')).toBe(true);
      expect(JSON.parse(decodeURIComponent(url.split('manifest_json=')[1]))).toEqual(m);
  });
  it('ReadSlackAppLogin returns the app_id from bots.info', async () => { /* fake fetch: auth.test {ok:true,bot_id:'B1',team:'T'}; bots.info {ok:true,bot:{app_id:'A1'}} */ });
  it('ReadSlackAppLogin returns Slack error code on auth failure', async () => { /* {ok:false,error:'invalid_auth'} → Message 'invalid_auth' */ });
  it('GetAgentColorIcon makes a 512x512 PNG', async () => { /* ReadPngImageSize → 512 */ });
  ```
- [ ] **Step 2: Run and see them fail:** `pnpm test` in MJCoreEntities and TeamsAppManifest. Expected: FAIL (the modules do not exist).
- [ ] **Step 3: Implement** the three units. `ReadSlackAppLogin` sends `Authorization: Bearer <token>` to `https://slack.com/api/auth.test` (POST) and to `https://slack.com/api/bots.info?bot=<bot_id>` (GET). It never logs the token. `GetAgentColorIcon` uses the same source rule and cache key as `GetAgentIcons`, with the size in the cache key.
- [ ] **Step 4: Run the tests and see them pass.** Build both packages. Run `npm run check:guards` and `npm run check:naming`.
- [ ] **Step 5: Commit:**
  `git commit -m "feat(messaging-bots): Slack app manifest, Slack login check and 512 px agent icons"`.

---

### Task 4: Slack apps at runtime

**Files:**
- Create: `packages/MessagingAdapters/src/base/messaging-app-host.ts`, `packages/MessagingAdapters/src/slack/SlackAppHost.ts`, `slack-app-sources.ts`, `slack-app-import.ts`
- Modify: `packages/MessagingAdapters/src/teams/TeamsBotHost.ts` (it extends the base), `packages/MessagingAdapters/src/slack/SlackMessagingExtension.ts`, `SlackAdapter.ts`, `packages/MessagingAdapters/src/index.ts`
- Test: `packages/MessagingAdapters/src/__tests__/SlackAppHost.test.ts`, `slack-app-import.test.ts`, `SlackMessagingExtension.test.ts`, `TeamsBotHost.test.ts` (must pass unchanged)

**Interfaces:**
- Consumes:
  - from Task 1: `ReadMessagingBotLogin`, `MessagingBotCredentialStore`, `SaveMessagingBotWithCredential` and `AGENT_RELAY_CREDENTIAL_SUBSYSTEM`;
  - from Task 2: `CREDENTIAL_TYPE_BY_PLATFORM.Slack` and `IMPORTED_MAIN_BOT_NAME`;
  - from Task 3: `ReadSlackAppLogin`.
- Produces:
  ```ts
  // base/messaging-app-host.ts — the record, queue, build, remove and status logic that TeamsBotHost has today
  export type MessagingAppState = 'Running' | 'Disabled' | 'Failed';
  export interface MessagingAppStatus { BotID: string; Name: string; Path: string | null; State: MessagingAppState; Reason?: string; }
  export abstract class MessagingAppHost<TEntry extends { Record: MessagingAppRecord }> { Start(); Stop(); Refresh(); WhenIdle(); Find(path); get MainApp(); get Apps(); get Status(); protected abstract BuildEntry(record): Promise<TEntry>; protected OnMainChanged(entry: TEntry | null): void; protected MarkFailed(botID: string, reason: string): void; }
  // slack/SlackAppHost.ts
  export interface SlackAppEntry { Record: SlackAppRecord; Adapter: SlackAdapter; SigningSecret: string; SocketClient: SocketModeClient | null; }
  export class SlackAppHost extends MessagingAppHost<SlackAppEntry> { ReportSignatureFailure(path: string | null): void; }
  // SlackMessagingExtension
  RefreshApps(): Promise<void>
  ```
- Health check `Details`:
  - Slack uses the same key and item shape that MJServer's `ReadBotStates` reads from the Teams extension. Look at `ReadBotStates` in `messaging-bot-operation-helpers.ts` and match it.
  - Slack also has `SlashCommands: Array<{ Command: string; AgentName: string }>`, the slash command map of the All agents app.

**Behavior** (spec "MJAPI runtime"):
- **Import once:**
  - `ImportMainSlackAppOnce` runs when no Slack row has a null `AgentID`. It reads `BotToken`/`SigningSecret`/`AppToken` from the settings, else `SLACK_BOT_TOKEN`/`SLACK_SIGNING_SECRET`/`SLACK_APP_TOKEN`.
  - It calls `ReadSlackAppLogin`, then saves the row through `SaveMessagingBotWithCredential` with `CredentialEngine.Instance`. The row has Name `IMPORTED_MAIN_BOT_NAME`, and `AppSettings.SocketMode` is true when `ConnectionMode` is `socket`.
  - On failure it calls `LogError` with no secret, and no app runs.
- **Routes** (HTTP):
  - The All agents app uses `POST {RootPath}`, `POST {RootPath}/interact` and `POST {RootPath}/slash`.
  - Agent apps use `POST {RootPath}/apps/:path` and `POST {RootPath}/apps/:path/interact`.
  - The icon route does not change.
  - Each request is checked with the signing secret of its app. A failure gets 401 and calls `ReportSignatureFailure`. The app's state becomes Failed: "Slack requests fail the signature check. Check the signing secret." A later good request clears this state.
- **Unknown path:** a `url_verification` body for a path with no running app gets `{ challenge }` back with no signature check. Every other request for that path gets 404.
- **Socket Mode:** an app with `AppSettings.SocketMode` and an `appToken` gets its own `SocketModeClient`. Stop it when the app is rebuilt or removed.
- **Agent apps:** `DefaultAgentName` is the agent's name and `LockToDefaultAgent` is true. They take no slash commands. The `SlackAdapter` of an agent app does not set `icon_url`.
- **Extension start:** the extension starts when there are no Slack apps (both routes return 404). It no longer returns `Skipped` when `BotToken`/`SigningSecret` are missing. It still skips with the `ContextUserEmail` placeholder.

- [ ] **Step 1: Write the failing tests** (`SlackAppHost.test.ts`), with fake sources in the style of `TeamsBotHost.test.ts`:
  ```ts
  it('routes a path to its own app and checks that app\'s signing secret', async () => { /* two apps; signed request for 'sage' reaches sage adapter; signed with the other secret → 401 */ });
  it('a bad signature marks the app Failed with the reason; a good one clears it', async () => { /* ... */ });
  it('answers url_verification for a path with no app, and 404 for other requests', async () => { /* ... */ });
  it('a record change rebuilds only that app; Off removes it', async () => { /* ... */ });
  it('a Socket Mode app connects a SocketModeClient and has no route', async () => { /* fake socket client factory */ });
  it('an agent app is locked to its agent and gets no slash commands', async () => { /* adapter settings LockToDefaultAgent true; POST {RootPath}/apps/sage/slash → 404 */ });
  it('reports states and the slash command map in the health details', async () => { /* ... */ });
  ```
  In `slack-app-import.test.ts`: it imports once with the App ID from `ReadSlackAppLogin`; it does not run when a main row exists; a failed `ReadSlackAppLogin` or save logs an error and makes no app. `TeamsBotHost.test.ts` stays as it is.
- [ ] **Step 2: Run and see them fail:** `cd packages/MessagingAdapters && pnpm test`. Expected: FAIL (the modules do not exist).
- [ ] **Step 3: Extract `MessagingAppHost`** from `TeamsBotHost` with no change in behavior. Run `TeamsBotHost.test.ts` and `TeamsMessagingExtension.test.ts`; they must pass.
- [ ] **Step 4: Implement** `SlackAppHost`, `EngineSlackAppSources` (`Platform === 'Slack'` rows from `MessagingBotEngine`, logins through `ReadMessagingBotLogin` with `CredentialEngine.Instance`, changes from both engines as in `EngineTeamsBotSources`), `ImportMainSlackAppOnce`, the routes and the health details in `SlackMessagingExtension`, and `RefreshApps()`.
- [ ] **Step 5: Run all MessagingAdapters tests and build.** Run `npm run check:guards` and `npm run check:naming`.
- [ ] **Step 6: Commit:**
  `git commit -m "feat(messaging-adapters): Slack apps for single agents, with per-app routes, signing secrets and Socket Mode"`.

---

### Task 5: Server operations for both platforms

**Files:**
- Modify: `metadata/remote-operations/types/messaging-bots.types.ts`, `metadata/remote-operations/.messaging-bot-operations.json` (new operation `MessagingBots.GetSlackManifest`, with the same rights as `Save`)
- Modify: `packages/MJServer/src/operations/MessagingBotOperations.ts`, `messaging-bot-operation-helpers.ts`, `messaging-bot-server-context.ts`, `packages/MJServer/src/index.ts`
- Generated (commit): `packages/MJCoreEntities/src/generated/remote_operations.ts`, `packages/ServerBootstrap/src/generated/mj-class-registrations.ts` (and the Angular Bootstrap manifest, if CodeGen changes it)
- Modify: `packages/TestingFramework/integration-test-suite/src/checks/messaging-bots.checks.ts` (new check MB-Slack: Save → Delete for a Slack app)
- Test: `packages/MJServer/src/__tests__/MessagingBotOperations.test.ts`, `messaging-bot-operation-helpers.test.ts`

**Interfaces:**
- Consumes: Tasks 1-4 (`SaveMessagingBotWithCredential`, `ReadMessagingBotLogin`, `BuildSlackAppManifest`, `SlackCreateAppURL`, `ReadSlackAppLogin`, `GetAgentColorIcon`, `SLACK_APP_ICON_SIZE`, `SlackMessagingExtension.RefreshApps`, and the Slack health details).
- Produces (types file):
  ```ts
  export type MessagingBotsPlatform = 'Teams' | 'Slack';
  export interface MessagingBotsPlatformInfo { Platform: MessagingBotsPlatform; Enabled: boolean; EndpointBaseURL: string | null; States: MessagingBotsBotState[]; }
  export interface MessagingBotsGetSetupInfoOutput { Platforms: MessagingBotsPlatformInfo[]; PublisherDetails: MessagingBotsPublisherDetails | null; MissingPublisherFields: string[]; }
  export interface MessagingBotsCheckLoginInput { Platform?: MessagingBotsPlatform | null; BotID?: string | null; AppID?: string | null; TenantID?: string | null; ClientSecret?: string | null; BotToken?: string | null; }
  export interface MessagingBotsSaveInput { /* existing */ Platform?: MessagingBotsPlatform | null; BotToken?: string | null; SigningSecret?: string | null; AppToken?: string | null; Path?: string | null; }
  export interface MessagingBotsAppSettings { /* existing */ SocketMode?: boolean | null; }
  export interface MessagingBotsGetSlackManifestInput { BotID?: string | null; AgentID?: string | null; Name: string; ShortDescription: string; FullDescription?: string | null; SendArtifactFiles?: boolean | null; SocketMode?: boolean | null; }
  export interface MessagingBotsGetSlackManifestOutput { Path: string | null; ManifestJSON: string; CreateAppURL: string; }
  export interface MessagingBotsGetIconInput { AgentID?: string | null; Size?: number | null; }
  ```
  `Platform` is optional and defaults to `Teams`, so today's Teams calls work.
- Server context: `GetSlackExtension`, `GetSlackHealth` and `RefreshSlackApps`, the same shape as the Teams members. `index.ts` wires them through `GetServerExtensionLoader()` with the Slack driver class `SlackMessagingExtension`.

**Behavior** (spec "Remote operations" and "Errors"):
- **`GetSetupInfo`:** one entry for each platform, read from that platform's extension and health.
- **`CheckLogin` Slack:** use `ReadSlackAppLogin(token, fetch)`. A different `app_id` gives "The token belongs to another Slack app." With `BotID`, the token is read through `ReadMessagingBotLogin`.
- **`Save` Slack:**
  - Refuses a bad `AppID`, an `AppID` that another app uses, a `BotToken` that does not start with `xoxb-`, and an `AppToken` that does not start with `xapp-` when `SocketMode` is on.
  - Checks the texts against the Slack limits.
  - A new app's `Path` must be valid and free. Else: "The path is taken. Make the manifest again."
  - Login values are `{ botToken, signingSecret, appToken }`. An empty value on an update keeps the stored value.
  - After a save, refresh the Slack apps with `RefreshSlackApps`, the same way Teams is refreshed.
- **`GetSlackManifest`:**
  - A new app gets `MakeBotPath(agentName, takenSlackPaths)`, or a null path for All agents. An existing app keeps its path.
  - Request URL mode needs `EndpointURL(...)` to start with `https://`. Else: "MJAPI has no public HTTPS address. Use Socket Mode, or set MJAPI_PUBLIC_URL."
  - Background color: the App listing `AccentColor`, else `DEFAULT_ICON_ACCENT`.
  - The All agents app gets the slash commands from the Slack health `SlashCommands`, with `URL` = `{EndpointBaseURL}/slash` and `Description` = `Ask <AgentName>`.
- **`BuildAppPackage`** for a Slack row: "Slack apps have no app package. Use the manifest."
- **`GetIcon`:** `Size` 512 uses `GetAgentColorIcon(..., 512)`. Any other value, or no value, keeps 192.

- [ ] **Step 1: Write the failing operation tests.** Cover each Slack `Save` check; a path collision; Slack `CheckLogin` with a faked `fetch` (good, `invalid_auth`, another app); `GetSlackManifest` for a new agent app, the All agents app, Socket Mode, and the no-HTTPS error; `GetSetupInfo` with both platforms; `BuildAppPackage` refusing a Slack row; `GetIcon` with `Size` 512; and a Slack save that calls `RefreshSlackApps`. Example:
  ```ts
  it('Save refuses a Slack bot token that is not xoxb-', async () => {
      const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ BotToken: 'xapp-1' }), context());
      expect(result.Output?.Errors).toContainEqual({ Field: 'BotToken', Message: expect.any(String) });
  });
  ```
- [ ] **Step 2: Run and see them fail:** `cd packages/MJServer && pnpm test -- MessagingBot`.
- [ ] **Step 3: Change the types and the operation metadata.** Then run, from the repo root, `pnpm mj sync push --dir=metadata --ci` and `pnpm mj codegen --skipdb`. Put back files whose only change is a `sync` block. Keep the generated `remote_operations.ts` and class-registration manifests.
- [ ] **Step 4: Implement the operations, helpers, context and `index.ts` wiring.** Keep each function to about 40 lines; a Slack-only helper file is fine (`messaging-bot-slack-operations.ts`).
- [ ] **Step 5: Add the integration check** MB-Slack: Save a Slack app (valid-looking App ID `A0TESTAPP01`, `xoxb-test`, `test-secret`) → its credential exists → Delete → both rows are gone.
- [ ] **Step 6: Run the tests and build** MJCoreEntities, MJServer and integration-test-suite. Run IT195 once (the command in Task 1). Run `npm run check:guards` and `npm run check:naming`.
- [ ] **Step 7: Commit:**
  `git commit -m "feat(messaging-bots): Slack in the MessagingBots operations, and the GetSlackManifest operation"`.

---

### Task 6: The Agent Relay app, the Teams page, and the new words

**Files:**
- Create: `metadata/applications/.agent-relay-application.json` (spec "The app"; a `primaryKey` from `uuidgen`; nav items with `ResourceType: "Custom"`)
- Modify: `metadata/applications/.communication-application.json` (remove the Chat Apps nav item)
- Create: `packages/Angular/Explorer/dashboards/src/AgentRelay/agent-relay-teams-resource.component.ts`, `agent-relay-slack-resource.component.ts`, `agent-relay.module.ts` (or add them to an existing dashboards module; follow how `communication-dashboards.module.ts` declares and exports)
- Delete: `packages/Angular/Explorer/dashboards/src/Communication/communication-chat-apps-resource.component.ts` (and its module and public-api entries)
- Modify: `packages/Angular/Generic/messaging-bots/src/lib/*.ts` (a `Platform` input on `mj-messaging-bot-list`, the panels and the actions; the word changes everywhere)
- Modify: `packages/Angular/Explorer/core-entity-forms/src/lib/custom/AIAgents/ai-agent-form.component.html` and `publish-to-teams-button.component.ts` (texts "Add to Teams" / "In Teams")
- Generated (commit): `packages/Angular/Bootstrap/src/generated/mj-class-registrations.ts`, if the resource classes change it
- Test: `packages/Angular/Generic/messaging-bots/src/lib/*.test.ts`, new `ui-words.test.ts`

**Interfaces:**
- Produces:
  - `@Input() Platform: MessagingBotsPlatform = 'Teams'` on `mj-messaging-bot-list`. The list reads `GetSetupInfo().Platforms` for its platform and shows only rows of its platform.
  - `PLATFORM_TEXTS: Record<MessagingBotsPlatform, PlatformTexts>` in a new `platform-texts.ts`. It holds every platform-specific string (header line, add button, remove text, "not in X yet", state words). Task 7 fills in the Slack entry; Task 6 puts in Slack placeholders that are real final texts from the spec.
- The resource components: `AgentRelayTeamsResource` and `AgentRelaySlackResource` (`@RegisterClass(BaseResourceComponent, ...)`), with page chrome as the Chat Apps resource has today. `Title` is "Microsoft Teams" / "Slack". `Subtitle` is the spec header line.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  // ui-words.test.ts — reads the .ts sources of src/lib (templates are inline) and platform-texts.ts
  it('shows no "bot" or "publish" word to users', () => {
      const text = userVisibleStrings();   // string literals and template text, without imports, selectors, class names, entity/operation keys
      const hits = text.filter((s) => /\bbots?\b|\bpublish/i.test(s.replace(/Azure Bot|Bot User OAuth Token/g, '')));
      expect(hits).toEqual([]);
  });
  // bot-row-view.test.ts
  it('a Teams row menu has Edit, Copy endpoint URL, Download Teams app, Turn off, Remove from Teams', () => { /* ... */ });
  it('the All agents row shows "All agents" as its agent', () => { /* ... */ });
  ```
- [ ] **Step 2: Run and see them fail:** `cd packages/Angular/Generic/messaging-bots && pnpm test`.
- [ ] **Step 3: Implement** the word changes, the `Platform` input, the resource components and the app metadata. Remove the Chat Apps resource. Run `pnpm mj sync push --dir=metadata --ci` for the app metadata, then put back the `sync` blocks.
- [ ] **Step 4: Build** ng-messaging-bots, the Explorer dashboards and core-entity-forms. Run `npm run check:ui`, `npm run check:guards` and `npm run check:naming`.
- [ ] **Step 5: Commit:**
  `git commit -m "feat(explorer): Agent Relay app with the Microsoft Teams page; Chat Apps leaves Communication"`.

---

### Task 7: The Slack page and the Slack panels

**Files:**
- Modify: `packages/Angular/Generic/messaging-bots/src/lib/` — `platform-texts.ts`, `publish-steps.ts` (step rules for each platform), `messaging-bot-publish-panel.component.ts`, `messaging-bot-connect-step.component.ts`, `messaging-bot-connection.component.ts`, `messaging-bot-app-fields.component.ts`, `messaging-bot-install-step.component.ts`, `messaging-bot-edit-panel.component.ts`, `bot-row-view.ts`, `bot-actions.ts`, `messaging-bot-form.ts`
- Create: `messaging-bot-slack-app-step.component.ts` (step 2 of the Slack panel)
- Modify: `ai-agent-form.component.html` / `publish-to-teams-button.component.ts` (also **Add to Slack** / **In Slack**)
- Test: `publish-steps.test.ts`, `bot-row-view.test.ts`, `messaging-bot-form.test.ts`, `bot-actions.test.ts`

**Interfaces:**
- Consumes: Task 5 operations (`GetSlackManifest`, `CheckLogin` and `Save` with `Platform: 'Slack'`, `GetIcon` with `Size: 512`), and Task 6 `Platform` input and `PLATFORM_TEXTS`.

**Behavior** (spec "Add panel for Slack", "Edit panel", "Platform page"):
- **Step 2 (Slack app):**
  - The fields and their limits.
  - The Request URL / Socket Mode choice.
  - **Create in Slack** calls `GetSlackManifest` and opens `CreateAppURL` with `window.open(url, '_blank', 'noopener')`.
  - **Copy manifest** and **Download icon** (512).
  - The step texts.
  - The panel keeps the returned `Path` for `Save`.
- **Step 3 (Connect):** App ID, Signing Secret, Bot User OAuth Token, and the app-level token with Socket Mode. **Check login**; **Save and start**.
- **Step 4 (Done):** the live state and **Open in Slack**.
- **Continue rules:**
  - Step 2 needs a valid name and short description, and a long description that is empty or within 175-4000.
  - Step 3 needs an App ID in Slack format, a signing secret, and a token that starts with `xoxb-`. With Socket Mode it also needs a token that starts with `xapp-`.
- **Slack row menu:** Edit, Copy request URL, Open in Slack (`https://api.slack.com/apps/<AppID>`), Download icon, Turn off/Turn on, Remove from Slack.
- **Edit panel (Slack):**
  - The secrets show as "Saved" with **Replace**.
  - **Copy manifest**, **Open in Slack** and **Download icon**.
  - The note: "Slack does not update an app from MJ. To change the name, the description or the URLs, paste the new manifest in Slack under App Manifest."
  - The remove text from the spec.

- [ ] **Step 1: Write the failing tests:**
  ```ts
  it('Slack step 3 needs xoxb- and, with Socket Mode, xapp-', () => {
      expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1' }))).toBe(true);
      expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1', SocketMode: true, AppToken: '' }))).toBe(false);
  });
  it('Slack step 2 refuses a long description of 1-174 characters', () => { /* ... */ });
  it('a Slack row menu has Open in Slack and Download icon, and no Download Teams app', () => { /* ... */ });
  it('Remove from Slack says the Slack app stays in Slack', () => { /* ... */ });
  ```
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement** the Slack components and logic. Use `mjButton`, design tokens, and no router imports.
- [ ] **Step 4: Build** ng-messaging-bots, the dashboards and core-entity-forms. Run `npm run check:ui`, `npm run check:guards` and `npm run check:naming`. Run the `ui-words.test.ts` again.
- [ ] **Step 5: Commit:**
  `git commit -m "feat(ng-messaging-bots): the Slack page, the Add an agent to Slack panel and the Slack edit panel"`.

---

### Task 8: Docs, regression test, changeset and final checks

**Files:**
- Modify: `plans/teams-agent-bots.md`. Its Explorer section points to `agent-relay.md` and uses the new words. Its "Out of scope" Slack line goes; the remote operations table matches Task 5.
- Modify: `packages/MessagingAdapters/README.md`, `packages/MessagingAdapters/SETUP_GUIDE.md`. Slack and Teams apps are set up in Agent Relay. `.env` values are imported once. Show the Slack routes and the Slack App credential.
- Modify: `packages/Angular/Generic/messaging-bots/README.md`
- Modify: `metadata-optional/regression-test/tests/regression/.T156-communication-chat-apps.json`
  - Keep the record and its `primaryKey`.
  - Change the goal and criteria: open Agent Relay > Microsoft Teams, and see **Add an agent to Teams** and the apps table, with no error.
  - Rename `Name` to `T156 - Agent Relay Teams Page`, and `git mv` the file to `.T156-agent-relay-teams.json`. Update the suite member reference.
  - Run `pnpm run check:regression-suite`.
- Modify: `.changeset/teams-agent-bots.md`. Bump: minor. List every changed package (Credentials engine, core-entities, MessagingAdapters, server, TeamsAppManifest, ng-messaging-bots, dashboards, core-entity-forms, integration-test-suite, server-bootstrap). Add one paragraph that describes Agent Relay, Slack apps and the credential rules.

- [ ] **Step 1:** Update the docs and the changeset (current state only, no history).
- [ ] **Step 2:** Update T156 and run `pnpm run check:regression-suite`.
- [ ] **Step 3:** Build every changed package. Run `pnpm test` in each. Run `npm run check:guards`, `npm run check:standards`, `npm run check:naming`, `npm run check:ui` and `npm run check:changeset`. Report the counts.
- [ ] **Step 4:** Run IT195 once (the command in Task 1).
- [ ] **Step 5: Commit:**
  `git commit -m "docs(agent-relay): setup guides, regression test and changeset for Agent Relay"`.

---

## After the plan

These need the user. They are not part of a task:

1. Restart MJAPI 4001 and Explorer 4200 on the final build.
2. Run the live test from the spec ("Tests > Live test").
3. Run the full deterministic integration tier.
