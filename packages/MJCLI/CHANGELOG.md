# Change Log - @memberjunction/cli

## 6.3.0-edge.9

### Minor Changes

- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

- 5bed7dd: Explicit access grants for AI agents, AI skills, MCP server connections and file storage accounts:
  - Agent, skill, MCP server connection and file storage account permissions get a grant type: `Everyone`, `Role` or `User`. Access comes from explicit grants, plus the record owner, Owner-type users and the system user. `Everyone` grants apply to signed-in users, not anonymous ones.
  - The migration writes explicit rows for existing records so current access carries over, and shipped agents and skills carry `Everyone` grants in metadata. Related row-level security filters use the same rule.
  - When a new permission row sets only `UserID` or `RoleID`, the server sets `Type` to match. A saved grant can't be moved to another record.
  - Creators of new MCP connections and storage accounts get a grant row, saved together with the record.
  - Deleting a storage account or an AI skill also deletes its permission rows in the same transaction.
  - Open App installs, upgrades and `mj sync push` give catalog agents and skills that arrive with no permission rows an `Everyone` grant and a deprecation warning. When the records can't be read reliably, the step is skipped with a warning.
  - Default permissions for the `UI` role are updated in metadata.
  - The agent, skill and storage permission panels show and offer `Everyone` grants.

  Upgrade notes:
  - A record with no permission rows is available only to its owner, Owner-type users and the system user.
  - Grants on shipped agents and skills can be changed by Owner-type users and the system user. Grants on MCP connections and storage accounts can also be changed by users who hold modify (MCP) or write (storage) access through a grant; they can only grant access they hold themselves, and only Owner-type users and the system user can change `Everyone` grants. Entity-level permission on the permission tables alone is not enough.
  - MCP connection access comes only from explicit grants, ownership, Owner-type users and the system user.
  - Voice sessions always run through a co-agent (the shipped Realtime Co-Agent unless another is configured). An agent pinned to a web widget after the upgrade therefore needs grants for the widget's guest role (`Widget Guest`) on the agent, its co-agent and its parent agents. Colleague agents listed in a co-agent's configuration that were open to everyone before the upgrade also need a grant for the guest role. Widget guests are anonymous, so `Everyone` grants do not reach them.

- bb702c3: Flow agents are treated as graphs that run with data, not as agents people chat with.
  - New Flow agents default to `InvocationMode: 'Sub-Agent'`, and the Flow agents MJ ships are set to it, so they are no longer offered in the chat agent picker, @mentions or agent discovery. The Workflows page, schedules, record triggers, parent agents and the CLI still run them, and an author's explicit `Any` is kept.
  - A Flow that runs on the task-graph dispatcher now receives the payload it was started with. It used to be dropped, so a scheduled Flow's starting payload reached none of its steps. The Workflows page's Run dialog now sends its starting payload as the run's payload (and still as its data).
  - A dispatched prompt step can read the run's data by name (`{{ email }}`), as an in-run one could, so the first prompt of a record-triggered Flow can see the record.
  - A Flow's prompts read the same data whether the Flow runs inside an agent run or on the task-graph dispatcher: `payload` and `_CURRENT_PAYLOAD` can both be read by field and print as JSON, and a prompt-bodied `ForEach` or `While` receives its item as a value rather than as text.
  - `mj ai agents run` takes `--payload '<json>'` or `--payload-file <path>`, so a Flow can be run with its inputs and no prompt.
  - Agent Manager and the citizen-builder template now put a Loop agent in front of a Flow when people should start it from chat.

### Patch Changes

- df02284: `mj ai agents run --timeout` is now enforced; it was accepted and ignored. When it elapses the run is cancelled, and the command exits with an error that names the run. The documented default is five minutes, so pass a larger `--timeout` for an agent that takes longer.
- 6eaf076: The Anthropic provider can now use an API key that is not scoped to a workspace. Anthropic rejects such a key's requests unless they name a workspace, so the provider sends the `anthropic-workspace-id` header when `ANTHROPIC_WORKSPACE_ID` or the `workspaceId` setting is set. The agent builder template passes `ANTHROPIC_WORKSPACE_ID` from `.env` to the API.
- 5db905b: Consistent handling of encrypted fields in record change history, snapshots, restores and archives:
  - One shared rule for encrypted (`Encrypt = true`) fields, including fields inherited through IS-A, in `MJ: Record Changes` (`FullRecordJSON`, `ChangesJSON`, `ChangesDescription`) on create, update and delete. Values are stored in their stored encrypted form or as the `[!ENCRYPTED$]` placeholder. Empty values are left as they are.
  - Version label snapshots store encrypted fields in their stored encrypted form, so labels can restore them. A label restore reads the stored snapshot on the server (still leaving out fields the user may not read) and decrypts fields that are marked Encrypt, including fields inherited through IS-A. A field that is no longer marked Encrypt keeps its current value and is reported when its snapshot value is in stored encrypted form. Restores never write the placeholder or a value that can't be decrypted: those fields keep their current value and are listed in the result and in the restore audit record.
  - The record changes and form restore UIs skip only the placeholder; values in their stored encrypted form are restored.
  - Archive documents, including cascade batches of dependent records, store encrypted fields in their stored encrypted form. Archiving fails instead of storing the placeholder. Archive documents record which fields were encrypted (`encryptedFields`), and restores decrypt only those fields; other values are written as they are. Documents written before this was recorded decrypt only fields that are marked Encrypt now. A placeholder or a value that can't be decrypted leaves the field unchanged and is listed in the result (`FieldsNotRestored`, `Warning`) and in the restore action's message.
  - External change detection decrypts inherited encrypted fields before comparing, and logs the entity and field name when a value can't be decrypted.
  - New `mj encrypt scrub-record-changes` command (dry run by default, `--commit` to apply) and a matching action bring existing history rows in line. Rows that can't be read are reported as failed with their IDs. Enabling encryption on a field runs the same step, and works with keys stored in environment variables.

  Upgrade notes:
  - `BaseArchiveDriver.BuildArchiveDocument` is now async. Custom archive drivers that call it must `await` it.
  - Archive files and version label snapshots written by earlier versions keep their original content; the scrub command covers `MJ: Record Changes` only.
  - `mj encrypt scrub-record-changes --commit` can't be undone. Take a database backup first.

- 3c8f155: `mj app upgrade` can now run its package step and its database step separately, matching `mj app install` for Docker workflows. `--packages-only` updates only `package.json`, the lockfile, `mj.config.cjs`, and `angular.json` for the app and any required dependencies, opening no database connection (pass the app's repository URL or local folder, or `--source <url|folder>` alongside the app name). `--database-only` runs new migrations, updates the Open App record and dependency records, runs post-upgrade hooks, and records upgrade history without modifying any files or running a package manager. The two flags cannot be combined. The engine exports `UpgradeAppPackages` (taking `PackageStepContext`) and adds `PackagesOnly`, `DatabaseOnly`, `Source`, and `Subpath` to `UpgradeOptions`.
- cfc8a03: Pin host `@memberjunction/*` packages in package-manager overrides during Open App install and upgrade when the host pins an exact MemberJunction version, and update `mj bump` so it also updates exact `@memberjunction/*` override pins in `pnpm-workspace.yaml`. Prevents Open Apps that declare wider MemberJunction version ranges from installing a second copy of `@memberjunction/core`, `@memberjunction/global`, or other host MemberJunction packages alongside the host version.
- 7022a14: `mj migrate` and `mj doctor` now say when the configured SQL Server database does not exist. SQL Server reports a missing database as a failed login, so the commands used to blame the credentials. After a login failure they make one short connection to `master` with the same login to tell a missing database, a database the login cannot open, and a wrong password apart.
- fdd066b: Sign-in, authorization and server default updates:
  - One shared rule for how the built-in system and anonymous users are handled on every sign-in path: MJServer, the MCP server, the A2A server and API keys.
  - API key and magic-link invite records are created and changed through the server's own services.
  - New `userHandling.requireVerifiedEmail` setting. It is on in the config a new install starts from, the server logs a warning at startup when it is off, and `guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md` covers provider setup.
  - Consistent authorization checks across a set of GraphQL resolvers and remote operations.
  - Read limits: `MaxViewRows` defaults to 100,000, `MaxQueryRows` (10,000) applies to ad-hoc SQL, `0` turns a row limit off (the byte limit still applies), and errors name the limit that applied.
  - Rate limiting is on by default, with a per-IP limit and a per-user GraphQL limit applied after sign-in. `rateLimiting.trustProxy` sets Express's `trust proxy` for deployments behind a load balancer.
  - `StrictBoolean()` in `@memberjunction/config` replaces `z.coerce.boolean()` in config schemas.
  - New package `@memberjunction/nunjucks-sandbox`, used by every package that renders Nunjucks templates. `@memberjunction/templates` keeps its existing exports.

  Upgrade notes:
  - The user named in `scheduledJobs.systemUserEmail` is the system user. It can't sign in with a token or use an API key. If an install set a real person's address there, change it to a dedicated address.
  - Config booleans accept `true`/`false`, `1`/`0`, `yes`/`no`, `y`/`n` and `on`/`off`, in any case. Any other value stops the server at startup with a message naming the setting. `ENABLE_INTROSPECTION=1` or `ENABLE_INTROSPECTION=TRUE` now turns introspection on; before, only the exact value `true` did.
  - Rate limiting is on by default. Behind a load balancer or proxy, set `rateLimiting.trustProxy` so each client gets its own allowance.
  - Prompt run options that change how a prompt runs (system prompt, model or configuration overrides, response format, validation and logging options) need Update permission on `MJ: AI Prompts`.

- bf182b1: Harden template compilation, action authorization, transport boundaries, entity write policies, and runtime resource limits across MJ core packages:
  - **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) on `{% AIPrompt %}` tags; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts (such as agent/voice prompts) to render for widget guests and non-template-reader users; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
  - **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions (supporting `RunNestedAction` for fixed server-declared helper actions, schema-declared child→parent wrappers, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; backfill NULL-owner shipped scheduled jobs to the system user on startup (even when `scheduledJobs.systemUserEmail` names a custom user), auto-assign ownership when an Owner activates an ownerless shipped job, run scheduler ticks and task-graph passes as fresh action roots (`RunAsActionRoot`), and refuse ownerless execution and non-Owner hijacking of other users' jobs; support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
  - **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (admins now require a valid tenant header when multi-tenancy is enabled for tenant-scoped entities, while unscoped shared core entities remain readable without a tenant context); guard all four `IntegrationDiscoveryResolver` mutations and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations via `RequireAdministrativeAccess` (**note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which now require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while still allowing Owners to revoke deactivated users' keys; add `Owner`-only server guards on core configuration entities (with system-user bookkeeping for MCP `LastSyncAt`) and entity-permission-backed template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
  - **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting deduplicated server-side warnings via `WithoutDiagnosticCapture`; redact raw database driver errors and unmarked application resolver errors (`"The operation failed."`) across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/conflict/`REMOTE_BROWSER_REFUSED`/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification; keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true` or implied by `inviteOnly: true`), treat local-dev tokens as verified internal identities, keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); require verified-sender authentication evidence on inbound email wake triggers; keep `<mj-react-component>` defaulting to `'in-realm'` with opt-in `'iframe-opaque'` and approval-gated isolation policy; add `usage` and read-limit (`limits.resourceGuards`) settings, with default limits per user per day of `$10` of direct AI use (`usage.DailyCostUsd`, which also counts the user's agent runs) and `100` message recipients (`usage.DailyRecipients`) (**upgrade note:** both are on by default; raise them in `mj.config.cjs`, see "Usage and read limits" in the MJServer README), token/model-price-based daily AI usage reservations across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags (exempting system-key callers consistently), multi-channel recipient policy and daily caps on `send-single-message` (with a standalone default policy for CLI hosts), and request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) with `ServerOperationScopeManager.RunWithUnboundedRead` for trusted server scans and full-refresh fallback for differential cache overflow; gate the CodeGen database pool behind Runtime Schema Update enablement and verify read-only/ad-hoc pools independently; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities; add a reusable multi-principal live verification harness (`scripts/security/live-security-verification.mjs`).

- Updated dependencies [8da4f27]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [df02284]
- Updated dependencies [45830d2]
- Updated dependencies [6947cdb]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [f343fae]
- Updated dependencies [44ac492]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [3c8f155]
- Updated dependencies [cfc8a03]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [67c25a3]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [8560651]
- Updated dependencies [48ba4c7]
- Updated dependencies [b1ad22f]
- Updated dependencies [7117c9a]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
  - @memberjunction/metadata-sync@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core-entities-server@6.3.0-edge.9
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ai-cli@6.3.0-edge.9
  - @memberjunction/codegen-lib@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.9
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.9
  - @memberjunction/testing-engine@6.3.0-edge.9
  - @memberjunction/record-cloning@6.3.0-edge.9
  - @memberjunction/ai-engine-base@6.3.0-edge.9
  - @memberjunction/open-app-engine@6.3.0-edge.9
  - @memberjunction/encryption@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/config@6.3.0-edge.9
  - @memberjunction/db-auto-doc@6.3.0-edge.9
  - @memberjunction/installer@6.3.0-edge.9
  - @memberjunction/query-gen@6.3.0-edge.9
  - @memberjunction/standards@6.3.0-edge.9
  - @memberjunction/ai-agent-harness@6.3.0-edge.9
  - @memberjunction/testing-cli@6.3.0-edge.9
  - @memberjunction/aiengine@6.3.0-edge.9
  - @memberjunction/teams-app-manifest@6.3.0-edge.9
  - @memberjunction/work-queue-engine@6.3.0-edge.9
  - @memberjunction/redis-provider@6.3.0-edge.9
  - @memberjunction/cli-core@6.3.0-edge.9
  - @memberjunction/diagnostics@6.3.0-edge.9
  - @memberjunction/sql-converter@6.3.0-edge.9
  - @memberjunction/dynamic-packages@6.3.0-edge.9
  - @memberjunction/sqlglot-ts@6.3.0-edge.9
  - @memberjunction/work-queue-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- a44b618: Add MJ Bench core infrastructure (`mj-bench/` store, Draft 2020-12 schemas, immutable `mj-bench-v1.0.json` manifest, declarative `MJ: AI Configurations`, configuration-aware preferred model selection in `BaseModelRunner`, `AIConfigurationID` and judge configuration execution binding, `MJBenchEngine`, `mj test bench` CLI subcommands, Testing Workbench `MJ Bench` tab, and release-cut gate workflow) and fix three UI polish defects in the Testing Workbench (`0 / 0` canary coverage display, `EVALUATION` score pill clipping, and `Eval Architect` drawer bottom clearance).
- e0e6006: Add unified `WorldManifest` schema, validator, additive OpenApp DAG composer, `{{world.*}}` variable resolver, and Node IO subpath; add `PlaywrightTestDriver` and `metadata/test-types/.playwright-test-type.json`; add fail-safe `IntegrationTestDriver` `noTeardown` mode (`MJ_ESTATE_CERTIFICATION=1` / `MJ_IT_NO_TEARDOWN=1`); register all 26 Core MJ `packages/IntegrationTests/world/*.mjs` seeders in `world-modules`; wire `docker/regression/world-vars.mjs`; wire `EvaluateSuiteSkipGate` into `mj test run`; and add `mj test estate-certify` CLI command with SHA-bound receipts and opt-in release certification workflow documentation.

### Patch Changes

- 968b551: Finish #5517 by having `mj app enable` refresh the managed Open App client bootstrap block in MJExplorer's `class-registrations-manifest.ts` (and `public-pages.generated.ts`) from the freshly updated `mj.config.cjs`, restoring imports that were commented out while the app was Disabled. Also close two upgrade rollback gaps in `@memberjunction/open-app-engine`: snapshot Explorer's generated manifest/public-pages files alongside package files during upgrade, and catch `BumpPrefixedDependencies` errors in `HandlePackageInstallation` so written `package.json` files are rolled back cleanly.
- 89b1eeb: Add PostgreSQL support (including SSL and token auth) and clean pool teardown to `@memberjunction/ai-cli`, await action execution log persistence before provider shutdown, and allow runtime CLI commands (`mj queue *` and `mj ai *`) to authenticate with `DB_USERNAME`/`DB_PASSWORD` (`DB_USER` is accepted as an alias) without requiring `CODEGEN_DB_*` credentials. These commands send the user identity that row-level security policies check, keep running when PostgreSQL drops an idle connection, and refuse to mix the runtime and CodeGen logins. `mj ai` follows `dbEncrypt` and `dbTrustServerCertificate` on SQL Server, where it used to always trust the server certificate. The `mj.config.cjs` in the MJ repo turns an unset `DB_TRUST_SERVER_CERTIFICATE` into `false`, as `mj migrate` does, so a server with a self-signed certificate now needs `DB_TRUST_SERVER_CERTIFICATE=1`; the error says so.
- eedf365: Add Contract C Slice C/S-1 inert Harbor task bundle interoperability: `@memberjunction/testing-harbor` with strongly-typed `task.toml` parsing and validation, deterministic length-prefixed SHA-256 `taskDigestSha256` calculation, safe `reward.json` / `reward.txt` parsing, strict path-traversal/symlink/hardlink/archive-bomb defenses (including bounded pure-TS tar/tar.gz decoding), `MJ: Tests` `Configuration.harbor` import/export mapping, `mj harbor` CLI commands, and the standalone L1/L2 `<mj-harbor-import-preview>` widget using semantic `--mj-*` tokens and `mjButton` with zero untrusted code execution.
- f6f497a: Fix nine PostgreSQL runtime, migration-converter, CodeGen, workspace, and durable-execution bugs while maintaining full SQL Server parity:
  - **PG-BUG-01 (`SqlLogger` & `PostgreSQLDialect`)**: Use dialect-aware `sql-formatter` (`postgresql` vs `tsql`), comment/string-aware T-SQL `BEGIN`/`END` post-processing, collision-free placeholder masking, and lexically sound `EscapeFlywayStringInterpolation` for dollar-quoted scalar strings and `DO`/`AS` bodies.
  - **PG-BUG-02 & PG-BUG-09 (`SQLConverter`, `SQLGlotTS`, `MJCLI`)**: Emit quoted schema creation headers when converting `--split --schema <app>`, preserve `${flyway:defaultSchema}`, add scope- and schema-aware `BOOLEAN` `1`/`0` literal coercion across `INSERT ... SELECT`, `UNION`/`EXCEPT`/`INTERSECT`, `UPDATE`/`DELETE` joins, `ISNULL`/`COALESCE`, CTEs, correlated subqueries, and incremental cross-file DDL delta tracking without future-migration leakage.
  - **PG-BUG-03, PG-BUG-04 & PG-BUG-08 (`CodeGenLib`)**: Preserve `AllowsNull = false` on virtual entity primary keys and soft PKs, recognize materialized views (`relkind IN ('v','m')`), harden case-insensitive/escaped `excludeTables`/`excludeSchemas` matching, detect base views missing newly-added physical table columns on PostgreSQL (`relkind = 'r'`), honor `baseViewExcludedFields` with `extraBaseTableColumns`, and keep `EntityField` sequence aligned after `ALTER TABLE ADD COLUMN`.
  - **PG-BUG-05 (`MJCLI` `dev-workspace`)**: Respect `0.x` semver compatibility lines, prune excluded-importer and family-shadowed transitive subgraphs in both pnpm and npm lockfiles, and lift same-line resolutions within voting members so direct overrides never downgrade required transitive exports.
  - **PG-BUG-06 (`SplitTests`, `MJCore`)**: Persist `SplitTestEngine.RecordExposure` events when `MJ: Engagement Events` sets `AllowCreateAPI = false` through full `BaseEntity.Save()` via a database-provider-only `AllowServerInternalCreate` / `AllowServerInternalUpdate` gate (keeping external GraphQL `AllowCreateAPI = false` closed), preserving Deny-wins role `CanCreate` + API-key scope, Create FLS suppression, Create RLS, validation, hooks, least-privilege stored procedures (`spUpdateSplitTestAssignment` + `spCreateEngagementEvent`), `RecordChange` audit history, transaction-scoped advisory/applock serialization, and post-commit privacy scrubbing.
  - **PG-BUG-07 (`MJExplorer`)**: Declare direct `decimal.js` and `react-aria` dependencies in `packages/MJExplorer/package.json` for strict pnpm workspaces.
  - **PG-PARITY-01 (`MJCore`, `TaskGraph`, `MJServer`)**: Enable `TaskGraphDispatcher` and `MJServerWorkQueueProviderSource` on PostgreSQL via `CreateIndependentInstance` / `ReleaseIndependentInstance`, drain nested transactions on release, serialize/drain task heartbeats, release failed execution providers before acquiring failure providers, guard `Stop()` during startup/recovery, and duck-type `mssql.ConnectionPool`.

- 4e81ce2: Fix `mj migrate convert --split` dropping mj-sync log save blocks when comments contain apostrophes, `EXEC` mentions, trailing notes, or block comments between `-- Save` and `DECLARE`, when multi-line string literals contain `GO` lines, or when stored query literals mention `sp_executesql` or `SERVERPROPERTY` (#7732).
- 7e8675f: MJAPI starts after `mj migrate` on a new or upgraded database, without a manual `mj rls reconcile` (#8237).
  - `mj migrate` now rebuilds field-level security rows and native RLS policies after a successful run, also when no migration was pending. It never drops a policy. It exits non-zero when the rebuild fails, and warns when the migration login is not in the RLS bypass role.
  - New read-only command `mj rls check`: it runs the MJAPI startup RLS check with the MJAPI login, and exits non-zero when MJAPI would refuse to start.
  - PostgreSQL: the policy and view digests no longer depend on the session `search_path`. Migration `V202612282155` corrects the digests that earlier migrations stamped with the core schema in `search_path`.

- 235b9fe: MJ Bench v1.1: add Model, Model-Family, and Blended Config benchmarking (`configKind`, `vendor`, `modelFamily`, `modelsUsed`, zero-boilerplate `--model`/`--models`/`--family` runtime pinning, opt-in Model Family presets under `metadata-optional/mj-bench/`, and Kind/Vendor filter pills & provenance in the Benchmarks UI) and integrate direct `MJBenchEngine` `inconclusive` verdict classification (exit code `2`), empirical variance calibration (`mj test bench calibrate` / `--calibrate N`), and `--advisory` shadow-mode release gating.
- 1bb8485: Check already-installed dependent apps' recorded version ranges before upgrading an Open App, refusing the upgrade without `--force` and emitting a warning when `--force` is specified. Added `--force` flag to `mj app upgrade` to match `mj app remove`.
- a44c6d3: Harden the PostgreSQL migration converter toolchain across both the split/AST (`mj_postgres.py`, `MJPostgresTranspiler`, `MigrationConverter`) and legacy rule-based (`SQLConverter` rules) paths:
  - Translate `SWITCHOFFSET`, clamp `DATETIME2` / `DATETIMEOFFSET` precision to PostgreSQL's 6-digit limit (mapping `CAST(... AS DATETIME2)` to naive `TIMESTAMP`), and rewrite matching-base `DATEADD`/`DATEDIFF` truncation idioms to `date_trunc(...)` (#7675).
  - Preserve column types and multi-word PostgreSQL types in legacy `AlterTableRule` `ALTER COLUMN`, add dependent-view drop preludes for `ALTER COLUMN ... TYPE` / `DROP COLUMN`, and separate adjacent semicolon-less `ALTER TABLE` statements (#5539, #6252, #3345).
  - Capture and restore dependent views, dependent functions/procedures, and view/routine grants around `ViewRule` `42P16` `CASCADE` rebuilds, and emit `RAISE WARNING` diagnostics on `CASCADE` routine drops (#5835).
  - Add configurable `--transpile-timeout` CLI flags on `mj migrate convert` and `mj migrate rebake` plus `MJ_SQLGLOT_TIMEOUT_MS` environment override (#5363).
  - Replace polynomial-ReDoS regexes in `ProcedureToFunctionRule`, `TriggerRule`, `TypeResolver`, and `mj_postgres.py` with linear scans (#6479).
  - Protect string literals from SQL type replacement via `TransformCodeOnly`, harden `DECLARE` + bare `IF` blocks, support `IF COL_LENGTH` + `sys.default_constraints` sequences, and align Open App schema registration literals with PostgreSQL case folding (#5567).
  - Make constraint catalog lookups case-insensitive, emit dual-case `DROP CONSTRAINT IF EXISTS` for mixed-case baseline constraints, and recover gracefully on missing entities during `--bake-codegen` / `rebake` (#6252).
  - Emit visible `sp_refreshview` warnings in split `.pg.sql` output, guard dependent `SET NOT NULL` after unhandled `UPDATE` statements by promoting to `needs-hand-authoring`, and unwrap `CONVERT(VARBINARY, ...)` inside `HASHBYTES` (#6538).
  - Harden `AddNullsNotDistinct` for expression indexes with nested parentheses and inline column `UNIQUE`, coerce unparenthesized boolean comparisons in filtered unique index `WHERE` clauses (#5194), and preserve hand-authored `.pg.sql` files without baker markers during `rebake` (#3345).
  - Update `scripts/ss-pg-view-equivalence.mjs` to discover all `migrations/v*/` eras (#5015) and add the base-view non-virtual column exposure invariant to `scripts/pg-migrate-only-invariants.sql` (#3869).

- 3ec436f: Grant temporary PostgreSQL `CREATE ON SCHEMA` to `mj_rls_bypass` (and revoke it immediately after) around `ALTER FUNCTION ... OWNER TO mj_rls_bypass` in `mj app install`/`upgrade`, `mj migrate`, native RLS enforcement (`rlsEnforcementDriver`), and generated record-access triggers (`recordAccessTriggerCompiler`), so non-superuser logins on managed PostgreSQL (Aurora/RDS) can install apps, run migrations, and reconcile native RLS without manual schema `CREATE` workarounds.
- e52b40d: Enforce strict non-nil RFC-4122 primary-key UUID validation and duplicate detection (within and across composed layers) in `WorldManifest`, audit all 26 Core MJ world module descriptors with `RequiresDeterministicUuids: true` and UUID compliance findings, upgrade `mj test estate-certify` with automatic `mj-app.json` object-map DAG discovery and true topological-level parallel execution (`--concurrency`, strict level barriers forwarding composed upstream manifests, and `Levels` emitted in plans/receipts), and document `CK_Test_Status` retirement (`Status: "Disabled"` with `Configuration.deprecatedReason` and optional `Configuration.supersededBy`).
- a846c75: Add immutable SHA-pinned `release-manifest.json`, independent OpenApp registry / `mj-app.json` / prior-receipt coverage ratchet with explicit waivers, receipt `ReleaseManifestHash` binding, and `mj test estate-certify verify-publish`. (MJ Bench `inconclusive` verdict, variance calibration, and `--advisory` mode moved natively into `MJ#8248`.)
- 9af977f: Pin `COLLATE SQL_Latin1_General_CP1_CI_AS` on SQL Server character-family columns (`NVARCHAR`, `VARCHAR`, `NCHAR`, `CHAR`) emitted by `SQLServerCodeGenProvider` (`generateMaterializedTableSQL`, `addColumnSQL`, and `alterColumnTypeAndNullabilitySQL`) when no explicit `COLLATE` clause is already declared. This closes the remaining CodeGen gap for #6111 alongside the existing `migration-string-collation` standard and `migrations/CLAUDE.md` rule.
- b801051: Add a `workspace globs` health check to `mj dev workspace doctor` so stale parent `pnpm-workspace.yaml` files that omit member packages/globs or retain stale exclusions fail loudly instead of silently falling back to registry installs, and exclude `RawSqlPoolCompliance.test.ts` from `@memberjunction/global`'s cached per-package unit task now that it runs uncached in `Source guards`.
- 100de3f: Fix `mj migrate` stopping at a release metadata migration with a violation of `UQ_TourVersion_Tour_Version` on a database into which `mj sync push` had already brought the guided tours. Saving an active tour creates its `MJ: Tour Versions` row, and that row had a random ID on every database, so the migration did not find it and created the same version again.
  - `TourPublisherService` computes the ID of a tour version from the tour ID and the version number (`ComputeTourVersionID`), so every database gives the same version the same ID.
  - `mj migrate` gives tour versions that already have another ID the ID that the pending migrations (core or Open App) use, and moves `Tour.CurrentVersionID` and `TourRun.TourVersionID` to it.
  - The content hash of a tour no longer depends on the letter case of a step type's component ID, so a push on PostgreSQL no longer creates an extra version of an unchanged tour.

- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [968b551]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [78100ae]
- Updated dependencies [89b1eeb]
- Updated dependencies [49b6ac1]
- Updated dependencies [7effaad]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [f771f2d]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [20ddd4f]
- Updated dependencies [170d527]
- Updated dependencies [728ebac]
- Updated dependencies [eedf365]
- Updated dependencies [7b4afd3]
- Updated dependencies [aedaa65]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [e47b858]
- Updated dependencies [c83d105]
- Updated dependencies [4e81ce2]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [133cb5f]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [4ac72bb]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [9ce862f]
- Updated dependencies [71607a5]
- Updated dependencies [4e1bf49]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [aca1917]
- Updated dependencies [7e8675f]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [235b9fe]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [072fb36]
- Updated dependencies [1bb8485]
- Updated dependencies [cb41153]
- Updated dependencies [326b44a]
- Updated dependencies [a44c6d3]
- Updated dependencies [bbccf54]
- Updated dependencies [3ec436f]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [e52b40d]
- Updated dependencies [b7002ac]
- Updated dependencies [5c76424]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [f8c18e0]
- Updated dependencies [9af977f]
- Updated dependencies [5695bf3]
- Updated dependencies [0f43caf]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [9852ac9]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [41dd067]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [6677273]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
- Updated dependencies [df60adf]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/core-entities-server@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.8
  - @memberjunction/testing-engine@6.3.0-edge.8
  - @memberjunction/codegen-lib@6.3.0-edge.8
  - @memberjunction/open-app-engine@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.8
  - @memberjunction/ai-agent-harness@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/redis-provider@6.3.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.8
  - @memberjunction/work-queue-core@6.3.0-edge.8
  - @memberjunction/work-queue-engine@6.3.0-edge.8
  - @memberjunction/ai-cli@6.3.0-edge.8
  - @memberjunction/metadata-sync@6.3.0-edge.8
  - @memberjunction/db-auto-doc@6.3.0-edge.8
  - @memberjunction/testing-cli@6.3.0-edge.8
  - @memberjunction/ai-engine-base@6.3.0-edge.8
  - @memberjunction/sqlglot-ts@6.3.0-edge.8
  - @memberjunction/sql-converter@6.3.0-edge.8
  - @memberjunction/standards@6.3.0-edge.8
  - @memberjunction/diagnostics@6.3.0-edge.8
  - @memberjunction/query-gen@6.3.0-edge.8
  - @memberjunction/record-cloning@6.3.0-edge.8
  - @memberjunction/teams-app-manifest@6.3.0-edge.8
  - @memberjunction/cli-core@6.3.0-edge.8
  - @memberjunction/config@6.3.0-edge.8
  - @memberjunction/dynamic-packages@6.3.0-edge.8
  - @memberjunction/installer@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- b7a88d4: Encode regression `TEST_NAMES` as a JSON string array across `mj test regression up`, the test-runner entrypoints, and the regression lanes so test names containing commas no longer fail test selection.
- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [d489c8b]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [f3daadc]
- Updated dependencies [a2621b5]
- Updated dependencies [ea55387]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [3668d44]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [48589c9]
- Updated dependencies [93be090]
- Updated dependencies [c4c466c]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [726aa7f]
- Updated dependencies [29987c6]
- Updated dependencies [d374cd5]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/aiengine@6.3.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.7
  - @memberjunction/ai-agent-harness@6.3.0-edge.7
  - @memberjunction/ai-engine-base@6.3.0-edge.7
  - @memberjunction/core-entities-server@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/codegen-lib@6.3.0-edge.7
  - @memberjunction/open-app-engine@6.3.0-edge.7
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.7
  - @memberjunction/standards@6.3.0-edge.7
  - @memberjunction/redis-provider@6.3.0-edge.7
  - @memberjunction/sql-converter@6.3.0-edge.7
  - @memberjunction/work-queue-engine@6.3.0-edge.7
  - @memberjunction/ai-cli@6.3.0-edge.7
  - @memberjunction/db-auto-doc@6.3.0-edge.7
  - @memberjunction/metadata-sync@6.3.0-edge.7
  - @memberjunction/query-gen@6.3.0-edge.7
  - @memberjunction/record-cloning@6.3.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.7
  - @memberjunction/teams-app-manifest@6.3.0-edge.7
  - @memberjunction/testing-cli@6.3.0-edge.7
  - @memberjunction/cli-core@6.3.0-edge.7
  - @memberjunction/diagnostics@6.3.0-edge.7
  - @memberjunction/config@6.3.0-edge.7
  - @memberjunction/dynamic-packages@6.3.0-edge.7
  - @memberjunction/installer@6.3.0-edge.7
  - @memberjunction/sqlglot-ts@6.3.0-edge.7
  - @memberjunction/work-queue-core@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 976e255: Add normalized external messaging app hosting (`MJ: Messaging Apps`, `MJ: Messaging App Agents`) and scoped channel notification routing (`MJ: Scoped Notification Targets`), plus the `Messaging` direct-message channel across user notification types, preferences, and scoped notification configs.
  - **Normalized schema:** `MessagingApp` links to `CommunicationProvider` (seeded with `Microsoft Teams` and `Slack` under the `Messaging` base message type) and stores encrypted secrets in `Credential`. `MessagingAppAgent` maps N:M agent assignments for `Assigned Agents` apps. `ScopedNotificationTarget` routes notification types and scoped entity records (such as failed scheduled job runs) to external chat channels without adding platform-specific columns to `ScheduledJob`.
  - **Unified runtime & notifications:** `NotificationEngine` loads `MJ: Scoped Notification Targets` and dispatches both personal DMs and scoped channel alerts through a unified `MessagingNotificationSender` for Teams and Slack. `ScheduledJobEngine` and `NotificationManager` pass job scope and run status to `NotificationEngine`.
  - **4 Remote Operations:** `MessagingApps.GetStatus`, `MessagingApps.VerifyCredentials`, `MessagingApps.Save`, and `MessagingApps.BuildManifest`. Deleting an app uses standard entity `Delete()` with cascade cleanup of child assignments, targets, and unreferenced credentials.
  - **Explorer UI & CLI:** `@memberjunction/ng-messaging-apps` powers the Agent Relay Microsoft Teams and Slack pages and the AI Agent publish buttons. `mj teams manifest` builds Teams app packages from `MJ: Messaging Apps` records.

### Patch Changes

- 0ee5bfe: fix(cli): `mj dev workspace` re-roots a member's relative `file:` or `link:` override onto the parent workspace, as it already does for patch paths. MJ's root now overrides `xlsx` to a tarball in `vendor/`, which would otherwise resolve against the parent folder and fail the install.
- 9db0caf: Fix legacy multi-connection Shared table guard (#7865) to ignore inactive sibling connections (`CompanyIntegration.IsActive = 0`), grandfather pre-#7592 `NULL`-code connection pairs sharing single-PK mirror tables with a warning, and add `mj integrations upgrade-shared` + `BuildSharedMultiInstanceUpgradePlan` for in-place composite-PK upgrades without a full re-sync.
- be6d288: Fix PostgreSQL Open App and CodeGen issues (#7575–#7579) and CI pnpm lockfile handling:
  - `mj app remove` deletes referencing `EntityIndexField` rows instead of executing `SET NULL` on `EntityFieldID` (avoiding `CK_EntityIndexField_ColumnOrExpression` failures), handles all remaining CHECK-constrained nullable `Entity` edges (including `CommunicationSuppression` endpoint-unlink/principal-delete split with consent audit erase and `MetadataOverride` orphan status), and aborts schema drop when metadata teardown fails (#7575).
  - `mj app *` commands and `mj user clone` close DB connection pools and stop active spinners in `finally` blocks, `CleanupProvider` disposes the provider and bounds `pg.Pool.end()` with a 4-second timeout matching SQL Server, and the MJCLI `postrun` hook flushes stdout/stderr and exits explicitly so lingering handles cannot hang `mj app install` or `mj app upgrade` (#7576).
  - `mj app install` and `mj app upgrade` exit `1` by default when package installation fails and leaves the app `Disabled`, with `--allow-disabled` to opt into exit `0` (#7577).
  - CodeGen excludes `IsComputed` (`GENERATED ALWAYS`) columns from `spCreate`/`spUpdate` INSERT and UPDATE lists, defaults `AllowUpdateAPI = false` for computed columns, marks PostgreSQL generated columns as `IsVirtual = 1` alongside `IsComputed = 1` in `vwSQLColumnsAndEntityFields`, and keeps syncing type/nullability for generated columns in `spUpdateExistingEntityFieldsFromSchema` (#7578).
  - Schema-scoped `mj codegen` (`includeSchemas`/`excludeSchemas`) filters virtual entity, external entity, organic key, soft PK/FK, LLM decoration, entity-config, and PostgreSQL virtual-field nullability metadata passes so core MJ entities are not written into an Open App's `CodeGen_Run_*.sql` (#7579).
  - `BuildPackageInstallPlan` passes `--no-frozen-lockfile` to `pnpm install` so `mj app install` and `mj app upgrade` succeed under `CI=true`.

- 1b9ccea: Security: `figlet` is raised to `^1.11.3`, which fixes CVE-2026-96780.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [fb4c0ed]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [29f8bf2]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [2f3a410]
- Updated dependencies [9db0caf]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [be6d288]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [82ea783]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/generic-database-provider@6.3.0-edge.6
  - @memberjunction/redis-provider@6.3.0-edge.6
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/aiengine@6.3.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.6
  - @memberjunction/core-entities-server@6.3.0-edge.6
  - @memberjunction/sqlglot-ts@6.3.0-edge.6
  - @memberjunction/installer@6.3.0-edge.6
  - @memberjunction/teams-app-manifest@6.3.0-edge.6
  - @memberjunction/codegen-lib@6.3.0-edge.6
  - @memberjunction/open-app-engine@6.3.0-edge.6
  - @memberjunction/metadata-sync@6.3.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/db-auto-doc@6.3.0-edge.6
  - @memberjunction/standards@6.3.0-edge.6
  - @memberjunction/ai-cli@6.3.0-edge.6
  - @memberjunction/ai-agent-harness@6.3.0-edge.6
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.6
  - @memberjunction/query-gen@6.3.0-edge.6
  - @memberjunction/record-cloning@6.3.0-edge.6
  - @memberjunction/testing-cli@6.3.0-edge.6
  - @memberjunction/work-queue-engine@6.3.0-edge.6
  - @memberjunction/sql-converter@6.3.0-edge.6
  - @memberjunction/cli-core@6.3.0-edge.6
  - @memberjunction/diagnostics@6.3.0-edge.6
  - @memberjunction/config@6.3.0-edge.6
  - @memberjunction/dynamic-packages@6.3.0-edge.6
  - @memberjunction/work-queue-core@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- d445f8c: Native RLS follow-ups (#7528):
  - MJAPI no longer starts with only a warning when RLS is off (`mode: 'off'`) and its login cannot read the policy catalog. In that state it cannot confirm that no policies remain, and if any do, ordinary queries silently return 0 rows. It now refuses unless `rlsEnforcement.strictStartupCheck: false` is set explicitly. With stamping off the check inspects every schema that holds entities, not only the enforced ones, so a leftover policy in a custom schema is not missed.
  - `mj sync push` refuses, instead of warning and continuing, when it cannot run the RLS login check because the MetadataSync configuration fails to load or lacks `dbHost`, `dbDatabase` or `dbUsername`.
  - The SQL Server provider registers the RLS-aware `pool.query()` executor for `ExtendConnectionPoolWithQuery()` when its module loads, not only in `Config()`, so `pool.query()` no longer throws when it is called before any provider has been configured.
  - On PostgreSQL, a login is reported as an elevated (table-owner) login only when it owns a table that row security protects (RLS enabled or an MJ `pol_rls_*` policy) or an MJ view-layer RLS wrapper view. Owning an unrelated table or view no longer makes MJAPI refuse to start.
  - The Magic Link Baseline role's permissions on `MJ: Workspaces`, `MJ: User Favorites` and `MJ: Workspace Items` are now limited to the visitor's own rows. Before, an anonymous visitor could list every workspace. Anonymous visitors all share one Anonymous user, so Workspace Items (new filter `Magic Link: Own Workspace Items`) and User Favorites (new filter `Magic Link: Own Non-Anonymous Rows by UserID`) give them no rows; named magic-link users keep their own. `AllowCaching` is off for Workspace Items and User Favorites, as it already was for Workspaces.
  - The startup-check unit tests moved from MJServer, where they ran against the built provider, into GenericDatabaseProvider and SQLServerDataProvider.
  - IT02 (`runquery-cache`): the ambient-user permission check moves out of Q22 into its own check, Q23. Q23 reports a skip, instead of passing silently, when the role-less fixture user is missing, and it asserts the actual permission-refusal message rather than treating any thrown error as a denial.

### Patch Changes

- 395128e: `mj app install` and `mj app upgrade` now rebuild the security MJ derives from entity permissions after a successful run: field-permission rows on field-level-security entities, and the compiled native Row-Level Security policies. An Open App grants its roles in SQL migrations, and neither artifact is built from a SQL grant; only the entity layer or CodeGen builds them, and the app commands run no CodeGen. So on a fresh host a role the app had just granted was refused every field of a field-security entity, or blocked by the RLS predicate. The pass is idempotent, uses the configured `rlsEnforcement` mode (it compiles nothing when the mode is `off`), never drops a live policy (an entity the config no longer enables keeps its policy and gets a warning; `mj rls reconcile` drops it), and does not fail the command: a problem is reported as a warning that names `mj rls reconcile` and `mj codegen` as the recovery commands. `mj rls reconcile` now shares the same policy-compile step.
- 1b0697f: Pin `parse5-sax-parser` to `8.0.0` in `mj dev workspace` overrides whenever `parse5` is pinned to `8.0.x` (such as `'parse5@^8': '8.0.0'`), preventing `parse5-sax-parser@8.0.1` from floating ahead of `parse5@8.0.0` and crashing Angular 21 `ng serve` with `this.tokenizer.flushCurrentCharacterToken is not a function`.
- 1157106: `mj app install` can run its package step and its database step separately, for Docker images. `--packages-only` changes only `package.json`, the lockfile, `mj.config.cjs` and `angular.json` for the app and its dependencies, and opens no database connection, so it can run in a Docker build. `--database-only` creates the schema, runs the migrations, records the app and runs its post-install steps, and changes no files, so it can run at container start. The flags cannot be used together. The engine adds `InstallAppPackages` with a `PackageStepContext` (no database members) and the `PackagesOnly` / `DatabaseOnly` install options.
- 7ba0ca6: Harden Native Row-Level Security (RLS) runtime isolation, startup checks, installer roles, and SQL Server pool hygiene (#7528, #7509):

  > **Breaking Upgrade Note for Existing Installations:** MJAPI now **refuses startup** under strict RLS startup checks (`strictStartupCheck`, enabled by default whenever RLS session stamping is active) when its runtime database login holds SQL Server `db_owner` / `sysadmin` or PostgreSQL `SUPERUSER` / non-system table ownership (`HasElevatedDDLPrivilege`), or when SQL Server `VIEW DEFINITION` is missing on `__mj` or custom schemas hosting RLS-enforced entities (`CatalogWarning`). MJAPI **always refuses startup** (even with `strictStartupCheck: false`) when visible `sp_rls_*` / `pol_rls_*` policies exist while session identity stamping is disabled. Existing installations configured under legacy `DEPLOYMENT.md` instructions that granted `db_owner` to `MJ_Connect` MUST transition `MJ_Connect` to least-privilege grants (`db_datareader` + `db_datawriter` + `cdp_UI` + `GRANT EXECUTE` + `GRANT VIEW DEFINITION ON SCHEMA::[__mj]` plus any custom RLS schema, never `db_owner` or `mj_rls_bypass`) or explicitly run `mj rls reconcile --mode off` with a bypass login before booting with `rlsEnforcement.mode: 'off'`.
  - **Caller-scoped `RunQuery` caching & ambient permissions (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/integration-test-suite`):** Unify caller identity resolution (`RLSSessionContext.ResolveExecutionUser`, never falling back to privileged `CurrentUser`) across SQL stamping, cache keying, permission checks (`ValidateQueryForExecution`, `ValidateRenderedQueryForExecution`), and `{{User*}}` templates; always isolate MJ-database `CacheLocal` slots per caller when session stamping is active (preserving shared slots only for external data sources); and close the unstamped TTL cache bypass so no slot is served without permission verification.
  - **`ArtifactMetadataEngine` server cache isolation (`@memberjunction/core-entities`):** Bypass process-global `_artifactCache`, `_versionCache`, and `_versionsByArtifact` memoization on server `Database` providers while preserving client `Network` caching (including explicit `Network` provider overrides).
  - **Startup fail-closed RLS guards (`@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/codegen-lib`, `@memberjunction/server`):** Gate the unconditional `"stamping off with active policies"` startup check on `!EnableRLSSessionStamping` (supporting `mode: 'off'` with per-entity `entityOverrides`), flag PostgreSQL non-superuser table owners alongside `rolsuper`, inspect `VIEW DEFINITION` per target schema (`UnreadableSchemas` / `CatalogWarning`) so unreadable custom schemas are never misreported as missing policies, and refuse startup on `CatalogWarning` under strict checks.
  - **SQL Server pool cleanliness & raw pool guard (`@memberjunction/sqlserver-dataprovider`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/global`):** Pin physical connections on non-transactional batches when hygiene pinning applies, evict any timed-out/cancelled held connection (`wasStamped` or not), clear all 11 `mj.*` `SESSION_CONTEXT` keys on stamped batch failure before returning to the pool, inherit RLS stamping in `ExecuteSQLBatchStatic`, consolidate `RegisterPoolQueryExecutor` with a typed fallback to `SQLServerDataProvider.ExecuteSQLWithPool` for non-`serve()` hosts, annotate `MetadataOverrideAdvisoryLock`'s dedicated lock pool, and run `RawSqlPoolCompliance.test.ts` across files without requiring an explicit `mssql` import.
  - **`RunView` / Native RLS parity & fail-closed token hygiene (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Align anonymous magic-link/widget-guest resolution (`ResolveRLSScopeResourceID`) without breaking unfiltered lookup entities, collapse unresolved inline/unquoted `{{User*}}` tokens for fail-closed users to `(1=0)`, and verify parity across standard, `Deny`+`Exempt`, lookup, and anonymous callers.
  - **CLI & installer hardening (`@memberjunction/cli`, `@memberjunction/metadata-sync`, `@memberjunction/installer`):** Fail closed on `CatalogWarning` in `mj sync push` and `mj migrate`, warn when `MetadataSync` config omits `dbUsername`, direct `mj sync push` operators to override `DB_USERNAME`/`DB_PASSWORD` with the CodeGen bypass login (never adding the runtime login to `mj_rls_bypass`), reuse `IsAzureSqlHostName` cleanly, reset PostgreSQL `row_security` session state between migrations on pooled managed-host connections, grant `mj_rls_bypass` to `MJ_CodeGen` and least-privilege grants including `VIEW DEFINITION ON SCHEMA::[__mj]` (never `db_owner`) to `MJ_Connect` in `DatabaseProvisionPhase`, and align SQL Server `SESSION_CONTEXT`/RLS documentation.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [fda9063]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [08957e1]
- Updated dependencies [e72222d]
- Updated dependencies [182a0a0]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [1157106]
- Updated dependencies [6c90f9c]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [77b63fc]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [8088c95]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/work-queue-engine@6.3.0-edge.5
  - @memberjunction/core-entities-server@6.3.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.5
  - @memberjunction/sqlglot-ts@6.3.0-edge.5
  - @memberjunction/sql-converter@6.3.0-edge.5
  - @memberjunction/ai-agent-harness@6.3.0-edge.5
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.5
  - @memberjunction/open-app-engine@6.3.0-edge.5
  - @memberjunction/codegen-lib@6.3.0-edge.5
  - @memberjunction/ai-cli@6.3.0-edge.5
  - @memberjunction/redis-provider@6.3.0-edge.5
  - @memberjunction/metadata-sync@6.3.0-edge.5
  - @memberjunction/installer@6.3.0-edge.5
  - @memberjunction/record-cloning@6.3.0-edge.5
  - @memberjunction/aiengine@6.3.0-edge.5
  - @memberjunction/db-auto-doc@6.3.0-edge.5
  - @memberjunction/query-gen@6.3.0-edge.5
  - @memberjunction/testing-cli@6.3.0-edge.5
  - @memberjunction/cli-core@6.3.0-edge.5
  - @memberjunction/diagnostics@6.3.0-edge.5
  - @memberjunction/config@6.3.0-edge.5
  - @memberjunction/dynamic-packages@6.3.0-edge.5
  - @memberjunction/standards@6.3.0-edge.5
  - @memberjunction/work-queue-core@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 8a333a1: Bind fast classification models (`Gemini 4 Hydrogen`) onto `Graph Concept Resolution`, add configurable bounded concurrency (`GraphMaxSectionConcurrency` bounded by `MAX_GRAPH_SECTION_CONCURRENCY`, **breaking change for invalid callers**: non-integer, non-finite, or out-of-range values outside `1..16` now throw an explicit error rather than silently falling back to `1`; `RunRealPipelineExtraction` with direct-handoff semaphore `CreateAsyncSemaphore`, `RunCanonContradictionSweep`, `MatchSectionConcepts`, and the CWRS live contradiction driver via `canon.contradictionSweep.concurrency`, `canon.graph.conceptMatchConcurrency`, and `canon.graph.docConcurrency`), enforce in-flight spend reservations across `CanonContradictionSweep`, `CanonConceptMatcher`, and `GraphStageSectionExecutor` via `ConcurrentSpendBudget` with `CostCapOvershootUSD` and `DiscardedInFlightModelCallCount` reporting, defer pre-skip accounting to ordered commits, add cross-process `UQ_GraphConcept_GraphID_Name` unique-violation recovery with D68 readability/rejection checks in `GraphStageConceptWriter`, eliminate `IT223.W5CL1` invalid `'concepts-only'` grounding fallback in favor of explicit Slice 4.4/5.6 `'none'`, reuse `STRONG_GOLD_SET_LIVE` extractions in `DRAFT_REPORTING_LIVE` and `JUDGE_LIVE`, add `canon.eval.draftTargetConceptRecall` (`0.40`) / `canon.eval.draftTargetEdgeRecall` (`0.28`) settings and `IT202` tier recall-floor enforcement plus explicit `Tier` and `[W5CL1]` tier/config summary reporting, give `IT202` and `IT223` `MaxExecutionTimeMS: 600000` with `DRAFT` defaults under the 7 Dec ruling (retaining `STRONG` opt-in), add `--exclude-test` to `mj test suite` and run `IT202`/`IT223` concurrently with explicit console summary logging and fail-on-skip checks in `.github/workflows/integration.yml`, serialize per-graph in-process commits in `GraphStageSectionPersister`, extract JSON objects cleanly past thinking preambles in `ParseModelJSONObject`, and harden `cleanupSlice44LiveArtifacts` FK teardown.
- 569a39a: Deliver Phase 1b database-level Row-Level Security enforcement across the 14 sensitive conversation, comment, field-suggestion, agent-channel, and AI-run entities on both SQL Server and PostgreSQL:
  - **Reconciliation-driven policy lifecycle & rollout defaults (W1):** Migration `V202612031300` ships only the `mj_rls_bypass` role, `mj_rls_trigger_exec` (SQL Server), `System` role + `System` user assignment, sequence trigger RLS updates, and composite predicate indexes; policies are reconciled by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode`. Existing upgrades default to `mode: 'off'` (opt-in by setting `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs` and running `mj rls reconcile`), while fresh installs scaffolded by `MJInstaller` configure `mode: 'sensitive'`. `mj codegen` refuses to drop live policies as a side effect when `mode: 'off'` (only explicit `mj rls reconcile --mode off` removes protection), and `mj rls reconcile --mode <sensitive|all>` refuses to diverge from `mj.config.cjs`.
  - **Login & runtime health verification (W2, W5):** Consolidated live catalog & login-exemption introspection into one canonical provider method per dialect (`SQLServerDataProvider` / `PostgreSQLDataProvider`), called by `mj migrate`, `mj codegen`, `mj sync push`, `mj rls reconcile` (including first-enable refusal before creating any policies with a non-exempt login), and MJAPI startup. `strictStartupCheck` defaults to `true` whenever `rlsEnforcement.mode !== 'off'` (opt-out via `strictStartupCheck: false`), empty-table probes report `'inconclusive'` instead of `'passed'`, and runtime saves/deletes to `MJ: Entity Permissions` or `MJ: Row Level Security Filters` on enforced entities log drift warnings and surface on `/healthcheck`.
  - **Formatted, commented generated RLS SQL & rule-hash idempotency:** Generated `fn_rls_*`, `pol_rls_*`, and view-wrapper SQL uses multi-line indentation with sanitized inline `/* Role: ... | Filter: ... */` comments and deterministic SHA-256 rule hashes (`-- @mj-rls-rule-hash:` / `COMMENT ON POLICY`) so repeated CodeGen runs skip unchanged entities.
  - **Dedicated Support & Compliance session keys (W3):** Added `UserInfo.SupportAccessScope` and stamped UUID session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`), replacing `MagicLinkScope` / `APIKeyActingContext` reuse so ordinary magic links or API keys cannot satisfy Support & Compliance filters.
  - **Behavioral change — unresolved `{{Acting*}}` tokens fail closed (W8):** Row-level security filters referencing unresolved `{{ActingOrganizationID}}`, `{{ActingPersonID}}`, `{{ActingScopeID}}`, or `{{ActingCompanyIDs}}` tokens now evaluate fail-closed to `(1=0)` rather than substituting empty strings (alongside empty-identity `{{ScopeResourceID}}` / `{{UserEmail}}` returning SQL `NULL` for native RLS parity).
  - **Single-source conversation filter generator & parity verification (W6, W7):** Consolidated all 8 conversation-readable/writable/support filter variants into `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` with UUID-typed `ResourcePermission` share joins, documented anchored-thread DB-superset / server-exact semantics, and expanded dual-DB integration parity tests (`IT218`).
  - **Conversation read query-plan trade-off:** When database enforcement is verified (healthy startup health report, non-exempt login, passed unstamped probe, no missing/drifted/needs-reconciliation entities, exact conversation hook predicate, and only built-in conversation role filters active on the caller), the app-layer role filter is not applied to conversation reads (API-key row filters, custom role filters, unverified/degraded/drifted states, and all non-conversation hooks always keep the app-layer role filter).

- aec9c43: Implement Slice 2 of the Cross-Entity Record Access & Hierarchy RLS Framework: Core projection triggers (`AccessControlRule`, `ResourcePermission`, `ResourceType` cascade, `ArtifactPermission`, `CollectionPermission`, `Collection.OwnerID`) and deadlock-free Kahn closure triggers (`Employee.SupervisorID`, `Collection.ParentID`) with initial backfill across SQL Server and PostgreSQL; add `RecordAccessEngine` (`SyncRecordGrants`, `CheckGrants`, `ReconcileAll`, `--commit-model`), startup drift probe (`ProbeRecordAccessGrantDriftAtStartup`) surfaced on `/healthcheck`, `mj rls reconcile --check-grants / --rebuild-grants / --commit-model`, `AccessControlRuleProvider` `Everyone` vs `Public` identity alignment, and hierarchy closure metadata configuration for `MJ: Collections.ParentID` and `MJ: Employees.SupervisorID`.
- 9d8af7d: Implement Slice 3 declarative record access compilers, validation, and template verification:
  - Add fail-closed `recordAccessPolicyValidation` + `MJEntityAccessPolicyEntityServer` validation (`ConditionRulesJSON` scalar AST, `VisibilityTierMapJSON` 0..3 validation, `MaintainClosure` hierarchy metadata validation) and register in `ServerBootstrap` / `ServerBootstrapLite` manifests.
  - Implement dual-dialect `MaintainClosure` (`ClosureInheritanceColumn` and structured subtree-cutting `ClosureInheritanceCondition`) and consolidated Tier-1 `EntityAccessPolicy` (`Owner`, `Company`, `Organization`, `TeamJoin`) trigger compilation, hash-based warm-twice drift checking, and `HasContainmentClosure` syncing in `@memberjunction/codegen-lib` (`ReconcileDeclarativeRecordAccess` wired into `ReconcileRLSEnforcement`).
  - Add canonical `GeneratePolymorphicAttachmentFilter` / `CompileRecordGrantAccessPredicate` compilers and `--check-rls-templates` verification flag to `mj rls reconcile` with query-time `Containment` and cross-entity `ParentInherit` predicates classified `Native / Native` on SQL Server and PostgreSQL.
- 0cea10e: Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
  - Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
  - Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
  - Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
- f58e880: Enable native database Row-Level Security by default (`rlsEnforcement.mode = 'sensitive'`) and expand Phase 1 sensitive entity coverage from 27 to 57 core entities across SQL Server and PostgreSQL:
  - Refactor `UserInfoEngine` (`MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`) and `UserRoutineEngine` (`MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients`) off shared process-global server caches into per-user server queries while preserving client-side reactive caching and public APIs; update `NotificationEngine` cross-user delivery and `DefaultAgentResolver` server lookups.
  - Expand `SENSITIVE_RLS_ENTITY_NAMES` to 57 entities with `AllowCaching = false`, dual-DB `Native` RLS filters, role permissions, database role grant alignment (`REVOKE`/`GRANT` across SQL Server and PostgreSQL), composite `IDX_RLS_*` indexes, and 17 new immutable ownership triggers (`trg*_ImmutableOwnership`).
  - Flip the global `rlsEnforcement.mode` default from `'off'` to `'sensitive'` across `CodeGenLib`, `MJServer`, `GenericDatabaseProvider`, `PostgreSQLDataProvider`, and `MJCLI` (retaining `mode: 'off'` as an explicit opt-out), align PostgreSQL MJServer startup ordering with SQL Server, and exit non-zero in `MJAPI` on fatal startup errors.
  - Optimize SQL Server RLS catalog introspection (eliminating startup timeouts at 57+ policies) and fix TVF integrity digest prefix collisions (`LIKE 'fn_rls_<table>_%'` wildcard overlap); close the PostgreSQL CodeGen pool cleanly in `mj rls reconcile`.
  - Update shipped catalog queries (`RubricDriftPeriodMeans` and `Predictive Studio: Lock Agent Session`) to query `vwAIAgentRuns` instead of the RLS-protected `AIAgentRun` base table, update `DiscoverRlsFixture` to prefer cache-eligible entities, and refresh `SQLParser` shipped query goldens.
  - Ship dual-DB migration `V202612071610__v6.3.x__Default_Sensitive_RLS_Policies` (SQL Server + PostgreSQL) and update CI/Docker/workbench workflows to run MJAPI under a non-exempt service login (`mj_api_svc`) and CodeGen/migrations under an exempt bypass login (`mj_rls_codegen`).

### Patch Changes

- b2939c5: Harden Computer Use & DOM Replay for fast, reliable local execution and integration-world-model UI regression suites:
  - **Configurable MJAPI healthcheck (`@memberjunction/computer-use-engine`)**: Added `ResolveMjapiHealthcheckUrl` resolving `Configuration.healthcheckUrl` → `MJAPI_HEALTHCHECK_URL` → `MJAPI_URL` → `GRAPHQL_URL` → `apiUrl` variable → `MJ_TEST_VAR_apiUrl` → `http://localhost:${GRAPHQL_PORT || PORT || 4000}/healthcheck` outside Docker (and `http://mjapi:...` inside Docker), eliminating spurious `fetch failed` warnings during local runs.
  - **Auto-register `ComputerUseTestDriver` & expose `--var` in CLI (`@memberjunction/testing-cli`, `@memberjunction/cli`, `@memberjunction/testing-engine`)**: Statically imported `LoadMJComputerUse` in `@memberjunction/testing-cli` so `mj test run` / `mj test suite` / `mj test scripts` register `ComputerUseTestDriver` without requiring `NODE_OPTIONS` shims; exposed repeatable `--var name=value` flags on `mj test run` and `mj test suite`; preserved ad-hoc CLI/suite/test variables in `VariableResolver` when a test type declares no `VariablesSchema`.
  - **Local credential fallbacks & `baseUrl` parameterization (`@memberjunction/computer-use-engine`, `@memberjunction/computer-use`)**: Added local auth env fallbacks (`HEADLESS_AUTH0_TEST_UID`/`PWD`, then `TEST_UID`/`PWD`) beneath `MJ_TEST_VAR_auth*`, added `ApplyBaseUrlOverride` / `ApplyBaseUrlOverrideToTrace` to rewrite hardcoded `http://localhost:4200` origins in `startUrl`, `finalUrlPattern`, `url-match` oracles, domain allowlists, and loaded replay scripts when `--var baseUrl=...` or `MJ_TEST_VAR_baseUrl` is supplied, and substituted `%var%` tokens inside replay URL preconditions, postconditions, and goal postconditions.
  - **Accurate `totalCost` propagation (`@memberjunction/computer-use`, `@memberjunction/computer-use-engine`)**: Added `TotalCost` on `ComputerUseResult`, flushed pending `AIPromptRun` saves in `MJComputerUseEngine.Run()` / `Replay()` to aggregate actual controller, judge, and heal prompt costs, summed costs across replay→LLM fallback, and propagated `totalCost` onto `DriverExecutionResult` so `mj test run --format json` and `TestRun.CostUSD` report real spend instead of `0`.
  - **DOM element grounding & recording reliability (`@memberjunction/computer-use`, `@memberjunction/ng-dashboards`)**: Added missing WAI-ARIA interactive roles (`treeitem`, `menuitemcheckbox`, `menuitemradio`, `searchbox`, `spinbutton`, `slider`) to `INTERACTIVITYPROBE`, added live DOM element-at-point capture (`ExtractElementAtPoint` / `ELEMENTATPOINTPROBE`) and point-in-box fallback (`ResolveElementAtPoint` / `ResolveElementForClick`) before rejecting coordinate clicks as unrecordable, and added semantic `role="button"`, `tabindex="0"`, keyboard handlers, and `data-testid` attributes to Data Explorer navigation panel items.
  - **Local shared session seeding (`@memberjunction/computer-use`, `@memberjunction/computer-use-engine`)**: Added `HeadlessBrowserEngine.SaveWorkerStorageStateToFile` and `Configuration.authStateFile` / `--var authStateFile=...` / `MJ_TEST_AUTH_STATE_FILE` auto-persistence after first login, plus documentation for local execution and the Integration-World-Model UI Regression pattern.

- 8d386c0: Add incremental schema-evolution analysis (`db-auto-doc analyze --incremental <state.json>`, `mj dbdoc analyze --incremental <state.json>`, and `DBAutoDocAPI.AnalyzeIncremental`) to update existing DBAutoDoc runs when database schemas change without re-running unaffected tables.
  - **Catalog-aware Schema Diff & Merge (`SchemaDiffer`, `IncrementalStateMerger`)**: Diffs freshly introspected schemas and indexes against a baseline `state.json` while distinguishing catalog constraints from AI-discovered soft keys, pruning stale PK/FK/query/cache artifacts, and delta-sampling only new, modified, or newly populated columns.
  - **Bidirectional Incremental Relationship Discovery (`DiscoveryEngine.DiscoverIncremental`, `FKDetector`)**: Decomposes candidate discovery into surviving `(S_old x T_old)` relationships, `(S_delta x T)` for new/modified/orphaned source columns, and `(S_old x T_delta)` so unchanged tables automatically discover incoming FKs to newly added or newly keyed tables; deduplicates multi-pattern target matches in `FKDetector` and seeds `ColumnStatsCache` from schema statistics.
  - **Affected-Subgraph Descriptions, Backpropagation & Scoped Pruning (`IncrementalAnalysisTracker`, `AnalysisEngine`)**: Runs the existing topological level pass only over added, modified, and relationship-affected tables, propagating material parent description changes downward along `dependents` and child insights upward via `BackpropagationEngine`, while scoping two-pass PK/FK pruning to tables with changed candidates.
  - **Incremental Organic Keys (`OrganicKeyCache`, `SemanticPhase`)**: Persists SHA-256 fingerprinted per-table normalizations and embeddings in `OrganicKeyDetectionPhase.CachedNormalizations` so unchanged tables reuse normalizations and vectors with zero LLM/embedding calls while clustering globally across unchanged and modified columns.

- 8755efd: Add `MetadataOverrideApplierService`, topological layered conflict engine (`EvaluateMetadataOverrideState`), pinned cross-process advisory locking (`sp_getapplock` / `pg_advisory_lock`), `BasePostMigrationTask` / `RunPostMigrationTasks` extension point, OpenApp install/upgrade/remove override reconciliation and cleanup, `MJServer` pre-listen startup guarantee and Admin "Apply Now" GraphQL mutation, and CLI Redis peer entity invalidation fan-out (Slice 4).
- 9240cb4: Add a cross-repo Performance Benchmarking Engine to the MemberJunction Testing Framework: automatic machine capability fingerprinting (`CaptureMachineProfile`, `ComputeMachineProfileKey`) with same-run CPU and optional DB `SELECT 1` calibration, multi-profile `baselines.json` and append-only `history.jsonl` storage (`PerfBaselineStore`) with cross-machine isolation and Layer 1 structural + Layer 2 calibrated latency gating, native `MJ: Test Runs` `ResultDetails` / `RunContextDetails` persistence, and the `mj test benchmark` CLI command.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [ef43d91]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [1ea9250]
- Updated dependencies [b2939c5]
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [f262f8e]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [7322840]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c326eee]
- Updated dependencies [8d386c0]
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [628b0c5]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [b2e0916]
- Updated dependencies [87241a9]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [e82070d]
- Updated dependencies [3d6d905]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [840d915]
- Updated dependencies [d8eb1cf]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [909c833]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [07f49b8]
- Updated dependencies [29f39b5]
- Updated dependencies [acd8cdf]
- Updated dependencies [e531f28]
- Updated dependencies [a99692b]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [9d8af7d]
- Updated dependencies [0cea10e]
- Updated dependencies [7bb3e24]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [54f98c8]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5119df4]
- Updated dependencies [8902dfc]
- Updated dependencies [9635f4d]
- Updated dependencies [3ffb4e4]
- Updated dependencies [9a42cb2]
- Updated dependencies [9240cb4]
- Updated dependencies [7b46cd2]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities-server@6.3.0-edge.4
  - @memberjunction/aiengine@6.3.0-edge.4
  - @memberjunction/sql-converter@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/codegen-lib@6.3.0-edge.4
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.4
  - @memberjunction/testing-cli@6.3.0-edge.4
  - @memberjunction/sqlglot-ts@6.3.0-edge.4
  - @memberjunction/db-auto-doc@6.3.0-edge.4
  - @memberjunction/redis-provider@6.3.0-edge.4
  - @memberjunction/open-app-engine@6.3.0-edge.4
  - @memberjunction/metadata-sync@6.3.0-edge.4
  - @memberjunction/installer@6.3.0-edge.4
  - @memberjunction/ai-cli@6.3.0-edge.4
  - @memberjunction/ai-agent-harness@6.3.0-edge.4
  - @memberjunction/query-gen@6.3.0-edge.4
  - @memberjunction/record-cloning@6.3.0-edge.4
  - @memberjunction/work-queue-engine@6.3.0-edge.4
  - @memberjunction/cli-core@6.3.0-edge.4
  - @memberjunction/config@6.3.0-edge.4
  - @memberjunction/diagnostics@6.3.0-edge.4
  - @memberjunction/dynamic-packages@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/standards@6.3.0-edge.4
  - @memberjunction/work-queue-core@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 112d207: Add `--ref <branch|tag|sha>`, `--dep-ref <ref>`, and `--local-workspace` support to `mj app install` and `@memberjunction/open-app-engine`, enabling installation of Open Apps and transitive dependencies directly from unpublished git branches (such as `next`) and joined pnpm dev workspaces using `workspace:*` without failing npm registry preflight on locally present workspace packages.

### Patch Changes

- f5026aa: Synchronize `CLAUDE.md`, `AGENTS.md`, and `migrations/CLAUDE.md` to enforce Decision D26: every pull request that adds a migration ships its paired PostgreSQL migration (`migrations-pg/vN/*.pg.sql`), produced and proven via the `pg-migrate-v2` skill.
- 4a27c7b: Harden Citizen Agent Builder runtime, OpenApp installation against edge/prerelease builds, and AI CLI audit and execution tooling:
  - **OpenApp Engine & Installer**: Evaluate prerelease MJ versions (such as `6.3.0-edge.3`) cleanly against `mjVersionRange` and dependency ranges; resolve the newest MJ-compatible published tag instead of defaulting remote installs to git `HEAD` (while supporting explicit `--version HEAD`); configure `shamefully-hoist=true` in standalone pnpm workspaces so MJExplorer Vite resolves transitive OpenApp imports; and probe active API/Explorer HTTP endpoints during `mj doctor` instead of emitting false port-conflict warnings.
  - **Citizen Builder Workspace & `mj agent init`**: Target distributed MJ releases without running full `mj codegen`; add anti-restart-loop failure hold with root-cause preservation to prevent exhausting GitHub anonymous API rate limits; auto-provision a read-only SQL login (`DB_READ_ONLY_USERNAME`/`DB_READ_ONLY_PASSWORD`) for Explorer Chat ad-hoc queries; supervise MJAPI and MJExplorer under `pm2-runtime` with Docker `/healthcheck` and `Cache-Control: no-cache` headers; bind-mount `CAPABILITIES.md` and emit schema/view/field metadata in `generate-capabilities.sh`; include root and child `.mj-sync.json` files in promotion packaging docs; and guard Docker auto-start and system memory checks in `mj agent init`.
  - **AI CLI, Personas, MetadataSync & Templates**: Flush piped stdout and close the MJ provider cleanly before CLI exit to prevent large JSON output truncation; suppress progress output on stdout in `--format json` mode; include full cost rollups, token counts, actions, step statuses, and `PromptRun` traces in `mj ai audit` and `ExecutionLogger`; prevent unassigned text agents from inheriting voice-only model fallback personas (`Shimmer`); treat warnings-only `mj sync push` validation as non-failing in the progress spinner; and downgrade non-fatal template parameter warnings from `LogError` to `LogStatus`.

- 0cf8d7f: `mj app install` and `mj app upgrade` accept `--dependencies-from-head <app>` (repeatable, or `all`), for developers whose apps follow their default branches: the dependencies of those installed apps are read from the default branches of their repositories. Without the flag, an installed app is held to the dependencies of its installed version, as before (#6877).
- 65f93cd: PostgreSQL token logins (`PG_AUTH_MODE`) now get a fresh token for every connection a migration run opens. `mj migrate` and Open App installs and upgrades hand the password source to Skyway 0.9's `PasswordProvider` instead of fetching one token up front, so a run that outlasts a token no longer fails when Skyway opens a later connection. Skyway is raised to `^0.9.0`.
- Updated dependencies [574531f]
- Updated dependencies [4a57159]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [8cf37fa]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [7a2f253]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [4a27c7b]
- Updated dependencies [112d207]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [0cf8d7f]
- Updated dependencies [3b0e9da]
- Updated dependencies [65f93cd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/aiengine@6.3.0-edge.3
  - @memberjunction/core-entities-server@6.3.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.3
  - @memberjunction/ai-agent-harness@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/sql-converter@6.3.0-edge.3
  - @memberjunction/standards@6.3.0-edge.3
  - @memberjunction/codegen-lib@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.3
  - @memberjunction/db-auto-doc@6.3.0-edge.3
  - @memberjunction/open-app-engine@6.3.0-edge.3
  - @memberjunction/installer@6.3.0-edge.3
  - @memberjunction/ai-cli@6.3.0-edge.3
  - @memberjunction/metadata-sync@6.3.0-edge.3
  - @memberjunction/query-gen@6.3.0-edge.3
  - @memberjunction/record-cloning@6.3.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.3
  - @memberjunction/testing-cli@6.3.0-edge.3
  - @memberjunction/work-queue-engine@6.3.0-edge.3
  - @memberjunction/redis-provider@6.3.0-edge.3
  - @memberjunction/cli-core@6.3.0-edge.3
  - @memberjunction/diagnostics@6.3.0-edge.3
  - @memberjunction/config@6.3.0-edge.3
  - @memberjunction/dynamic-packages@6.3.0-edge.3
  - @memberjunction/sqlglot-ts@6.3.0-edge.3
  - @memberjunction/work-queue-core@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 374e799: Add `mj test regression new`, which scaffolds a regression test file and its suite member.
- 0507590: Add Azure Service Bus WorkQueue transport (`@memberjunction/work-queue-azure`), `@memberjunction/work-queue-engine/azure` driver factory and SQL filter manifest enricher, `ServiceBusMessagePump`, `@memberjunction/work-queue-azure/functions` Azure Functions serverless adapter, full Azure samples suite, and opt-in live-cloud integration tests.
- 8626f1c: Add Google Cloud Pub/Sub WorkQueue transport (`@memberjunction/work-queue-gcp`), `@memberjunction/work-queue-engine/gcp` driver factory and Pub/Sub filter manifest enricher, `PubSubMessagePump`, `@memberjunction/work-queue-gcp/cloudrun` Cloud Run HTTP Push adapter, full GCP samples suite, and opt-in live-cloud integration tests.
- 87f0917: PostgreSQL on managed hosts: one TLS setting for every client, token logins, and one API pool instead of two.
  - **TLS.** MJAPI's pools, the PostgreSQL provider, CodeGen, `mj migrate` (and its connection check), MetadataSync and the pgvector provider all take TLS from one resolver, `BuildPgSslConfig`. It reads `PG_SSL_MODE` (`disable` | `require` | `verify-ca` | `verify-full`), `PG_SSL_CA_FILE` and `PG_SSL_SERVERNAME`; MJAPI also reads `databaseSettings.postgres.ssl` in `mj.config.cjs`. **Behavior change:** with no setting, a host on this machine or a bare service name (`localhost`, `postgres`, `db`) uses plain TCP and any other host uses `verify-full`. Before, MJAPI's own pools never used TLS and CodeGen never did; a remote server without TLS now needs `PG_SSL_MODE=disable`. `PG_VECTOR_SSL=true` now verifies the server certificate (it used to skip the check); `PG_SSL_MODE=require` restores the old behavior.
  - **Token logins.** `PG_AUTH_MODE` (or `databaseSettings.postgres.authMode`) selects a `BasePgCredentialProvider` registered under that key, which supplies a token for each new connection. Two ship with the provider: `azure-entra` (Microsoft Entra ID via `DefaultAzureCredential`, for Azure Database for PostgreSQL and Azure HorizonDB) and `aws-rds-iam` (RDS/Aurora IAM tokens). Their SDKs, `@azure/identity` and `@aws-sdk/rds-signer`, are optional peer dependencies loaded only in that mode. Token modes require a verified TLS connection. `PGConnectionConfig.PasswordSource` carries the callback.
  - **Connections.** MJAPI and MetadataSync configure the PostgreSQL provider on the pool they already opened (`ConfigWithSharedPool`) instead of letting it open a second one, which removes up to `connectionPool.max` connections per MJAPI. At startup MJAPI warns when its pools could open more than 80% of the server's usable `max_connections`; `connectionPool.expectedInstances` multiplies the estimate for a fleet.
  - **Read replicas.** `PG_READ_REPLICA_HOST` / `PG_READ_REPLICA_PORT` (or `databaseSettings.postgres.readReplica`) points the ad-hoc read-only pool (caller-supplied SQL, reports, agents) at a replica; `PG_READ_REPLICA_POOLS=all-read-only` moves the application read-only pool too. Both keep the read-only login. Unset, nothing changes.
  - `mj migrate`'s connection check explains a PostgreSQL certificate it cannot verify (point `PG_SSL_CA_FILE` at the CA) and a server that only accepts TLS.
  - **User search** on PostgreSQL matches case-insensitively (`ILIKE`), as SQL Server does under its default collation. Before, searching "acme" did not find "Acme Corp" on PostgreSQL.

- 0ad5413: Complete `@memberjunction/cli` documentation across all 32 command domains (129 commands) with an automated Vitest CLI docs coverage guard, restore full domain discovery in `mj usage` / `mj <domain> usage`, add tier-2 `usage` commands for all remaining domains, and add memoized per-vendor CLI binary executability probing (`<binary> --version` -> `Binary Missing`) to `HarnessAccountPoolService` and `mj harness account list`.
- 5e78d71: Open Apps can declare `publicPages` in `mj-app.json`: pages the host serves before sign-in, at `/p/<slug>`. A page answers the addresses under its slug only with `"subPaths": true`. An entry with `"role": "error"` and a `scope` is an error page for a folder under `/p/` (empty scope: all of `/p/`). The manifest rejects reserved slugs such as `login`, `auth` and `admin`. `mj app install` and `mj app upgrade` write the entries to a top-level `publicPages` array in `mj.config.cjs` and fail when another installed app owns a slug; `mj app remove`, `enable` and `disable` remove or toggle them. `mj codegen manifest --open-app-client-bootstrap` now also writes the host's page list, `public-pages.generated.ts`, beside the class manifest, and warns when the host's `main.ts` does not call `StartExplorer()`. The new `mj explorer postbuild --dir <build folder>` is the host's `postbuild` script: it runs the service worker cache check and writes `public-pages/<slug>.html` for each page, with its title, link preview tags, a robots tag and a Content Security Policy that allows only the site's own scripts, and without the map library tags. It also writes `public-pages/_fallback.html`, with the same policy and a `noindex` robots tag, for the `/p/` addresses that have no page file. When the build folder has a `staticwebapp.config.json` (Azure Static Web Apps), it also adds a rewrite for each page and for the fallback file.
- 488d789: PostgreSQL converter fixes. Legacy path: one boolean-column registry per run (latest baseline plus each converted file), so a view over a table an earlier migration created compares with `TRUE` (#5016); `HASHBYTES` and `CONVERT(VARCHAR, <binary>, 1|2)` become sha256/sha512/md5 and hex text (#6538); unique indexes and constraints get `NULLS NOT DISTINCT` (#5194). Split path: `DATEDIFF(day)` as date subtraction, mixed-case user functions keep their name, a self-aliased `UPDATE … FROM … LEFT JOIN` becomes a ctid self-join, the same HASHBYTES / unique-index fixes, `DROP COLUMN` drops dependent views first, and MJ's catalog views use their hand-written PG text (#6348, #6538, #3345). Bake: the working DB's boolean columns are re-read after each migration; `mj migrate rebake --file … [--capture-only]` keeps a baked file's hand region and replaces only its CodeGen section, a full `rebake` is a dry run without `--write`, and a capture failure after the apply names the resume command. `convert` skips migrations older than the oldest baseline.
- d74bfbb: PostgreSQL fixes found by running the deterministic integration tier against PostgreSQL.
  - **A commit that PostgreSQL rolled back no longer reports success.** Once a statement fails inside a PostgreSQL transaction, `COMMIT` does not error: the server rolls the transaction back and answers `ROLLBACK`. The PostgreSQL provider now checks that reply and throws `DoomedTransactionError`, so the caller learns its writes did not persist.
  - **An aborted PostgreSQL transaction is recognized as doomed.** SQLSTATE `25P02` (`in_failed_sql_transaction`) now marks the ambient transaction doomed, as `25P01` and the SQL Server codes already did, so nested units and saves inside it refuse instead of failing with a raw driver error.
  - **Saving a record whose nullable boolean is NULL no longer reports a false concurrency conflict.** The conflict check read the caller's `null` old value as `false` but compared it with the stored `NULL` as is, so on PostgreSQL (which stores NULL where SQL Server's column default stores 0) every edit of such a field was rejected as "Concurrent modification conflict". The stored side now gets the same rule.
  - **`mj app install` and Open App migrations follow the PostgreSQL TLS and login settings.** The migration run and the metadata refresh after it now use the same `PG_SSL_*` and `PG_AUTH_MODE` resolution as `mj migrate`, through a new `SSL` option on the engine's database config. Before, both connected without TLS and failed against a server that requires it.
  - Integration checks that assumed SQL Server: `ISNULL` in a filter, `[RecordChange]` bracket quoting, a constraint lookup that compared PostgreSQL's mixed-case names in lowercase, and the list-from-query fixture's bracket-quoted SQL, which the provider now quotes.

- e750895: `mj migrate` on PostgreSQL now checks the database before it applies the first migration, and `mj doctor --db` runs the same checks on their own. The checks cover the server version (14 or later), the `cdp_*` group roles, the extensions the pending migrations create (including the `azure.extensions` allowlist on Azure), whether the migrate login has `CREATE` on the database and owns the target schema, TLS, and `max_connections`. When a check fails, the command exits non-zero with the SQL an administrator must run. That SQL comes from the installer's `BuildPostgresSetupSteps`, which `@memberjunction/installer` now exports with `POSTGRES_MJ_GROUP_ROLES`, `POSTGRES_MJ_EXTENSIONS`, `QuotePgIdentifier`, `QuotePgLiteral` and `PgSetupStep`. Before this, an unprovisioned database failed partway through the baseline. Pass `--skip-preflight` to skip the checks.
- 8a73d1b: PostgreSQL converter: an Open App's `[${mjSchema}].sp…` core calls in an mj-sync log now convert on the legacy path, keeping `${mjSchema}` for the installer to substitute; and on the split / bake path an mj-sync log is converted inline (one `DO` block per save) instead of becoming a "re-seeded by `mj sync push`" marker, so a migrate-only install gets its seed rows (#5543). A save that does not convert is a reported gap.
- 62245bf: `mj test suite --test <name>` and `mj test regression up --test <name>` run only the named tests of a suite (repeat the flag for more than one). `mj test scripts` takes `--format` (console, markdown or json) and `--output`, so its drift report can go into a PR body, and it now exits when it is done instead of staying open.
- d498eb9: Security hardening across MCP Server, MJServer resolvers/dev-auth, eSignature webhooks, CoreActions, API keys, and Docker configurations.
  - MCP Server: auth mode `none` is refused when `NODE_ENV=production` and binds strictly to `127.0.0.1` otherwise; session IDs are logged as truncated prefixes; API keys in URL query parameters log a warning and are ignored; API-key scope lookup escapes `apiKeyId` and passes `systemUser` as `contextUser`; OAuth `user_not_found` / `user_inactive` resolutions return a generic 403 `Access denied` without echoing the probed email.
  - MJServer: `CheckEntityPermissionsSystemUser` is gated with `@RequireSystemUser()`; `UserFavoriteResolver` verifies that the requested `UserID` matches the caller (system user excepted); `SqlLoggingConfigResolver` rejects `fileName`s containing path separators or `..` and validates containment with `path.relative`; `localDevAuth` trusts Docker bridge source IPs only when `MJ_DEV_AUTH_ALLOW_DOCKER_BRIDGE=true` is explicitly set (never inferred from `/.dockerenv`).
  - eSignature: webhooks where `VerifyWebhookSignature === 'NotConfigured'` are refused by default unless `MJ_ESIGNATURE_ALLOW_UNVERIFIED_WEBHOOKS=true` is explicitly enabled.
  - CoreActions & APIKeys: `URLLinkValidatorAction.checkSSL` routes through `SafeFetch` for SSRF protection on redirects; `APIKeyEngine` escapes `apiKey.UserID` in its `RunView` filter.
  - Angular AI Test Harness: `RenderMarkdown` restricts anchor emission to `http:`, `https:`, and `mailto:` URLs with `rel="noopener noreferrer"` before `bypassSecurityTrustHtml`.
  - Docker: MJAPI image no longer bakes `root:Docker!` into image layers (set at container startup only when `WEBSITE_INSTANCE_ID` starts Azure App Service `sshd`); regression compose binds test SQL Server port `11433` to `127.0.0.1`.

- 736858d: `mj migrate convert --split` / `--bake-codegen`: Open App CodeGen metadata written against `${mjSchema}` (EntityField / Entity / ApplicationEntity UPDATEs, EntitySetting and GeneratedCode INSERTs) is recovered from the CodeGen block; a `vw…` view in a feature migration with no CodeGen banner and no CodeGen routines is treated as hand-written and transpiled; metadata DML dropped in statement mode outside an mj-sync log is a named `METADATA-DML-DROPPED` gap; CodeGen's core refresh calls (`spUpdateExistingEntitiesFromSchema` and siblings) convert to PostgreSQL calls, with `@IncludedSchemaNames` turned into an apply-time excluded list and `@EntityIDs` passed to the two that take it; each `sp_refreshview` is a named, non-blocking warning on both paths; and the bake runs the PostgreSQL field sync between apply and capture, baking `DefaultValue` changes into the file (#5550, #5551, #5919, #5649, #5650).
- 9f70e4f: PostgreSQL conversion: `DROP INDEX name ON table` (bare or behind an `IF EXISTS (… sys.indexes …)` guard) becomes `DROP INDEX IF EXISTS schema."name"` on both converter paths (#5955); `WITH c AS (…) DELETE FROM c` over one table becomes a `ctid` delete on that table, and any other CTE-targeted delete is a counted gap (#3166). `mj migrate convert` renumbers EntityField Sequence collisions only in the files the run wrote, never in committed `.pg.sql` files (#3166).
- 9920c0b: Work queue hosts mint a provider per delivery and release it when the handler settles (`IndependentProviderSource`, `WorkQueueProviderSource.ReleaseProvider`); a release failure is logged and never discards the handler's outcome. A long-running `mj queue work` sweeps every 60 s and re-plans every 30 s by default (`--sweeper-interval-ms`, `--reconcile-interval-ms`); `--once` keeps both off. New `mj queue sweep [--json]` runs one sweeper pass for a cron and exits 1 when the pass or any step fails. `MJServerWorkQueueProviderSource` releases the instances it mints.
- Updated dependencies [e6572e6]
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [765e17f]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [e6b15b9]
- Updated dependencies [9b51f61]
- Updated dependencies [0d127f7]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [0507590]
- Updated dependencies [8626f1c]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [175fed8]
- Updated dependencies [59afb5f]
- Updated dependencies [1d4a3f0]
- Updated dependencies [9499d4b]
- Updated dependencies [87f0917]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [0ad5413]
- Updated dependencies [3d5adab]
- Updated dependencies [3bb566f]
- Updated dependencies [5e78d71]
- Updated dependencies [fdf5184]
- Updated dependencies [488d789]
- Updated dependencies [d74bfbb]
- Updated dependencies [e750895]
- Updated dependencies [8a73d1b]
- Updated dependencies [3651ef2]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [6757289]
- Updated dependencies [62245bf]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [447f7fa]
- Updated dependencies [6946765]
- Updated dependencies [96bf010]
- Updated dependencies [736858d]
- Updated dependencies [b150b0e]
- Updated dependencies [9f70e4f]
- Updated dependencies [7f49eac]
- Updated dependencies [a2ab9a1]
- Updated dependencies [066bf01]
- Updated dependencies [3b613c8]
- Updated dependencies [b7ee801]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9920c0b]
  - @memberjunction/ai-agent-harness@6.3.0-edge.2
  - @memberjunction/aiengine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core-entities-server@6.3.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/codegen-lib@6.3.0-edge.2
  - @memberjunction/standards@6.3.0-edge.2
  - @memberjunction/db-auto-doc@6.3.0-edge.2
  - @memberjunction/work-queue-engine@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.2
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.2
  - @memberjunction/metadata-sync@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/open-app-engine@6.3.0-edge.2
  - @memberjunction/sql-converter@6.3.0-edge.2
  - @memberjunction/sqlglot-ts@6.3.0-edge.2
  - @memberjunction/installer@6.3.0-edge.2
  - @memberjunction/testing-cli@6.3.0-edge.2
  - @memberjunction/ai-cli@6.3.0-edge.2
  - @memberjunction/query-gen@6.3.0-edge.2
  - @memberjunction/record-cloning@6.3.0-edge.2
  - @memberjunction/redis-provider@6.3.0-edge.2
  - @memberjunction/cli-core@6.3.0-edge.2
  - @memberjunction/diagnostics@6.3.0-edge.2
  - @memberjunction/config@6.3.0-edge.2
  - @memberjunction/dynamic-packages@6.3.0-edge.2
  - @memberjunction/work-queue-core@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 13a71da: Actions, scheduling, notifications and work-queue fixes (minor because HubSpot and LearnWorlds actions gain a `CompanyIntegrationID` param in metadata).
  - Business Central posts to the connection's `ExternalSystemID` only, reads its Credential through `CredentialEngine`, and takes `AuthorityHost` from the Credential within an Entra ID allow list. A connection that kept its company only on the Credential must now set `ExternalSystemID`. QuickBooks `GetGLEntries` filters by `DocumentNumber`.
  - Dropbox `ListObjects` returns every page and `SearchFiles` pages with a real cursor (`FileSearchOptions.pageToken`); Apollo retries a 429 with `Retry-After` up to 120 s.
  - MS Graph `ForwardMessage` reads the mailbox from `ContextData.Email`; received messages carry `Direction` and `BCCRecipients`.
  - Notification email/SMS go through `NOTIFICATION_EMAIL_PROVIDER` / `NOTIFICATION_SMS_PROVIDER` or `notifications.emailProvider` / `smsProvider` in `mj.config.cjs`; malformed `SecondaryScopes` rows are skipped and refused at save; uncached recipients get their roles read.
  - Engine-made action outcomes record `INPUT_VALIDATION_FAILED`, `PREVENTED_BY_FILTER`, `TIMEOUT` or `ABORTED`; Twitter delete checks ownership; Twitter and Instagram schedule actions return `NOT_SUPPORTED`; CRM, FormBuilders and LMS resolve their connection through `ResolveCompanyIntegration`.
  - The scheduler reloads jobs written without a cache event; scheduled actions receive `Context.ScheduledJobRunID` and `Context.Heartbeat`; Feature Pipelines refuse lookup settings on a non-FK target. The Record Set Processing guide now uses the PascalCase option names (`Source`, `Processor`, `ContextUser`, `BatchSize`, `MaxConcurrency`, `TriggeredBy`, `DryRun`, `Scope`).
  - `mj queue work` mints a provider per delivery above `--concurrency 1` and sweeps/reconciles when long-running; new `mj queue sweep`; SQS dead-letter copies carry `mj_source_message_id`.
  - Workflow breakpoints can be remembered per user and workflow: steps carry a stable `Configuration.stepId`, `taskGraphDebug.breakpointStepIDs` seeds them on a Debug run, and the debugger's step menu offers Remember / Stop Remembering where the host stores them (the AI test harness does).

- e97d093: Distribution installs no longer ship MJ Explorer's `@memberjunction/*` prebundle exclude. The monorepo needs it for its symlinked packages, but an app that installs MJ from npm then has `ng serve` resolve MJ libraries' third-party imports from the app's folder, so under pnpm the page fails to load until the app declares each one (6.2's markdown component lazy-loads `katex`). The distribution's `angular.json` keeps an empty exclude list, and `mj dev workspace` now adds `@memberjunction/*` to an app shell that links MJ in, and removes it on clean.

### Patch Changes

- 804537f: Server principal lookups go through one ladder (active system user, else lowest-ID active Owner, else none) instead of "first Owner, else the first cached user" or an untrimmed `Type === 'Owner'` comparison against the padded column. New `GetServerPrincipal` / `ResolveServerPrincipalFrom` in `@memberjunction/generic-database-provider` and `ResolveServerPrincipal` in `@memberjunction/server`; in-process CodeGen and RSU processing skip with an error when there is no principal. MJAPI logs at startup when a provisioning setting resolves to a non-Owner. The `newUserRoles` templates are tested against the shipped default, and an integration check asserts `User.Email` is unique.
- acd082e: Add collaborative MJ Documents, MJ Presentations (16:9 structured Slide Decks), MJ Spreadsheets (formulas, `=MJ.QUERY()` live governed tables, range charts, and round-trip `.xlsx` / `.csv` import & export), inline OLE Whiteboard editing, the Excel Office Add-in (`@memberjunction/excel-addin` + `@memberjunction/excel-addin-server`), and the unified **Library** application (`LibraryResource` + `<mj-library-workspace>`):
  - **Real-time Collaboration & Governance (`@memberjunction/core-entities`, `@memberjunction/server`, `@memberjunction/ai-agents`)**: Yjs CRDT collaboration rooms over WebSocket (`ArtifactCollaborationServer`), viewer-scoped permission delegation (`ArtifactPermissionEngine` across ownership, host-entity delegates, direct grants, and cascaded collection grants), governed document blocks (`EntityView`, `SavedQuery`, `DashboardPart`, `Artifact`, `InteractiveComponent`), `SlideDeckEngine`, and `SpreadsheetEngine`.
  - **Collaborative Artifact Viewers (`@memberjunction/ng-artifacts`, `@memberjunction/ng-conversations`)**: Rich Markdown document editor with Suggesting mode and word-level tracked changes, `.docx` / `.pptx` / `.xlsx` import and export services, interactive 16:9 Slide Deck studio and presenter view, collaborative Spreadsheet studio, and explicit Save/Commit inline Whiteboard canvas editing.
  - **Dedicated `Library` Application & Explorer Routing (`@memberjunction/ng-conversations`, `@memberjunction/ng-base-application`, `@memberjunction/ng-shared`, `@memberjunction/ng-explorer-core`)**: Ships a dedicated header-pinned `Library` application (`DefaultForNewUser: true`) alongside an untouched `File Browser`, preserves `Collections` and user-scoped `Agent Activity` (with an authorized `All Users` scope toggle and `Tasks` -> `Agent Activity` nav migration via `MOVED_NAV_ITEMS`) in `Chat`, removes arbitrary row caps on shared items, queries exact per-artifact latest versions, bounds remote Connected Drive text previews to 100 KB, and adds version-aware + overwrite-safe Connected Drive exports.

  **Upgrade & Environment Notes:**
  - **Required Server HMAC Secrets**: Configure dedicated `>= 32`-character secrets on `MJAPI` for collaboration WebSocket tickets (`MJ_ARTIFACT_COLLAB_HMAC_SECRET`, e.g. `openssl rand -hex 32`) and frozen live-block snapshots (`MJ_FROZEN_BLOCK_HMAC_SECRET`, e.g. `openssl rand -hex 32`). Both endpoints fail closed if their secret is unset or shorter than 32 characters; `MJServer` logs a startup warning when either secret is missing, and collaborative viewers display a live-sync unavailable notice while remaining safely read-only.
  - **Reverse-Proxy WebSocket URLs & Multi-Node Routing (`MJAPI_PUBLIC_URL`)**: `DocumentCollaborationService` derives the Yjs WebSocket endpoint directly from the browser's configured GraphQL URL unless `MJAPI_PUBLIC_URL` (`publicUrl`) is explicitly set on `MJAPI`, preventing `ws://localhost:4000` fallbacks behind reverse proxies. Multi-node `MJAPI` clusters should configure sticky WebSocket routing unless a distributed `ITicketReplayStore` is registered via `SetTicketReplayStore`.
  - **Existing Users & `Library` App Visibility**: New users receive the `Library` application automatically via `DefaultForNewUser: true`. Existing users who already customized their `MJ: User Applications` rows retain their existing app selections; they can enable `Library` in the Explorer App Switcher / Settings, or administrators can provision `UserApplication` rows (`ApplicationID = 'DB6B9D62-CB8E-417D-8A04-4CBC5F65CD9A'`) for pre-existing active users as a one-time post-upgrade step.
  - **Deployment / Rolling-Upgrade Note (`@memberjunction/server` + `@memberjunction/ng-artifacts`)**: `MJAPI` (`@memberjunction/server`) and `MJExplorer` (`@memberjunction/ng-artifacts`) require an **all-at-once coordinated deployment** rather than a mixed-version rolling upgrade. The collaboration protocol introduces incremental CRDT delta payloads on `version-saved` (`prevStateVectorB64` / `savedSnapshotB64`), the JSON `PayloadBase64` WebSocket relay envelope, and the `CollaborationTicketResult.ErrorCode` GraphQL field, which must be deployed together across server and web client bundles.

  Application metadata (`metadata/applications`), authorization metadata (`metadata/authorizations`, `metadata/authorization-roles`), entity metadata (`metadata/entities`), and artifact type metadata (`metadata/artifact-types`) change, so the release requires a consolidated metadata sync migration.

- 74950be: Open Apps can be installed from a folder in the consumer repository. `mj app install ./openapps/analytics` stores the app as a `file:` locator relative to the repository root (`file:openapps/analytics`), and `mj app upgrade`, `mj app remove` and `mj app check-updates` read the app from that folder. The folder, its `mj-app.json` and its SQL directories must be inside the repository with links resolved, so a link to a folder or file outside it is refused. The folder's version is the `version` in its `mj-app.json`. Its migrations, `-pg` migrations and teardown scripts are copied with the same rules as a GitHub download. Its npm packages are written as `workspace:*`, and the install stops before any change when a package of the app, or of any local dependency it installs, is not a project in the pnpm or yarn workspace. Remove reads the installed version's migrations and teardown scripts from the folder, so it stops before any change when the folder is at another version or was deleted; the `mj app remove` help says to restore the folder from git first.

  A dependency can name another local app with a `file:` locator, but only from an app that is itself installed from a local folder. `mj app upgrade --reapply` runs the upgrade again at the installed version, so changes in a local folder apply without a version bump.

  The engine reads every manifest, version and SQL file through an `OpenAppSource` (`GitHubAppSource` or `LocalAppSource`), selected by `ResolveAppSource`. GitHub installs call the GitHub client with the same arguments as before.

  The deterministic integration tier has a new bundle, `open-app-local-source` (IT178), that installs, upgrades and removes apps from a throwaway pnpm workspace against the live database. `@memberjunction/testing-integration` exports its fixture type, `OpenAppLocalSourceFixture`.

- e288291: PostgreSQL conversion fixes for Open App migrations (issue #5364).
  - sql-converter (`mj migrate convert`): T-SQL built-ins are no longer emitted as quoted identifiers (`"UPPER"(x)`, `"LEN"(x)`); `OBJECT_ID('s.T')` becomes `to_regclass('s."T"')` and `parent_object_id` becomes `conrelid` in constraint guards; `LIKE` patterns with character classes become `~` / `!~` regexes instead of CHECKs that accept every value; `IF COL_LENGTH(...) IS [NOT] NULL` column guards are translated and placed with the DDL, ahead of the backfill and CHECK that use the column; mid-batch `DECLARE @X = (SELECT ...)` variables are inlined where they are used; `Length=` / `Precision=` in CodeGen `UPDATE EntityField` blocks are quoted; CodeGen hierarchy inline TVFs convert with typed result columns and keep `+ 1` as arithmetic; CodeGen CRUD procedures and `__mj_UpdatedAt` triggers in an Open App schema convert instead of being skipped; `CREATE OR ALTER` routines are classified by kind, and hand-written Open App triggers, procedures and functions are commented out whole under a counted `NEEDS HAND AUTHORING` gap instead of passing through as live T-SQL. An `__mj_<App>.` schema qualifier is no longer quoted as if it were an `__mj_` column.
  - sqlglot-ts: `TINYINT` maps to `SMALLINT` (it was emitted as `UTINYINT`).
  - cli: `migrate convert --bake-codegen` and `migrate rebake` bake a baseline's CodeGen only for entities in the target `--schema`, not every schema in the working database.

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [804537f]
- Updated dependencies [e97d093]
- Updated dependencies [f49a2e1]
- Updated dependencies [add9e8f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [f49a2e1]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [16a66fc]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [51972e3]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [74950be]
- Updated dependencies [f671eff]
- Updated dependencies [4262206]
- Updated dependencies [e9472ef]
- Updated dependencies [0aff9f9]
- Updated dependencies [f53f828]
- Updated dependencies [eb27e92]
- Updated dependencies [cd8e5e5]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [e288291]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [a78d855]
- Updated dependencies [7747b73]
- Updated dependencies [c705137]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/core-entities-server@6.3.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.1
  - @memberjunction/work-queue-engine@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/codegen-lib@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.1
  - @memberjunction/metadata-sync@6.3.0-edge.1
  - @memberjunction/testing-cli@6.3.0-edge.1
  - @memberjunction/installer@6.3.0-edge.1
  - @memberjunction/db-auto-doc@6.3.0-edge.1
  - @memberjunction/aiengine@6.3.0-edge.1
  - @memberjunction/open-app-engine@6.3.0-edge.1
  - @memberjunction/sql-converter@6.3.0-edge.1
  - @memberjunction/sqlglot-ts@6.3.0-edge.1
  - @memberjunction/redis-provider@6.3.0-edge.1
  - @memberjunction/ai-cli@6.3.0-edge.1
  - @memberjunction/query-gen@6.3.0-edge.1
  - @memberjunction/record-cloning@6.3.0-edge.1
  - @memberjunction/cli-core@6.3.0-edge.1
  - @memberjunction/diagnostics@6.3.0-edge.1
  - @memberjunction/config@6.3.0-edge.1
  - @memberjunction/dynamic-packages@6.3.0-edge.1
  - @memberjunction/standards@6.3.0-edge.1
  - @memberjunction/work-queue-core@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 8fb8a07: Open App CLI messages and exit codes: `mj app check-updates` and migration downloads explain a private repository the credential cannot read, the credential message names the token in use and covers fine-grained and SSO tokens; `mj app remove`/`enable`/`disable` exit 1 once on failure; `mj migrate` without `--schema` uses the schema from `mj-app.json` and logs it.
- 2bf6237: Polish Citizen Agent Builder Docker runtime, audit CLI, and inactive credential decryption:
  - Fix `mj ai audit agent-run --list` (`FormatRunList`) to handle plain objects returned by `ResultType: 'simple'` when formatting as JSON, and safely normalize `Date | string` step timestamps in `AgentAuditService`.
  - Pass `-w /workspace` in `citizen-builder/scripts/query-run-history.sh` and `citizen-builder/scripts/sync-metadata.sh` so container CLI commands always resolve `/workspace/mj.config.cjs`.
  - Pass `API_PORT` and `EXPLORER_PORT` into the `mj` container, sync `GRAPHQL_URI` and `GRAPHQL_WS_URI` in MJExplorer's environment files when `API_PORT` is non-default, and display actual host ports in the container startup banner.
  - Cap SQL Server container memory (`MSSQL_MEMORY_LIMIT_MB`, default `3072`), run `mjapi` and `mjexplorer` directly under PM2 in `apps/MJAPI` and `apps/MJExplorer` so OOM exits are not masked by `turbo`, and add `globalPassThroughEnv` to `distribution.turbo.json`.
  - Suppress false-alarm `LogError` messages when decrypting fields on explicitly inactive rows (`IsActive === false` or `0`) in `GenericDatabaseProvider`.
- 93cae0c: `mj dev workspace` adds the linked repos' npm scopes to each app shell's `angular.json` prebundle exclude on join, records them in the sentinel, reports them in `status`/`doctor`, and `clean` removes exactly those entries (#3875).
- fcc8668: PostgreSQL converter: an `EXEC` inside a converted procedure body (such as CodeGen's spDelete cascade updates) now emits a call that works whether the callee takes typed parameters or a single `p_data JSONB` argument, and passes `0`/`1` to `_Clear` flags and known boolean columns as `FALSE`/`TRUE`. Before, these calls used typed arguments and integer literals, so deleting a record with dependents failed at run time with `function ... does not exist` (for example, deleting a conversation). The call logic is now shared with the top-level EXEC conversion.

  Converted procedure bodies also handle three more T-SQL forms: `SELECT @a = x, @b = y ...` becomes `SELECT x, y INTO p_a, p_b ...` (before, it became a comparison with no destination); `OUTPUT` parameters become `INOUT` when the procedure returns no rows (before, they were `IN` with `RETURNS VOID`, so the caller got nothing back); and `0`/`1` compared with a known boolean column, such as `ci.IsActive = 1`, becomes `FALSE`/`TRUE`.

  `mj migrate convert` without `--split` now warns when a migration contains CodeGen CRUD procedures, and names `--split --bake-codegen` as the way to write them natively for PostgreSQL.

- d87bb40: Declare the repo-root data (metadata/, migrations/, metadata-optional/ and other repo-root files) that these packages' tests read as a turbo `test` input, so a change to that data re-runs them instead of replaying a cached pass. Adds a package `turbo.json` to each; no runtime change.
- f0c7dcd: Add `mj doctor value-lists`, which finds rows whose value-list field holds a value outside its list (they fail validation on their next save) and can set named fields to `ListOrUserEntry`. Add the `migration-string-collation` standard, which flags new string columns in migrations that do not declare a collation.
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [8fb8a07]
- Updated dependencies [76dc1bb]
- Updated dependencies [064f9a9]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [2bf6237]
- Updated dependencies [a01e840]
- Updated dependencies [ed5c6e2]
- Updated dependencies [6555a44]
- Updated dependencies [c3a1be6]
- Updated dependencies [7bbc72f]
- Updated dependencies [1ce1b80]
- Updated dependencies [9cd37bd]
- Updated dependencies [a0079ce]
- Updated dependencies [0ebebfe]
- Updated dependencies [16ac431]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [3f95ef5]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [a894cd0]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [fcc8668]
- Updated dependencies [6fd9fb7]
- Updated dependencies [2aa1c10]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [1e73a8d]
- Updated dependencies [7069bfe]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [f0c7dcd]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/open-app-engine@6.3.0-edge.0
  - @memberjunction/codegen-lib@6.3.0-edge.0
  - @memberjunction/testing-cli@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ai-cli@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.3.0-edge.0
  - @memberjunction/installer@6.3.0-edge.0
  - @memberjunction/sqlglot-ts@6.3.0-edge.0
  - @memberjunction/cli-core@6.3.0-edge.0
  - @memberjunction/aiengine@6.3.0-edge.0
  - @memberjunction/record-cloning@6.3.0-edge.0
  - @memberjunction/sql-converter@6.3.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.0
  - @memberjunction/core-entities-server@6.3.0-edge.0
  - @memberjunction/redis-provider@6.3.0-edge.0
  - @memberjunction/standards@6.3.0-edge.0
  - @memberjunction/work-queue-engine@6.3.0-edge.0
  - @memberjunction/db-auto-doc@6.3.0-edge.0
  - @memberjunction/metadata-sync@6.3.0-edge.0
  - @memberjunction/query-gen@6.3.0-edge.0
  - @memberjunction/diagnostics@6.3.0-edge.0
  - @memberjunction/config@6.3.0-edge.0
  - @memberjunction/dynamic-packages@6.3.0-edge.0
  - @memberjunction/work-queue-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 73fa918: Enhance agent-first tooling across MemberJunction with machine-readable diagnostics, hardened secret redaction, and native CLI execution trace auditing:
  - **Machine-Readable Diagnostics (`mj doctor --format json`)**: Added canonical format flag and `--scope [install|runtime|ai|metadata|agent]` filtering to `mj doctor`. When JSON format is requested, suppress all terminal formatting and output structured diagnostics adhering to the `Diagnostics.toJSON()` schema, exiting non-zero on failure.
  - **Diagnostic Codes & Subsystem Probes**: Added stable machine-readable check codes, scopes, contextual evidence, and actionable remediation descriptors. Added checks for `MJ_BASE_ENCRYPTION_KEY` and AI provider credentials (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`).
  - **Hardened Secret Redaction**: Extended credential pattern matching in `ReportGenerator` across sensitive environment variable names (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`, etc.) and high-entropy token shapes (`sk-...`, `Bearer ...`, `ghp_...`, JWTs) across file snapshots, markdown reports, and container service logs.
  - **Native CLI Trace Auditing**: Updated `citizen-builder/scripts/query-run-history.sh` to delegate to native `mj ai audit agent-run`, supporting `--format json`, step-by-step inspections, error audits, and agent name filtering.
  - **Citizen Agent Builder Documentation & Skills**: Detailed the complete 11-step agent engineering loop in `citizen-builder/AGENTS.md` and `README.md`, updated skill templates (`test-agent`, `package-agent`) to use native JSON auditing, and bundled updated template assets into `@memberjunction/cli`.

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
- d122a41: DOM-grounded selection and replay scripts for Computer Use tests.

  A Computer Use test currently pays full vision-model price on every run, re-deriving
  the same sequence of clicks against a build that changed nothing it touches. This makes
  the first passing run _compile_ a replay script that later runs _execute_ through the
  same browser adapter — no screenshots, no model calls — with the model returning only
  when replay stops working, which is exactly when a fresh derivation is worth paying for.

  **DOM selection.** Element grounding hands the model an indexed list of the page's
  interactive elements (role, accessible name, selector) so it acts by index instead of by
  coordinate; a recorded target is then the element the model actually chose rather than
  where its bounding box happened to be. `resolveActionLocator` narrows an ambiguous
  selector to a single locator before acting — preferring visible matches, then the
  smallest by area, which for a `:has-text()` ancestor chain is the element the model
  meant. A multi-match is a guaranteed strict-mode throw today (and worse than a lost
  click: the page does not change, so the loop detector ends the run as `LoopDetected`), so
  disambiguating cannot regress any action that currently works.

  **Replay.** Each step carries a multi-signal locator (selector primary; role + name as
  the heal fallback), a fail-fast precondition, and a postcondition that confirms the step
  advanced the page the way the recording did. Scripts are keyed by build hash, app
  version, and goal hash: an exact build match replays with no healing expected, any
  mismatch replays with healing, and a changed goal falls back to the model. Variable
  _values_ are never stored — recording tokenizes them to `%name%` and replay substitutes
  fresh values — so a script holds no credentials and stays valid when the values change.
  A replayed run is scored by deterministic goal postconditions distilled from the passing
  run, not by a model verdict, which is what keeps the tier free.

  **Storage.** Scripts live in the test row, at `Configuration.ReplayScript` on
  `MJ: Tests`. That column already exists, so there is **no migration** — this registers
  JSONType metadata on it (`ITestConfiguration`, alongside the ~20 JSONType columns already
  registered this way) and CodeGen emits a typed `ConfigurationObject` accessor. Reads are
  free because the TestingEngine already caches the entity. `ITestConfiguration` declares
  only framework-level properties over an index signature, so each driver's own
  configuration passes through untouched and a future framework option is an interface edit
  rather than a migration. The script shape necessarily exists twice — once as
  `ComputerUseTrace`, once as the JSONType, because CodeGen emits the definition into
  `core-entities`, which sits below the engine package. `__tests__/script-store.test-d.ts`
  holds the two field-for-field with vitest `expectTypeOf`, checked by tsc through
  `typecheck` in `vitest.config.ts` — the same idiom as the related-record-collection type
  tests in `core-entities`. The assertions were confirmed to fail on injected drift rather
  than assumed to work, since that precedent's own typecheck program was once empty and
  every assertion passing for free.

  **Fallback and review.** A diverged replay falls back to the model within the same
  attempt. The re-derived script does not take effect on its own: it lands in
  `PendingReplayScript` and replay keeps using the promoted `ReplayScript` until someone
  runs `mj test scripts`, sees what changed, and promotes it — so a UI change can never
  rewrite the suite unnoticed. The listing separates routine selector churn from a moved
  target, verb, or URL. A test's first script skips the gate, having no baseline to be
  diffed against. Until a pending script is promoted, the affected tests fall back on
  every run: they stay green and pay full model price, which is the cost of not letting
  the suite rewrite itself. The fallback restarts clean rather than inheriting
  the failed replay's memo, and a replay is never re-recorded (that would launder healed
  selectors into storage without re-deriving them). A test can refuse the pathway with
  `Configuration.AllowLLMFallback: false`, which makes a divergence the result instead —
  the right setting wherever a silent re-derivation would paper over the regression the
  test exists to catch. Defaults to `true`.

  Also adds `tier` and `ReplayTelemetry` (healed/diverged counts) to the testing-framework
  result types, so drift is visible per attempt and survives a green fallback. Design doc:
  `plans/regression-testing/dom-selection-and-replay-design.md`.

  **MetadataSync — JSON sub-property externalization.** `pull.externalizeFields` accepted
  entity fields only, so it could move a whole column into a side file but not a single
  property inside a JSON column. An entry may now be a dotted path (`Configuration.ReplayScript`),
  which externalizes that leaf and leaves an `@file:` reference in its place; push already
  resolves nested references, so there is no push-side change. A property the record does not
  carry is skipped entirely, and a whole-field config wins over its dotted paths. Pull's
  existing-file discovery moved to `lib/existing-record-files.ts`.

  **MJExplorer — a readiness beacon for automation.** The shell publishes `data-mj-ready="true"`
  on `<html>` when the active route's resource has finished loading, so a browser-driven suite
  can poll a fact instead of comparing screenshot hashes. The attribute is inert — nothing in
  the product reads it and no styling keys off it — and it is published from the `loading`
  accessor so all ~22 assignment sites stay correct.

  **Prompt model change.** The Computer Use controller and judge prompts in core `metadata/prompts`
  move from `Gemini 3.1 Flash-Lite` to `Gemini 3.6 Flash` and gain `Temperature`/`Seed` for
  determinism. This applies to every instance that syncs `metadata/`, not only the regression suite.

- d86bcbc: Engine and shared-cache hardening: phases 1–3 (items 2.1–2.3, 3.1, N7, N11) and the non-breaking part of Phase 5 of `plans/engine-cache-architecture-plan.md`. The related-record collection migration is in its own change.
  - **Polled entities no longer fill Redis with write-only keys.** `MJ: User Routines`, `MJ: AI Agent Session Bridges` and `MJ: Action Execution Logs` are read on a schedule with a timestamp in the filter, so every poll minted a permanent cache key and published it to every server. They are now `AllowCaching = false` (metadata).
  - **Shared cache entries expire (default one hour) without leaking the index.** `RedisLocalStorageProvider` defaults `defaultTTLSeconds` to 3600 (`0` disables it; MJAPI reads `REDIS_TTL_SECONDS` or `cacheSettings.sharedCacheTTLSeconds`). The ever-growing `__categories__` set is gone. RunView entries are indexed per entity in `{prefix}:__group__:RunViewCache:<Entity>`, pruned on read. `ClearCategory` and `GetCategoryKeys` use `SCAN`. `ILocalStorageProvider.SetItem` accepts optional `{ TTLSeconds, IndexGroup }`, and providers may implement `GetIndexGroupKeys`.
  - **A save now reaches cache entries written by other servers**, not only those this process knows about. When a save finds that an indexed entry has expired, it invalidates the entry, so peer engines reload instead of staying stale.
  - **Identical cross-server payloads are skipped.** `BaseEngine` compares the payload's (primary key, `__mj_UpdatedAt`) pairs with the rows it holds, and skips the re-materialization, rebuild and notification when they match. Slot maintenance now stamps `maxUpdatedAt` from the rows rather than the clock.
  - **Permission-constrained engines stay empty.** Payloads from other servers never fill a config the user cannot read. Engines that load before `LocalCacheManager` initializes still register their cross-server callbacks.
  - **A cached slot that expired under a running engine now notifies peers whichever server takes the next save.** Engines hold rows in memory and never re-read their slot, so when a slot expires the save that would normally rewrite it has nothing to rewrite and publishes nothing. The slot's fingerprint is now also recorded when a process _reads_ it — previously only the process that wrote it knew — so the save still invalidates it and every peer reloads. Shared stores only: on a process-local store there are no peers, and indexing reads would suppress the category scan that finds slots persisted from an earlier session.
  - **Degradations are visible in production** through the new `LogWarning`.
  - **The periodic database checks now run only where an entity declares it can drift.** The engine sweep and the user-cache staleness check both compared held rows with the database on a timer. They now visit only entities whose `TrustServerCacheCompletely` is `false` (the user-cache check also runs whenever the cache is shared across processes) — MJ's existing declaration that rows can appear without firing an event (and the flag a database CHECK already requires for `AllowDirectSQLInsert`/`Update`/`Delete`). The user cache's periodic full reload (`databaseSettings.metadataCacheRefreshInterval`, in milliseconds, default 180000) is gated the same way — it previously reloaded every user and role unconditionally, which on its own kept the database awake. The engine sweep visits an untrusted entity only when a loaded engine holds it as a config. Untrusted entities read only through one-off `RunView` calls are never swept. The user-cache staleness check (two aggregate queries) runs on any fleet sharing a cache, because a lost notice would otherwise leave a deactivated user or revoked role in force on a peer. Any recurring query prevents Azure SQL serverless auto-pause, so a deployment that needs the database to idle must set `engineSweepIntervalSeconds` to `0` (with or without Redis, unless no loaded engine holds an untrusted entity) and, on a shared-cache fleet, `userCacheCheckIntervalSeconds` to `0`. `engineSweepIntervalSeconds: 0` / `userCacheCheckIntervalSeconds: 0` still disable the timers outright.
  - **`BaseEngine.GetStateCensus()`** reports what an engine holds, including derived-state counts. It is exposed by the `EngineStateCensus` GraphQL query (system user only).
  - **The CLI clears the shared cache after it changes the database** (closes #4083). When `REDIS_URL` is set (in the environment or the dotenv file the CLI loads; prefix `REDIS_KEY_PREFIX`), `mj sync push`, `mj codegen` and `mj migrate` clear the RunView, query, dataset and metadata categories and the metadata snapshot, so every server reloads its engines and re-checks its metadata.
    - `mj sync push` clears after a successful push **that wrote rows**, and after a failed one **only when it left rows behind**. A cancelled push, or one that created, updated and deleted nothing, does not clear: a no-op push runs in every deploy, and clearing after it would drop every server's cache for nothing. Since #4550 an atomic push (the default) rolls its writes back and says so, so a clean rollback does not clear either. A push whose outcome cannot be read still clears. A non-atomic push that fails reports exactly what stayed committed, and that does clear; an outcome the CLI cannot read clears too.
    - Opt out with `--skip-cache-clear` or `MJ_SKIP_SHARED_CACHE_CLEAR=1`. The new `mj cache clear [--dry-run] [--category]` does the same on demand, for example after direct SQL.
    - `ClearSharedCacheCategories` accepts `IncludeMetadataSnapshot` (default: on when no categories are given).
    - A server that hears the metadata snapshot was removed runs its staleness check (with up to 2 s of random delay, `ProviderBase.PeerMetadataNoticeJitterMs`) and reloads only if the database changed.
  - **The user cache now hears about users created on other servers** (plan §15). `UserCache` is consulted on the authentication path but had no invalidation path at all: it is not a `BaseEngine`, so neither the sweeper nor shared-cache events reached it, and its optional poll is off by default. A user created on one server was invisible to every other server until that server restarted — a newly onboarded organization's first API key was rejected as "invalid or expired" until then.
    - It now reloads when `MJ: Users` or `MJ: User Roles` rows are saved or deleted in this process, and tells other servers through a key-only notice on the shared cache (they reload after a short random delay). A shared-cache clear from the CLI heals it too.
    - `RefreshIfChangedInDatabase()` compares two row counts and the newest `__mj_UpdatedAt` with the database and reloads only on a difference; MJAPI runs it on the new `cacheSettings.userCacheCheckIntervalSeconds` (default 300, 0 disables).
    - New `UserCache.FindUser({ ID | Email })`: a hit is answered from memory, a **miss is checked against the database** instead of being reported as "no such user". Prefer it over `Users.find(...)` on any path that decides whether a request is allowed. MJServer's `verifyUserRecord` uses it.
    - Measured on SQL Server and PostgreSQL with three servers on one Redis: a user created, given a role, or deactivated on one server reaches the others in about a second; with unshared caches (the old behaviour) it never arrives.
  - **`cacheSettings` now take effect.** `LocalCacheManager.Initialize` applies a configuration passed by a later caller, so the settings a host hands to `StartupManager` are no longer dropped because the database provider initialized the cache manager first (every knob — `maxMemoryMB`, `maxPercentOfCachePerEntity`, `defaultTTLSeconds`, `evictionSweepIntervalSeconds`, `verboseLogging` — was inert). `UpdateConfig` re-arms the eviction sweep.
  - **Shared-cache entries are no longer aged out by each process's own clock.** With a store shared across processes, expiry is left to the store; a local `defaultTTLSeconds` would have had every server deleting the same keys on its own schedule and publishing an invalidation for each.
  - **Expiry is per category, and proxy keys never expire on their own.** New `RedisProviderConfig.categoryTTLSeconds` (default `{ default: 0 }`). The metadata timestamps key and a dataset's `_date` key are written after what they vouch for, so a single TTL let them outlive it: a server booting into that window adopted a freshness claim with no payload behind it and served empty metadata as current, and the dataset check threw. A metadata load now adopts stored timestamps only alongside their payload, and `IsDatasetCacheUpToDate` reports out-of-date instead of throwing.
  - **The Redis index-group prune fails closed.** An unusable pipeline reply keeps every member; it previously treated unanswered members as dead and removed live keys from the index, after which a save never invalidated peers' copies of that entity.
  - **Every transaction batches its cache maintenance, not just `BeginEntityTransaction`.** The raw `BeginTransaction` / `CommitTransaction` / `RollbackTransaction` path now opens and settles the same batch, so the 41 call sites that use it — new-user creation on first login, the magic-link service, the roles/users sync resolver, `MergeRecords`, every generated cascade-delete override — get one cache write per slot on commit instead of one per save, and a rollback no longer leaves rows in the shared cache that were never committed. A failed commit invalidates rather than writing.
  - **A transaction handle released or reset with a batch still open no longer disables the cache for its entities.** New `LocalCacheManager.AbandonEntityEventBatch`, called from `ReleaseIndependentInstance` and `ResetTransactionState`: the batch is dropped and its entities invalidated. Previously the batch became unreachable while its entities stayed marked pending, so every cached read of them missed for the life of the process.
  - **The engine sweep writes shared slots under the same lock the event path uses** (new `LocalCacheManager.ReplaceRunViewResultLocked`), so a sweep can no longer clobber a peer's in-flight read-modify-write.
  - **The sweep's freshness probe is robust.** It compares the held newest-`__mj_UpdatedAt` the way SQL `MAX` does (ignoring nulls), so one un-stamped row no longer makes a config reload on every interval forever; it selects `MAX(__mj_UpdatedAt)` only for entities that have the column, comparing by row count alone otherwise; and on SQL Server a failed batched probe falls back to per-item probes instead of failing every entity in the engine.
  - **A reloaded engine property is emitted once, after its derived state is rebuilt**, so subscribers never observe rows with the previous load's derived state.
  - **The user cache waits for the writing transaction before reloading.** A save raises its event inside the transaction that made it, so the reload used to read a database that did not have the row yet — and told other servers to reload early. It now waits for the transaction to settle (bounded), and on a miss reads only that user's roles rather than scanning the whole role table, with the remembered-miss map bounded so repeated lookups of unknown addresses cannot grow it.
  - **`mj migrate` clears the shared cache when it changed something, and only then.** A run that applied no migrations no longer makes the whole fleet drop its cache; a run that applied migrations before failing now does clear, matching `mj sync push`.
  - **`mj cache clear` reports per category and fails loudly.** A category that could not be cleared is warned about and exits non-zero instead of printing a key count and "servers will reload"; an unknown `--category` is rejected rather than silently doing nothing. New `RedisLocalStorageProvider.ClearCategoryChecked`; `SharedCacheCategoryClear` carries `Ok`/`Error`.
  - **Six CLI commands stop paying the full bootstrap.** oclif command ids are colon-separated, so the space-form entries in the light-command list (`cache clear`, `plugin add`, `migrate create`, `migrate convert`, `dev workspace *`, `codegen manifest`, `dbdoc *`) never matched — `cache clear` measured 2.44–2.62 s against 0.17–0.19 s once its id matched, on the same build. A test now fails on an entry that cannot match a real command id.
  - **An emptied Redis index-group set is deleted** rather than left behind as a persistent empty set that a `volatile-*` eviction policy can never reclaim.
  - **A category clear only reloads engines when the RunView category is cleared.** Clearing metadata or datasets no longer triggers a reload per category.
  - **The cache registry stays in each process on a shared store.** New `ILocalStorageProvider.SharedAcrossProcesses`, declared by the Redis provider. Servers no longer overwrite one shared registry key or broadcast it.
  - **Metadata changes reach other servers in seconds, as a small notice.** `RedisLocalStorageProvider` accepts `publishModes` / `defaultPublishMode` (`'full'`, `'notice'` or `'none'` per category). MJAPI publishes RunView rows in full and metadata-snapshot writes as key-only notices; everything else is not published. A server that hears a notice runs its metadata staleness check and adopts the shared snapshot. Previously each metadata save broadcast about 21 MB to every server, and other servers only noticed at the next poll (3 minutes by default). Browsers are now relayed only RunView changes.
  - **`SQLServerDataProvider.RefreshIfNeeded` passes its arguments through**, so event-driven metadata checks are no longer throttled away.
  - **The scheduled-job stale-lease sweep reads the database directly** (`BypassCache`).
  - **Servers load from the shared cache from the start.** A database provider installs `ProviderConfigDataBase.LocalStorageProvider` before loading metadata, and `StartupOptions.cacheManagerConfig` reaches `LocalCacheManager` (MJAPI's `cacheSettings` now take effect). MJAPI builds and subscribes to Redis before connecting to the database. A server that starts after the cache is warm reads metadata and startup-engine data from Redis instead of the database: 14 queries instead of 111 in the fleet test, with no broadcasts.
  - **Concurrent saves on different servers no longer lose rows from a shared cache entry.** `RedisLocalStorageProvider.WithKeyLock` (new optional `ILocalStorageProvider` member) serializes `LocalCacheManager`'s in-place read-modify-write across processes. If the lock cannot be taken, the entry is invalidated instead. One gap remains: a save that waits more than 5 s for the lock invalidates without it, and if the holder then writes a slot built from older rows, that save's row is missing until the slot is next reloaded. This is rarer than before, when there was no lock at all. In the fleet test, concurrent saves previously left the shared entry — and the servers that adopt it — permanently missing rows in up to 80% of rounds; 0 of 20 rounds disagree now.
  - **A PROVIDER transaction updates each cached result once, on commit, and never with rolled-back rows.** `DatabaseProviderBase.BeginEntityTransaction` opens an entity-event batch on the provider. This covers `BeginEntityTransaction` and `RunInEntityTransaction`. Raw `provider.BeginTransaction()` opens the same batch, but `CommitTransaction` closes it before running post-commit tasks, so an engine's `CacheLocal` slot is still rewritten once per save there (100 saves gave 101 slot writes, against 1 under `BeginEntityTransaction`). It does **not** cover `TransactionGroup.Submit()` / the `ExecuteTransactionGroup` resolver, which open a transaction directly on the connection pool rather than through the provider, so each item still publishes its own update — measured on two live servers as 40 rows producing 40 messages and 11.4 MB. That path is #4250. The saves and deletes inside it are recorded, then applied when the outermost scope settles. On commit, each affected RunView cache entry gets one read-modify-write, one write and one publish. On rollback or failure, the affected entries are invalidated. While a batch has pending changes for an entity, cached reads of that entity miss and fills are not stored, so code inside the transaction still reads its own writes. New public `LocalCacheManager.BeginEntityEventBatch` / `EndEntityEventBatch` / `RunInEntityEventBatch` / `IsBatchingEntityEvents` and `ApplyRowChanges`. Measured in the fleet test on one build, 100 records on 3 replicas: saving them one at a time costs 111 slot writes and 9.96 MB published, and every other server does 100 handler calls, ~100 rebuilds and 190 ms of work; the same 100 saves in one `BeginEntityTransaction` cost 12 writes and 3.45 MB, and each peer does 1 handler call, 1 rebuild and 3 ms. Deleting them one at a time costs 100 writes and 6.53 MB against 1 write and 17.5 KB. Before, a rolled-back transaction left its rows in the shared cache. When several cross-server payloads for one engine property arrive together, `BaseEngine` now materializes only the newest.
  - **An operator runbook for enabling sweeping** is in `guides/CACHING_AND_PUBSUB_GUIDE.md`: the four periodic checks and their settings, how to declare an entity as drifting, and why the metadata snapshot must be invalidated for a declaration to take effect (a restart alone is not enough, because a warm-booting server adopts the existing snapshot). Note that enabling the metadata sweep is itself a metadata change, so it needs one explicit `mj cache clear` or `mj sync push` to break the circle; after that it keeps metadata converged on its own.
  - **Metadata changed outside MJ now reaches running servers, if you say it can.** A new metadata sweep (`cacheSettings.metadataSweepIntervalSeconds`, default 300, 0 disables) compares this process's metadata with the database and reloads when it differs. Metadata staleness was otherwise entirely event-driven — a `BaseEntity` write to a member entity, a peer's snapshot notice, or a CLI clear — so metadata written with raw SQL was never noticed by a running process. The sweep reads the database **only when one of the entities the metadata is built from declares `TrustServerCacheCompletely = false`**; on a stock installation none do, so it issues no query and takes no lease. New `ProviderBase.SweepMetadataAgainstDatabase()` and `MetadataMembersDeclaringDrift()`.
  - **Changes made outside MJ now reach running engines.** `BaseEngine.SweepAgainstDatabase()` compares each loaded config's row count and newest `__mj_UpdatedAt` with the database (new optional `IRunViewProvider.GetRunViewsDatabaseStatus`, implemented by `GenericDatabaseProvider`), reloads what differs, and writes the fresh rows to the shared cache once so every server adopts them. `BaseEngineSweeper` runs it on an interval. MJAPI starts it from `cacheSettings.engineSweepIntervalSeconds` (default 300, 0 turns it off). On a shared cache, one server per interval sweeps each engine, using the new optional `ILocalStorageProvider.TryAcquireLease` / `ReleaseLease` (`SET NX PX` on Redis). In the fleet test, a direct SQL change reached every server in 1.28 s and 1.49 s against a 3 s interval, with exactly one replica sweeping and reloading while the others adopted its payload; before, it was never seen. The entity must declare `TrustServerCacheCompletely = false` — see the gating note above.
  - **Servers that start together no longer all query the database.** `StartupManager` takes a shared warm-up lease around engine loading (`StartupOptions.warmupLeaseMs`, default 30 s, 0 turns it off). The first server fills the cache and the others load from it, so fleet boot cost grows by **14 database calls per additional server instead of 111**: three simultaneous servers make 139 calls (111 + 2 x 14) and five make 167 (111 + 4 x 14), with every replica converging on an identical state.
  - **Periodic metadata checks no longer download the whole snapshot.** On a shared cache, each check now reads only the stored timestamps and loads the multi-megabyte snapshot only when another server stored a newer one.
  - **Entity Record Document syncing reads existing documents from the database** (`BypassCache`) instead of writing a cache entry per batch that its own saves discard.
  - **The PostgreSQL integration bootstrap now runs the startup engines**, as MJAPI does, so engine-backed checks run against loaded engines on PostgreSQL.
  - **`TemplateEngineBase`** now groups template content and params in one pass instead of filtering both arrays for every template, which also makes its rebuild idempotent — the shape #4470 fixed in `AIEngineBase`. Engines with non-trivial derived state should carry a unit test that runs the rebuild twice and compares the result; see `baseEngine.derivedStateIdempotency.test.ts`.

- b545842: Rubric evaluators are pluggable. `RubricEngine` creates the evaluator a call names through the class factory (`BaseRubricEvaluator`), so a host can register its own and run it from `EvaluateRecord`, an agent-rubric link's `EvaluatorConfig`, a calibration test, the Evaluate Record Against Rubric action, or `mj rubric evaluate`. Adds a `Decision` evaluator that scores every level-scale criterion as a typed Score question on a Decision-type model (Default Decision: Jev, then LLM Decision) in one call. The LLM evaluator now honors `PromptID`/`PromptName`, `ModelID`, `Mode`, and `Samples`. Self-check, production sampling, and the rubric test oracle honor the link's whole evaluator selection. Evaluations record the evaluator's own type and name, and `AIPromptRunID`/`AIAgentRunID` now point at the run that produced the evaluation instead of the subject. The minor bump is for the updated Evaluate Record Against Rubric action metadata.

  The LLM evaluator's prompts are now metadata. It builds template data and composes three stored prompts into one call: **Rubric Evaluator** (the parent, which owns the JSON reply contract), a **judge** rendered into its `judgePrompt` slot through the prompt runner's child-prompt composition, and **Rubric Criterion**, which renders each criterion (the Decision evaluator asks the same text). The subject is a separate, nonce-delimited user message. `PromptID`/`PromptName` now name the judge; `SystemPromptID`/`Name`, `CriterionPromptID`/`Name`, and `ModelSelection` are new settings. The packaged template copy and `RenderRubricEvaluatorPrompt`, `BuildRubricEvaluatorMessages`, and `FillRubricEvaluatorTemplate` are removed; `BuildCriteriaPromptData`, `PromptData`, `RenderCriteriaText`, and `BuildSubjectMessage` replace them, and `RubricPromptService` gains `RenderCriteria` and `Preview`. Sixteen judge prompts ship, a default and one per core agent (Research Agent and its sub-agents, Sage, Query Builder, Query Strategist, ActionSmith, SkillSmith, Codesmith, Database Designer, Duplicate Resolution, Infographic), every core agent's rubric link names its own, and Sage gains an **Assistant reply** rubric and a Core agent rubrics test. The `llm-judge` oracle runs through the same prompts and accepts a `judgePrompt` config. Agent evaluation tests now propagate the agent link's evaluator configuration to implicit rubric oracles, conversational agent responses fall back to `Message` when `FinalPayload` is empty, and `TraceValidatorOracle` orders step records by `StepNumber` instead of `Sequence`.

- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

- 4b9542c: SQL pipeline redesign. Stored queries are now written in a specified language, the MJ Query language (`guides/MJ_QUERY_LANGUAGE.md`), which is checked when a query is saved and before every render. Queries are rendered, then composed, behind a lexer-based safety gate, with per-request dialects, paging, materialized reads and field-level security applied to the rendered statement. A query's fields, parameters and entities now come from the database server's description of the query and from MJ's template parser, and any saved query can be refreshed on demand with `mj query refresh`, the `Query.RefreshExtraction` remote operation, or "Refresh metadata" in Explorer.

  ### New features

  **SQL parsing and dialects** (`@memberjunction/sql-parser`, `@memberjunction/sql-dialect`). SQL dialects are split into facets, and query-only dialects cover external data sources. `@memberjunction/sql-parser` gains a dialect-aware lexer (`SqlTokens`), `QueryTemplate` (the MJ Query language parser and save-time checks), the tolerant structural parser `SqlDocument` with its analyses, `EditSet` transforms that edit the SQL as written instead of regenerating it, and `StrictFragmentValidator`, the fail-closed screen for caller-supplied SQL fragments. The language includes `<name>.length` (`{% if Codes and Codes.length > 0 %}`) and the inline if (`{{ MaxRows | sqlNumber if MaxRows else 12 }}`), which many stored queries use; any other attribute access is refused.

  **Query metadata in the schema** (`@memberjunction/core-entities`). The schema records what the database server reports about a query's output: `QueryField` gains `SourceEntityFieldID` (linked to the entity field, cleared when that field is deleted), `IsNullable` and `SourceObjectName`, and `DetectionMethod` allows `Database` and `Parser`; `Query` gains `ExtractedSQLHash`, `ExtractionStatus` (`OK`, `Warning`, `Error`, `Skipped`) and `ExtractionMessage`. `MJ: Queries` declares `Parameters`, `Fields` and `Entities` collections, so a query and the child rows it declares save as one graph, and declared rows win over extraction for the same name. Query field nullability and source entity field are part of a query's definition signature.

  **Metadata sync** (`@memberjunction/metadata-sync`). `mj sync push` saves `relatedEntities` groups through a parent's declared collection, in the parent's graph save, and `mj sync pull` writes new records in the `collections` format. The `relatedEntities` file format keeps working.

  **Extraction on save** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Saving a new or edited query extracts its metadata from the database server's description of the query (the base render and one render per `{% if %}` branch) and from MJ's template parser: output fields with exact types, nullability and their source entity field, parameters with composition pass-throughs, the entities it reads (`DetectionMethod` `Parser` on parameters and entity links), and its dependencies. Facts are corrected on every row; authored annotations (descriptions, a `Manual` parameter's type, default, sample and filters) are kept. Doc comments (`{# @param / @field #}`, trailing `--:`) count as authored, and an authored parameter the SQL no longer uses is kept and flagged. `UsesTemplate` comes from the lexer, and `ExtractedSQLHash`, `ExtractionStatus` and `ExtractionMessage` record each run: external-data-source queries are `Skipped`, and a describe failure is an `Error` that keeps the stored rows. The derived rows are written as the system user, and the LLM only fills empty descriptions after the save commits (skipped with `SkipEntityAIActions`). `MJQueryEntityServer.ExtractionOverride` (`Auto` / `Skip` / `Force`) controls extraction per save, and `SkipEmbeddings` is honoured. A query that reads a table named by a template parameter (the External Change Detection queries) keeps its declared fields instead of describing a sample table.

  **Refresh without changing SQL** (`@memberjunction/core-entities-server`, `@memberjunction/cli`, `@memberjunction/codegen-lib`). `QueryExtractionService` (`RefreshQuery`, `RefreshQueries` by ID, name or full path, category path, entity read, or all) runs the same extraction a save runs: one transaction per query, the queries a composition depends on first, a dry run that reports the changes without writing, and an optional LLM description pass. Each query gets a report: its outcome, the child rows added, updated and removed, flagged parameters and the run's diagnostics. The entry points are the `Query.RefreshExtraction` remote operation (long-running with progress; API keys need the new `query:refresh` scope), `mj query refresh [--id|--name|--category|--entity|--all] [--dry-run] [--with-ai] [--format text|json]`, and a CodeGen pass that re-binds the queries reading an entity whose fields were added, dropped or changed type. That pass records a query the change broke as an `Error` with the server's message, and warns when a query authorized by its role list gains a field-restricted column.

  **Explorer** (`@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-query-viewer`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-code-editor`). The query form saves the query with its parameters, fields and entity links as one graph save; a refused save lists each finding with its rule code, line, column and fix, and marks it in the SQL editor (`<mj-code-editor>` gains `SetDiagnosticMarkers` and `RevealPosition`). The form shows the extraction status and message, and its field and parameter grids show how each row was detected, nullability and the source entity field (as a link) or server-reported object; facts are read-only and annotations editable. "Refresh metadata" in the form and in the Query Browser (the selected query, a category, or all) always runs a dry run first, shows live progress and a per-query report with change counts and a drill-in, then applies on request; a user setting skips the dry run for single-query refreshes. The save-query dialog, the data artifact's "update query" and the Query Browser editor show the server's findings instead of a generic failure; findings travel as text lines read with `ParseQuerySaveMessage` / `ParseQueryDiagnostics`.

  ### Improvements
  - **Shipped queries declare their metadata** (`metadata/queries`). Every shipped query declares its parameters and output fields, with field facts taken from the database server's description; primary keys reuse the IDs earlier releases gave the rows. `GetAgentRunTree` filters its parameters, the composition demo names its targets by full path, and 17 shipped queries gain PostgreSQL variants.
  - **External Change Detection queries take server-set values** (`@memberjunction/external-change-detection`). Every value is a server-set parameter, identifiers are quoted with `sqlIdentifier`, and `ChangeDetector` passes them as `ServerParameters`.
  - **Extraction reads the database, not the cache** (`@memberjunction/core-entities-server`). A query's stored child rows are read from the database on the save's transaction, so a dialect variant saved in the same push no longer overwrites them, and extraction uses the saving provider's platform.
  - **Materialized reads bind typed, named parameters** (`@memberjunction/generic-database-provider`), typed from the snapshot table's columns, so the database can use its indexes. Rows are unchanged.
  - **Paging and materialization edit the SQL as written** (`@memberjunction/generic-database-provider`, `@memberjunction/materialization`, `@memberjunction/codegen-lib`). Row caps, ORDER BY removal and CTE hoisting no longer regenerate the statement, so `CountSQL`, the persisted materialization `BroadSQL` and `StripTopLevelOrderBy` output keep the author's text; a `WITH`-headed source no longer lands inside a derived table, and a dependency's ORDER BY under TOP is kept.
  - **Engines coalesce remote reloads** (`@memberjunction/core`). When a burst of remote cache invalidations arrives without row data, a `BaseEngine` config reloads at most twice (one reload in flight plus one trailing reload) instead of once per event; invalidations that carry row data are still applied in place.
  - **Engines space out repeated reloads** (`@memberjunction/core`). When a stream of remote or peer changes keeps a `BaseEngine` config reloading, the next reload now starts at least `BaseEngine.ExternalChangeFollowUpDelayMs` (default 1 s) after the previous one ended, and every change that arrives meanwhile shares it. A steady stream costs about one reload per second instead of reloads back to back, each reading the whole table; the first reload after a quiet second still starts at once.
  - **The testing CLI starts engines the same way on PostgreSQL and SQL Server** (`@memberjunction/testing-cli`), so engines bind to the direct provider on both platforms.

  ### Bug fixes
  - **Query child rows past 1,000 are reconciled** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Extraction, refresh, the CodeGen re-bind and the query resolvers read a query's stored rows without the entity's default row cap, so a query with more than 1,000 stale fields is cleaned up in one save and `mj query refresh --all` sees every query.
  - **`CreateQueryExtended` with `AutoResolveCollision` gives every concurrent request its own query** (#6007), and its existence checks read the database uncached. `CreateQueryExtended` / `UpdateQueryExtended` return every column of the child rows.
  - **Composed queries render correctly in cases that failed before**: doubled quotes in composed string arguments, `NaN` from untyped arithmetic, a query starting with `;`, and a caller's `null` reaching a composing query's template (`default(…)` now applies).
  - **Extraction fixes**: a refresh reports and writes a field whose nullability changed between unknown and known; an outer parameter read only by an arithmetic composition argument takes the number type of the parameter it feeds; describe renders give untyped and array parameters numeric samples; describing a statement with a leading or trailing `;` works on PostgreSQL; `MJQueryEntityServer` saved through a network provider leaves extraction to the server; doc-comment continuation lines lose their alignment spaces.
  - **Multiple row-level security filters are grouped in parentheses** (#4078) by `EntityInfo.GetUserRowLevelSecurityWhereClause`, so an `OR` between two filters no longer escapes the surrounding condition.
  - **The legacy extractors stop reporting phantom tables**: `ExtractTableRefs` / `Parse().Tables` no longer return CTE names, read nothing from comments or string literals, and no longer invent a `dbo` schema on PostgreSQL; `ExtractSelectColumns` / `ExtractColumnRefs` return results for SQL node-sql-parser rejects; `ExtractCTEs` returns each CTE's exact source text.

  ### Upgrade Notes

  **Run a query refresh after upgrading.** Two migrations apply on `mj migrate` (`Query_Extraction_Metadata` and `Query_Child_Detection_Methods`). After migrating, refresh every saved query so its fields, parameters, entities and extraction columns are established from its SQL and the database server:

  ```bash
  mj query refresh --all --dry-run   # review: writes nothing
  mj query refresh --all             # apply
  ```

  - The dry run lists each query as would-refresh or unchanged, with the field, parameter and entity rows it would add, update or remove, and its diagnostics. `--verbose` also lists unchanged queries; `--format json` gives a machine-readable report.
  - Expect most queries to show corrected field facts: exact types where a placeholder such as `decimal(18,2)` was stored, nullability, a linked source entity field, missing columns added, and columns collected from inside a CTE removed. Field descriptions and other authored values are kept.
  - The real run writes those rows and sets each query's `ExtractionStatus` (`OK`, `Warning`, `Error` or `Skipped`) and `ExtractionMessage`. It never changes a query's SQL. A dry run afterwards should report every query unchanged.
  - `mj query refresh` runs in process as the system user. A refresh started from Explorer or the `Query.RefreshExtraction` remote operation needs Update on `MJ: Queries`, Create/Update/Delete on `MJ: Query Fields`, `MJ: Query Parameters`, `MJ: Query Entities` and `MJ: Query Dependencies`, and read access to the entities the queries read; queries the caller may not refresh are reported as not permitted and left alone. The command exits non-zero when a query fails, or when a query named with `--id` or `--name` cannot be refreshed.
  - Client query caches miss once after the upgrade, because a query's definition signature now includes its field facts.

  **Saved queries with a template tag inside quotes stop running until they are fixed.** A saved query that writes a value tag inside a SQL string literal, such as `WHERE Region = '{{ Region }}'`, or inside a quoted identifier, such as `SELECT [{{ Col }}]` (`"{{ Col }}"` on PostgreSQL, backticks on MySQL and Databricks), is now refused on every run, not only when its SQL is saved: the value is pasted between the quotes without escaping, so a value containing the closing quote can change the statement. The refusal names the query, each tag's parameter, line and column, and the fix; a query with both kinds gets one message covering both. To find them, run `mj query refresh --all --dry-run`: they are listed as `Error` (`MJQ_TAG_IN_STRING_LITERAL` or `MJQ_TAG_IN_QUOTED_IDENTIFIER`). The fix is one line per tag. For a string literal, replace `'{{ Region }}'` with `{{ Region | sqlString }}` and drop the surrounding quotes (`sqlString` adds the quotes and escapes the value); use `sqlLikeContains` for `'%{{ x }}%'`, and `sqlNumber`, `sqlDate` or `sqlBoolean` when the value is not text. For a quoted identifier, replace `[{{ Col }}]` with `{{ Col | sqlIdentifier }}` and drop the brackets or quotes (`sqlIdentifier` quotes the name for the database and accepts only letters, digits and underscores). A caller who may not run the query still gets the not-found message.

  **Saved queries to review after the refresh.** These kinds of existing queries may report `Warning` or `Error`. Unless noted, they keep running as before, but a save that changes their SQL is refused until it is fixed; the message names the rule and the fix (`guides/MJ_QUERY_LANGUAGE.md` lists every rule, and which ones also stop a run).
  - A query that composes another query and relies on a same-named parameter flowing into it without passing it: `Warning` (`MJQ_COMPOSITION_IMPLICIT_ARGUMENT`), **and its results change** (see below).
  - A template tag inside a string literal (`'{{ x }}'`) or a quoted identifier (`[{{ x }}]`): **refused at run time** (see above).
  - A string, array or date value written into the SQL without an MJ SQL filter (`sqlString`, `sqlIn`, `sqlDate`, …), unless the parameter is server-set.
  - A composition reference whose category path is partial or wrong, or a composition outside a FROM / JOIN table position.
  - Two output columns with the same name (compared case-insensitively).
  - Arithmetic inside `{{ }}`, a non-literal `default(…)`, or a filter that does not match the parameter's type.
  - Template syntax outside the language: macros, includes, function calls, an unknown filter or `Context.*` token, member access other than `.length`, or a composition reference that names no existing query: **refused at run time**, because the template is checked before it is rendered. The dry run shows these as `Error`.
  - A query that writes, runs more than one statement, starts with `SET` / `DECLARE`, or calls a function the dialect forbids: **refused at run time** as well as at save.
  - A query whose SQL no longer runs against the current schema (a dropped or renamed column): `Error`, with the database server's message; its stored rows are kept.
  - A query against an external data source: `Skipped` (it is not described).

  **Behaviour changes.**
  - **Composition arguments must be listed explicitly.** A composed query only receives the arguments written in its reference, as in `{{query:"Path/Name(StartDate=StartDate)"}}`. An inner parameter that is not passed is absent (its `{% if %}` blocks are false), even when the outer query has a parameter of the same name. Before, same-named values could flow in by accident. A query that relied on that now returns the inner query's unfiltered rows; add the arguments to its reference. An unpassed _required_ parameter is an error, and a composed query's required parameters are now checked at run time.
  - **Composition lookup needs the category path.** The name-only fallback is gone. A new or edited query must give the full path; at run time an existing query whose partial path matches exactly one query still runs, and a warning is logged.
  - **New save-time refusals.** A new or edited query that breaks a rule of the MJ Query language, writes, or repeats an output column name is not saved: `Save()` fails, and `CreateQueryExtended` / `UpdateQueryExtended` return `Success: false` with each finding (rule code, line, column, fix). Agents and tools that create queries must handle the refusal. Existing queries keep running unless they use syntax outside the language (listed above); the refresh reports them.
  - **`.length` and the inline if are supported.** `{% if Codes and Codes.length > 0 %}` and `{{ X | sqlNumber if X else 12 }}` keep working; no other member access is allowed.
  - **Field-level security applies to queries.** A query is checked against the running user's field permissions on the rendered statement. When the query names a field the user may not read, the run is refused with the same message as a query that does not exist (`Query 'X' does not exist or you do not have permission to run it.`), so code that matched the old "Denied entities" text must change. A restricted field reached only through `SELECT *` or `alias.*` is dropped from that user's results instead of refusing the query, so result columns can differ per user. Queries authorized through Query Permissions (definer's rights) are unchanged. The Explorer grid builds its columns from the result, so a dropped column never appears.
  - **Extraction no longer overwrites what people wrote.** A parameter's authored type, required flag, default, sample and description are kept, and `DetectionMethod` is no longer forced to `AI`. Field facts (name, order, type, nullability, source, computed flag) follow the database server, and `SourceFieldName` is always the real entity field name, never the output alias. The LLM writes descriptions only, after the save commits, so descriptions are not yet present in the `CreateQueryExtended` result.
  - **`UsesTemplate` is a fact about the SQL.** A failed extraction no longer sets it to `false`, and a query with template syntax is rendered whatever the stored flag says.
  - **Rendering uses the request's dialect.** Template filters follow the provider that runs the query, not a process-wide platform, so one process can serve SQL Server and PostgreSQL providers.
  - **Composed SQL text differs.** `RenderedSQL`, `RenderResult.FinalSQL` and the paging `CountSQL` keep the same columns and rows but may differ in CTE names and whitespace, and a branch not taken emits no CTE. In `RenderResult.Trace`, `AfterComposition` and `AfterTemplates` both hold the assembled SQL, because templates are now rendered before composition. CodeGen may rewrite persisted `BroadSQL` text on its next run.
  - **The query form saves child rows with the query.** In Explorer, adding a parameter or field is saved when the query is saved, not immediately.
  - **Legacy extractor results change** as listed under Bug fixes: callers that subtracted CTE names keep working, code that expected them, or compared `SchemaName` with `'dbo'` to mean "unqualified", should be checked. `ExtractTemplateExpressions`, `ExtractCompositionRefs` and `ExtractParameterInfo` no longer report tags written inside SQL comments; `Tokenize` is unchanged.

  **Deprecations.** These keep working, unchanged, through 6.x and are removed no earlier than 7.0. Each JSDoc names its replacement.
  - `SQLParser` (`@memberjunction/sql-parser`), static and instance members: read SQL with `SqlDocument.Parse(sql, dialect)` (`TableReferences()`, `ColumnReferences()`, `OutputItems()`, `CTEs()`, `TopLevelOrderBy()`, `RowCaps()`, `StatementKinds()`, `HasStackedStatements()`), read templates with `QueryTemplate.Parse(sql, dialect)` (`Parameters()`, `CompositionReferences()`, its nodes), and change SQL with `EditSet` and the transforms (`StripOrderBy`, `SetRowCap`, `ReplaceSelectList`, `AppendTail`, `HoistCTEs`, `RenameCTE`, `WrapAsDerivedTable`). `Astify`, `ParseSQL`, `SqlifyAST`, `WalkAST` and the node-sql-parser AST stay for callers that walk that tree.
  - `SQLParser.HasWriteStatement` must not be used to decide whether SQL is safe to run (it returns false when it cannot parse). Use `IsReadOnlyQuery`, `SqlDocument.IsReadOnly()`, or `StrictFragmentValidator.ValidateReadOnlyStatement` for untrusted SQL.
  - `LexSQL`, `SignificantTokens`, `IsKeyword` → `SqlTokens.Lex(sql, dialect)`; `SplitLeadingCTEs` → `SqlDocument.CTEs()` or `HoistCTEs`; `AnalyzePagingShape` → `SqlDocument` analyses and the transforms; `AnalyzeTopLevelOrderBy`, `HasTopLevelOrderBy`, `ExtractOrderBy`, `FindOrderByStatement`, `IsOrderByLegalInCTE` → `SqlDocument.TopLevelOrderBy()` and `StripOrderBy`; `ParseToIR` / `RenderIR` → `QueryTemplate` and `EditSet`; `CheckAggregateExpression` → `StrictFragmentValidator.ValidateAggregateExpression`. `IsReadOnlyQuery` is not deprecated.
  - `SQLParserDialect` (`@memberjunction/sql-dialect`) → `ParserDialect` or a `QueryDialect`.
  - `RunQuerySQLFilterManager.SetPlatform` (`@memberjunction/core`): a render for a known provider passes its dialect instead.
  - `RunExtractionPipeline` (`@memberjunction/core-entities-server`): saves now extract with `ComputeQueryExtraction` and `WriteExtractedChildRows`.
  - `ClientClauseScreen.AstContainsWriteNode` → `StrictFragmentValidator.ValidateReadOnlyStatement`; `QueryPagingEngine.StripTopClause` → `SqlDocument.RowCaps()` and an `EditSet`; the `isPostgres` option of `buildMaterializedReadQuery` → pass the dialect (`@memberjunction/generic-database-provider`).

  **Security.** This release closes several ways a saved query, a query specification or caller-supplied SQL could get past the read-only check, and makes it fail closed: every query path now runs the same lexer-based check on the rendered statement, and writes and forbidden function calls are refused when a query is saved. Template values that were written into shipped queries without escaping are now filtered or server-set. Field-level security is enforced on query results, and the refresh service and the Explorer query views show nothing about fields or entities a user may not read. Deployments should upgrade; no configuration is needed beyond the refresh above.

- 0e5a4cd: Template users: an account set up to be copied, with its pinned apps, views, settings, dashboards and Skip conversations, so a new user starts with all of it.
  - **`User.IsTemplate`** (migration). The User form shows it under Account Settings. A copy is never a template itself.
  - **The `template` preset on `MJ: Users`** copies a template user whole: views, settings, dashboards with their categories and links, conversations with their messages, and the artifacts and versions in them. Dashboard layouts, pinned items and artifact references point at the copies. The planner refuses the preset for any user not flagged `IsTemplate` (`TEMPLATE_SOURCE_REQUIRED`), so one person's private work is never copied to another. Only a template-mode preset may open a Locked edge or copy an entity marked `CloneableFromTemplate` (conversations and their messages); request overrides still cannot.
  - **First sign-in.** `userHandling.newUserTemplate: { email, preset }` in `mj.config.cjs` makes MJAPI create each new user as a copy of that template. Any problem falls back to a plain user, so sign-in never breaks.
  - **`mj user clone`** creates a user as a copy of another: `--from`, `--email`, `--first`, `--last`, `--preset` (default `template`), `--inactive`, `--dry-run`.
  - **Open Apps can ship a template user.** `templateUser: { email, description?, preset?, newUsers?: offer | always | never }` in `mj-app.json`. After install, the installer gets their own copy, from `MJ_INSTALL_USER_EMAIL` / `_FIRST_NAME` / `_LAST_NAME` or prompts. The template can also be set for later sign-ins (`MJ_INSTALL_TEMPLATE_FOR_NEW_USERS`). The step only warns on failure; it never fails the install.
  - **Explorer** shows a red banner while a template user is signed in, because everything changed there reaches every later copy.

  Fixes found on the way:
  - **CurrentUser** now returns `IsTemplate`, `FirstLast` and the `Employee*` fields. It returned null for every `UserInfo` field missing from its hand-written list. The list is now `SessionUserFields`, with a test that it covers every field the client requests.
  - **Artifact version saves inside a transaction.** `MJArtifactVersionEntityServer` read attributes through the global provider. On a server's per-request provider, inside a clone's transaction, each read waited about 30 s on the transaction's own locks. A 23-version copy took 11 minutes instead of seconds. It now reads through the entity's provider.
  - **Copies keep their rows' order.** The dependency walker reads children oldest first (`__mj_CreatedAt`). A row whose remapped column points only at its own ancestors, such as a copied user's messages naming the new user, now saves within the graph save instead of after it. Copied conversations kept their messages, but showed each answer above its question.
  - **User copies keep dashboard and view names.** The entities' `(copy)` rename applies only where a name could collide. A user copy owns its rows, so the rename only mislabelled them.
  - Record cloning: `Child.JoinField` preset keys, case-insensitive key lookup in JSON remap, Golden Layout and top-level-array JSON remap paths, and a descendant's `JsonRemap` merged with the entity's own.
  - A conversation message can be created during a clone save (`CloneContext`) by a user who doesn't own the conversation yet. Updates and deletes are still checked.

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- ca98152: `mj agent init --skip-docker-check` now does what its description says: it skips the Docker availability probe and assumes Docker is running. It previously decided Docker was _unavailable_, so the stack was never started and the user was told to launch Docker Desktop — exactly the users who pass the flag (remote daemon, colima, Podman) got no environment. Pass `--no-start` to scaffold without starting the stack.
- 5b2162c: Use Skyway 0.7.1. Migration errors now keep the real cause: when a failed batch had already aborted its transaction (a timeout or severe error), the follow-up rollback's "Transaction has been aborted" no longer replaces the batch's own error, and driver errors keep their full detail (message number, procedure and line, earlier errors in the batch). Skyway 0.7.0 also lets a migration opt out of its transaction with a Flyway-style `<file>.sql.conf` containing `executeInTransaction=false`; migrations without one behave as before.
- 43c6e4c: `mj agent init` now pins the workspace it creates to the CLI's own release, and the workspace's container no longer reports success when provisioning fails.

  Previously the scaffolded `docker/Dockerfile` installed `@memberjunction/cli` unpinned — npm's `latest`, which can be a different major line — and the entrypoint ran `mj install --yes` with no tag, which takes the newest stable GitHub release. A workspace created by an edge CLI therefore ran a v5 CLI against a v6 install, and the entrypoint's `|| echo "Notice: … completed or skipped."` guards hid any failure that caused.
  - `mj agent init` writes `MJ_VERSION` to `.env`: its own version, read from its package.json (not `this.config.version`, which is the version of whatever package root oclif resolved). `docker-compose.yml` requires it, the Dockerfile installs `@memberjunction/cli@$MJ_VERSION`, and the entrypoint passes `--tag v$MJ_VERSION` to `mj install`.
  - The entrypoint no longer masks failures of `mj install`, `mj app install`, `mj sync push` (now `--ci`, so it cannot hang on an interactive prompt in a headless container) or `mj migrate`. Each provisioning step that must not run twice records its own completion on the workspace volume, so a failed step is retried on the next start without re-running the steps before it — previously a failure after `mj install` left `package.json` behind and every later start skipped the Open App install and metadata push entirely. Workspaces provisioned by the earlier script are treated as provisioned.

- 130a280: `mj agent init` scaffolds a workspace with a `.env` again. The bundled template under
  `src/init-templates/citizen-builder/` creates `.env` from its `.env.example`, but that file was
  caught by the repo's `.env.*` ignore rule (only the root `citizen-builder/.env.example` was
  whitelisted) — so it existed only where it was authored, and every clean checkout, CI included,
  scaffolded a workspace with no `.env`. The file is now tracked and whitelisted; the two
  `agent-init` tests that pinned this pass on a clean checkout.
- 1eac509: Raise the timeout on the `mj queue` AWS-registration unit test to 120 seconds; its cold import exceeded 30 seconds on the release gate runner.
- 766eabc: DBAutoDoc for large databases:
  - `export --erd-mode clusters` draws the schema as hub-centred subject areas, one Mermaid diagram per area, for databases too large for a single ERD (Mermaid refuses sources above ~50,000 characters). Reference tables are listed beside each diagram instead of drawn, large areas are paginated, and `documentation.html` gains a Subject Areas section linking to them. Thresholds and manual overrides (`hubs`, `lookupTables`, `excludeTables`) live in `config.json` under `output.erd` and can be overridden per run by the new `--erd-*` flags, which `mj dbdoc export` passes through. The Mermaid generator also gains a `columns` option (`all`, `keys`, `none`).
  - `analyze --skip-sampling` (and `analysis.skipSampling`) skips the table data sampling pass. Sampling reports per-table progress, saves state every 25 tables, and a `--resume` samples only the tables that have no statistics yet, so an interrupted pass on a large database continues where it stopped. Organic-key detection is skipped with a warning when no table carries column statistics, since its cardinality gate needs them; a resume of a previously sampled run keeps its statistics and still runs it. A sampling pass with failed tables records `partial` rather than `completed` in `state.json`, and the subject-area planner warns about any area left below `minClusterSize`.
  - `seedContext.file` / `seedContext.files` read one or more context documents into `customInstructions`; a file that cannot be read is reported by setting name. `ai.model` is trimmed.

- b42ee0e: `mj dev workspace`: the parent package.json gets a `build` script (`pnpm -r --workspace-concurrency=1 run build`) and no member's turbo.json is copied to the parent any more; a turbo.json an earlier version wrote is moved to `.bak` on regenerate and removed by `clean` (#4913). Lockfile pins count votes only from importers the workspace includes, so an excluded app shell no longer decides them (#4129).
- 2f7c891: `mj dev workspace doctor` now checks member packages' build output (#5494). Linking a package links its source folder, so a package that was never built, or was edited after its last build, used to pass doctor and fail only when Explorer loaded it (a missing export, or "No form is registered for …").
  - **Which packages.** Every package in a workspace member that has a `build` script and a `src/` folder. A package whose entry point is inside `src/` or at its root ships source and is not checked.
  - **Where the output is.** The folder holding the entry file the package declares (`main`, else `module`, else the `exports` root). With none declared, `dist/`.
  - **Missing output fails** (doctor exits 1) when that entry file, or `dist/`, does not exist.
  - **Stale output warns** when a `src/` file is newer than every file in the output folder. Test files (`*.spec.*`, `*.test.*`, `__tests__/`) do not count. It is a warning because a branch switch can update file times without changing code.
  - The fix names the package: `pnpm --filter <package> run build` at the parent. The check skips until `pnpm install` has run at the parent.

- 8f23b23: Fix `mj app install` rejecting every first-party BizApp schema (#3302). The installer blocked any schema name starting with `__`, but MJ's own app convention is `__mj_<AppName>` — so installing `bizapps-common`, `-forms`, `-tasks`, `-caliber` or `-ats` required the hidden `--dangerously-ignore-dbl-underscore-schema-rule` flag. `__mj_<AppName>` is now the documented app namespace and installs with no flag; `__mj_UDT` joins the reserved set (MJ core owns it as the user-defined-table sandbox); reserved-name matching is now case-insensitive; and the schema name is validated before an app can adopt an already-existing schema, which previously bypassed the guard entirely.

  Opening `__mj_` made every first-party schema name reachable on the default install path, which put weight on the reserved set that it could not previously carry. The set now covers every schema the **database platform** owns, on both dialects: PostgreSQL's `public` and the whole `pg_` prefix (which also covers the per-session `pg_temp_N` / `pg_toast_temp_N` schemas an enumerated list cannot), and SQL Server's nine fixed database-role schemas (`db_owner`, `db_accessadmin`, `db_securityadmin`, `db_ddladmin`, `db_backupoperator`, `db_datareader`, `db_datawriter`, `db_denydatareader`, `db_denydatawriter`). Each of these exists in a stock database, which is exactly what made them dangerous: an app declaring one was never _creating_ a schema, it was **adopting** one on the default path with no flag — and `mj app remove` would then drop it. Verified against SQL Server 2022: all nine accept tables and all nine `DROP SCHEMA` cleanly. The reserved-name error now names the real owner ("reserved by the database platform" vs "by MemberJunction") rather than claiming MJ owns `dbo`.

  `mj app upgrade` now validates the schema name too. Validation previously lived only on the install path, so a v2 manifest could rename its schema to `public` or `db_owner` and the upgrade would run that version's migrations straight into it.

  Installing an app that adopts a schema another installed app already owns now emits a warning. Sharing remains supported and the install still succeeds, but the operator is told that `mj app remove` will from then on skip the schema and metadata cleanup for **both** apps, to avoid destroying the co-tenant's data.

  **Behaviour change for existing installs.** An app installed under a name that is reserved only as of this release — `public` on PostgreSQL, or a casing like `PUBLIC` / `Dbo` / `__mj_udt` that case-insensitive matching now catches — can no longer have its schema dropped, with or without any flag. `mj app remove` refuses, and the app lands in status `Error` while staying installed; reinstalling fails on the same name. This is deliberate (these are schemas MJ must never drop), and `mj app remove <app> --keep-data` is the way out: it unregisters the app and leaves the schema in place. An app installed under a different `__`-prefixed name outside the `__mj_<AppName>` namespace is not stuck the same way: re-running `mj app remove <app> --dangerously-ignore-dbl-underscore-schema-rule` — the same override its install needed — drops the schema.

  Deferred, tracked separately: an optional `coreSchemaName` on `ValidateSchemaNameOptions` so a non-default `MJCoreSchema` is reserved too (#4559), factoring the duplicated rollback drop-result block into a shared helper so the install-rollback path gains the same classified remedy text as remove (#4560), and a shared mock for the three orchestrator suites' identical `vi.mock` spread (#4561).

- 9241c65: Tell a missing GitHub credential apart from a missing tag when installing an Open App from a private repository (#4505). GitHub returns 404 rather than 403 for a repo it will not show you, so `mj app install` reported `Tag 'vX.Y.Z' not found` — and pointed at the repo's `/tags` page, where a signed-in maintainer sees the tag and concludes the CLI is right. The engine now probes repository visibility on the 404 path and names all three ways to supply a credential — `GITHUB_TOKEN`, `openApps.github.token`, and the per-repo `openApps.github.tokens` map — when none was supplied, and `mj app install --help` documents them.

  Behavioral note for consumers of `@memberjunction/open-app-engine` directly: `ValidateGitHubTag` and `FetchManifestFromGitHub` now issue one extra `GET /repos/{owner}/{repo}` request on every 404, so a caller validating many tags against an unauthenticated rate-limit budget spends two calls per miss instead of one.

  Two related fixes on the same path. An `openApps.github.tokens` entry keyed by the repository URL now also applies when a multi-app Open App is installed by its subpath URL (`https://github.com/<owner>/<repo>/<subpath>`); before, the token was not sent. An entry keyed by the exact subpath URL still wins. The "Available versions" link for such an app now points at the repository's tags page; before, it kept the subpath and led to a 404 page. And `mj app install` / `mj app upgrade` now exit 1 after one failure line when the install or upgrade fails; before, they printed a second failure line and `Error: EEXIT: 1`, and exited 2.

  `mj app upgrade <app>` with no `--version` now says why it could not resolve a version: for a repository the credential cannot see, it names the missing or insufficient credential instead of `Could not determine target version`. `@memberjunction/open-app-engine` exports one new function for this, `DescribeUnresolvedVersion(repoUrl, options, subpath?)`; nothing existing changed signature.

- ed668f0: `mj install` now sets up the database itself instead of leaving `mj-db-setup.sql` for the user to run by hand. The database phase signs in as the CodeGen and API logins; when they can't sign in yet, it runs the setup script with an administrator login (asked for interactively, or `MJ_INSTALL_DB_ADMIN_USER` / `MJ_INSTALL_DB_ADMIN_PASSWORD` / `DatabaseAdminUser` / `DatabaseAdminPassword`), then signs in as both logins again to confirm. The administrator login is never saved. Interactive installs can still choose to run the script themselves. `--yes` installs with no administrator login and no database now stop with instructions instead of continuing to a failing migrate. Names and passwords in the generated scripts are now properly quoted. Long database commands (`install`, `app install`, `app upgrade`, `migrate`) also start with a warning not to let the machine sleep until they finish.
- 63e6af4: Installer and CLI fixes. `mj install` without `--tag` now pins the CLI, migrate and codegen to the release the scaffold resolved (persisted for resume) instead of npm's `latest` dist-tag, and warns when it has to fall back to `latest`. `--dir` is resolved to an absolute path, the resume guidance names that directory, and Windows gets a 30-minute dependency-install timeout. Monorepo installs clone the release tag with `git clone --depth 1` instead of extracting the zipball, and force pnpm. `mj migrate` defaults its request timeout to 30 minutes and names `MJ_MIGRATION_REQUEST_TIMEOUT` when a request times out. pdf-parse is raised to `^1.1.4`.
- f2b54d8: `mj migrate` no longer skips migrations when upgrading a database from a release line. The remote fetch (`--tag` or the install-pinned version) now selects every versioned migration the database has not applied and that lies above its highest baseline row, instead of only files newer than the highest applied version. When core migrations are pending that are older than the database's newest applied migration, and `mj.config.cjs` does not set `outOfOrder`, `mj migrate` enables `outOfOrder` for that run and logs each such file. An explicit `outOfOrder` setting is honoured as written.
- 7d5097d: `mj app install` is more robust for clean installs: package installs run asynchronously with a 30-minute default ceiling (override with `MJ_APP_PACKAGE_INSTALL_TIMEOUT_MS`) instead of a blocking 5-minute `execFileSync`; transient GitHub failures (connection resets, timeouts, 502/503/504) are retried with backoff instead of failing the whole dependency chain; and an app left Disabled because its packages did not install is reported as such — with the real remedy — instead of "Successfully installed" and an "npm auth" guess.

  `mj install --yes` no longer warns that config files were "created with default/empty values" when every value was supplied; it now names only the required connection values that are actually unset.

  On macOS, `mj install`, `mj app install`, `mj app upgrade` and `mj migrate` keep the machine awake while they run (a `caffeinate` assertion tied to the CLI process; `MJ_ALLOW_SLEEP=1` opts out). Sleeping mid-install paused the local database and every connection, and on wake in-flight migration batches reported spurious 300-second timeouts and downloads reported `ECONNRESET` — the cause of every intermittent chained-install failure seen in clean-install testing.

- 10ba687: Open App manifests can declare where a package runs: `platform: "node" | "browser" | "both"` on any `packages` entry. `mj app install` no longer writes Node-only `shared` packages into `dynamicPackages.client`, so an app that ships an actions package under `shared` can no longer break the host Explorer's build with unresolvable `fs` / `child_process` imports from `@google-cloud/storage` (#4428).

  `platform` defaults to `node` for role `actions` and `both` for every other role, so a manifest with no `role: "actions"` entry routes exactly as before. A `role: "actions"` entry with no `platform` does change: under `shared` it no longer reaches `dynamicPackages.client`, and under `client` it is now rejected at validation. An app that declares a Node-only package under `shared` with role `library` (bizapps-ats and bizapps-caliber do, as of this release) should add `"platform": "node"` to that entry, or move it to `server`. Once an app's manifest does that, hosts already carrying the bad entry drop it on their next `mj app upgrade`, which prunes against the corrected rule — the self-heal only takes effect after the publisher ships that manifest change; it does not happen on its own against an unchanged manifest.

  A manifest that puts `platform: "node"` in `client[]` (or `"browser"` in `server[]`) is now rejected at validation with a message naming the package. A `platform` value other than `node`, `browser` or `both` is rejected everywhere a manifest is read: `mj app install`, `mj dev workspace`, and the dynamic-package loader in a process running inside an Open App repository, which now warns with the file, package and value and loads none of that manifest's packages — the same handling as an unparseable `mj-app.json` — instead of silently skipping only the mistyped package.

- 365e3a1: Add `--transport=server|client|all` and `--shard=<index>/<total>` options to `mj test suite` and `TestEngine.RunSuite`, enabling deterministic Longest Processing Time (LPT) sharding and parallel multi-DB execution in the SQL Server deterministic integration CI workflow.
- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- b8a9e5e: Remove nested `UUIDsEqual` scans where both lists grow with the data or the code runs on every render. Fix one cross-database lookup bug.
  - **Rubric publish validation could miss advisory parents.** `ValidateRubricTree` looked a raw `parentId` up in a map with normalized keys. On SQL Server (upper-case IDs) the advisory-ancestor walk silently stopped, so a non-advisory criterion under an advisory group was not reported. The map is now a `UUIDMap`.
  - **Per-render getters no longer rescan the entity list.** The Entity form's `FormChromeCandidates`, the Data Explorer's `RecentEntities` / `FavoriteEntities` and the storage admin's `FilteredAccountRows` now read cached or once-built indexes.
  - **Entity lookups by ID** in the ERD, the get-entity-details and list-entities actions, recent-access and the form builder now use the provider's indexed `EntityByID`. The application dialog uses a once-built index.
  - **Other once-built indexes:** tag lookups, permission grantee names, orphaned-conversation owners and flow-editor node moves.
  - `createFakeProvider` (`ng-test-utils`) now implements `EntityByID`, like a real provider.
  - **New helper:** `GroupByUUID(items, getId?)` in `@memberjunction/global` groups items by a UUID in one pass, each group in input order.
  - **Server sites that matched two growing lists:** the user cache (users × user roles), resource-permission deduplication, user/role sync, default-app user applications, scheduled-job statistics, MCP action discovery, REST connector schema introspection and rubric calibration.
  - **Offline tools:** CodeGen relationship sync and CHECK-constraint value lists, CodeGen's related-entity form lookups, and `mj artifacts reclassify`.
  - **Angular screens that scale with the data:** the AI Agent form's linked prompts and actions, the prompt priority matrix, the Testing explorer, the conversations message cache, the Query Browser tree, the Actions overview and categories, the dashboard browser, list-form bulk remove and credentials bulk actions.

  Behaviour is unchanged otherwise, and each site has a test that also passes against the old code.

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [ddcd666]
- Updated dependencies [1419ba7]
- Updated dependencies [305c429]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [8670958]
- Updated dependencies [8f7214a]
- Updated dependencies [4fedaba]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [d2db108]
- Updated dependencies [48f77ea]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [5b2162c]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [e8b240f]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [971e7de]
- Updated dependencies [91cba84]
- Updated dependencies [8e10354]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [73fa918]
- Updated dependencies [281724a]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [3db39aa]
- Updated dependencies [1a091ac]
- Updated dependencies [f938b65]
- Updated dependencies [ee5c033]
- Updated dependencies [6770aad]
- Updated dependencies [8443fd2]
- Updated dependencies
- Updated dependencies [c0ebd70]
- Updated dependencies [ea1a2fb]
- Updated dependencies [ce55864]
- Updated dependencies [49e0bd8]
- Updated dependencies [8fd1c46]
- Updated dependencies [2ed72d8]
- Updated dependencies [9ec7306]
- Updated dependencies [662d47e]
- Updated dependencies [832c63c]
- Updated dependencies [1580f34]
- Updated dependencies [d26183d]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [953086f]
- Updated dependencies [a9344ad]
- Updated dependencies [142d524]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [3062639]
- Updated dependencies [d1a5833]
- Updated dependencies [6e93bd9]
- Updated dependencies [10a460b]
- Updated dependencies [766eabc]
- Updated dependencies [1cbd9d0]
- Updated dependencies [e859749]
- Updated dependencies [29013dc]
- Updated dependencies [426af00]
- Updated dependencies [45136f6]
- Updated dependencies [7cb8e8f]
- Updated dependencies [df30e5c]
- Updated dependencies [1b21a0e]
- Updated dependencies [217bba3]
- Updated dependencies [45136f6]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [01fafc6]
- Updated dependencies [9b8a84e]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [5ba2565]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [32fedd8]
- Updated dependencies [f7d5ab5]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [79b3816]
- Updated dependencies [e9bdb16]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [8f23b23]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [9241c65]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [ce55864]
- Updated dependencies [ed668f0]
- Updated dependencies [63e6af4]
- Updated dependencies [fec0c86]
- Updated dependencies [662d68f]
- Updated dependencies [d07faca]
- Updated dependencies [b054fe5]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [0c68021]
- Updated dependencies [5fed75a]
- Updated dependencies [f53d786]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [fe39606]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [a0db1fb]
- Updated dependencies [843193f]
- Updated dependencies [75814f5]
- Updated dependencies [3f41313]
- Updated dependencies [2771f01]
- Updated dependencies [96c44bf]
- Updated dependencies [630bb88]
- Updated dependencies [2517b11]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [35c7289]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [0080f80]
- Updated dependencies [6d5c6ad]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [58faa68]
- Updated dependencies [230cdad]
- Updated dependencies [8992d9d]
- Updated dependencies [0c8adca]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [7d5097d]
- Updated dependencies [10ba687]
- Updated dependencies [125f40a]
- Updated dependencies [edb0eaf]
- Updated dependencies [e6c8f53]
- Updated dependencies [365e3a1]
- Updated dependencies [80905a1]
- Updated dependencies [c0ebd97]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [33bd959]
- Updated dependencies [40308bf]
- Updated dependencies [d4e30c3]
- Updated dependencies [a8bda68]
- Updated dependencies [74a3420]
- Updated dependencies [c329c0d]
- Updated dependencies [cf6aee6]
- Updated dependencies [7e72c86]
- Updated dependencies [b545842]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [db1528d]
- Updated dependencies [a9614be]
- Updated dependencies [89a5b59]
- Updated dependencies [2cd8411]
- Updated dependencies [8ec184d]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [8420f36]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [2ceedb4]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [6ec7778]
- Updated dependencies [196160a]
- Updated dependencies [e38710c]
- Updated dependencies [663ff80]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [5986939]
- Updated dependencies [801036d]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [351ba9f]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [17a4137]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [7e57b48]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [e9dbf77]
- Updated dependencies [81458c0]
- Updated dependencies [5b41d48]
- Updated dependencies [bdea87a]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [e4654c8]
- Updated dependencies [63479a1]
- Updated dependencies [e4654c8]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [3204a32]
- Updated dependencies [ec97ad4]
- Updated dependencies [3cb20c0]
- Updated dependencies [0e5a4cd]
- Updated dependencies [d325691]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [b653746]
- Updated dependencies [7b543fb]
- Updated dependencies [506f170]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [ced8414]
- Updated dependencies [8389c99]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/generic-database-provider@6.2.0
  - @memberjunction/sqlserver-dataprovider@6.2.0
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/aiengine@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core-entities-server@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/codegen-lib@6.2.0
  - @memberjunction/query-gen@6.2.0
  - @memberjunction/server-bootstrap-lite@6.2.0
  - @memberjunction/open-app-engine@6.2.0
  - @memberjunction/installer@6.2.0
  - @memberjunction/ai-cli@6.2.0
  - @memberjunction/db-auto-doc@6.2.0
  - @memberjunction/redis-provider@6.2.0
  - @memberjunction/diagnostics@6.2.0
  - @memberjunction/testing-cli@6.2.0
  - @memberjunction/metadata-sync@6.2.0
  - @memberjunction/dynamic-packages@6.2.0
  - @memberjunction/sql-converter@6.2.0
  - @memberjunction/work-queue-core@6.2.0
  - @memberjunction/work-queue-engine@6.2.0
  - @memberjunction/record-cloning@6.2.0
  - @memberjunction/standards@6.2.0
  - @memberjunction/config@6.2.0
  - @memberjunction/sqlglot-ts@6.2.0
  - @memberjunction/cli-core@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.

### Patch Changes

- 63e6af4: Installer and CLI fixes. `mj install` without `--tag` now pins the CLI, migrate and codegen to the release the scaffold resolved (persisted for resume) instead of npm's `latest` dist-tag, and warns when it has to fall back to `latest`. `--dir` is resolved to an absolute path, the resume guidance names that directory, and Windows gets a 30-minute dependency-install timeout. Monorepo installs clone the release tag with `git clone --depth 1` instead of extracting the zipball, and force pnpm. `mj migrate` defaults its request timeout to 30 minutes and names `MJ_MIGRATION_REQUEST_TIMEOUT` when a request times out. pdf-parse is raised to `^1.1.4`.
- f2b54d8: `mj migrate` no longer skips migrations when upgrading a database from a release line. The remote fetch (`--tag` or the install-pinned version) now selects every versioned migration the database has not applied and that lies above its highest baseline row, instead of only files newer than the highest applied version. When core migrations are pending that are older than the database's newest applied migration, and `mj.config.cjs` does not set `outOfOrder`, `mj migrate` enables `outOfOrder` for that run and logs each such file. An explicit `outOfOrder` setting is honoured as written.
- 365e3a1: Add `--transport=server|client|all` and `--shard=<index>/<total>` options to `mj test suite` and `TestEngine.RunSuite`, enabling deterministic Longest Processing Time (LPT) sharding and parallel multi-DB execution in the SQL Server deterministic integration CI workflow.
- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [8f7214a]
- Updated dependencies [4fedaba]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5ba2565]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [63e6af4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [365e3a1]
- Updated dependencies [db1528d]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/core-entities-server@6.2.0-edge.8
  - @memberjunction/open-app-engine@6.2.0-edge.8
  - @memberjunction/aiengine@6.2.0-edge.8
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.8
  - @memberjunction/diagnostics@6.2.0-edge.8
  - @memberjunction/generic-database-provider@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.8
  - @memberjunction/installer@6.2.0-edge.8
  - @memberjunction/testing-cli@6.2.0-edge.8
  - @memberjunction/metadata-sync@6.2.0-edge.8
  - @memberjunction/codegen-lib@6.2.0-edge.8
  - @memberjunction/ai-cli@6.2.0-edge.8
  - @memberjunction/db-auto-doc@6.2.0-edge.8
  - @memberjunction/query-gen@6.2.0-edge.8
  - @memberjunction/record-cloning@6.2.0-edge.8
  - @memberjunction/redis-provider@6.2.0-edge.8
  - @memberjunction/work-queue-engine@6.2.0-edge.8
  - @memberjunction/cli-core@6.2.0-edge.8
  - @memberjunction/sql-converter@6.2.0-edge.8
  - @memberjunction/config@6.2.0-edge.8
  - @memberjunction/dynamic-packages@6.2.0-edge.8
  - @memberjunction/sqlglot-ts@6.2.0-edge.8
  - @memberjunction/standards@6.2.0-edge.8
  - @memberjunction/work-queue-core@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- 4b9542c: SQL pipeline redesign. Stored queries are now written in a specified language, the MJ Query language (`guides/MJ_QUERY_LANGUAGE.md`), which is checked when a query is saved and before every render. Queries are rendered, then composed, behind a lexer-based safety gate, with per-request dialects, paging, materialized reads and field-level security applied to the rendered statement. A query's fields, parameters and entities now come from the database server's description of the query and from MJ's template parser, and any saved query can be refreshed on demand with `mj query refresh`, the `Query.RefreshExtraction` remote operation, or "Refresh metadata" in Explorer.

  ### New features

  **SQL parsing and dialects** (`@memberjunction/sql-parser`, `@memberjunction/sql-dialect`). SQL dialects are split into facets, and query-only dialects cover external data sources. `@memberjunction/sql-parser` gains a dialect-aware lexer (`SqlTokens`), `QueryTemplate` (the MJ Query language parser and save-time checks), the tolerant structural parser `SqlDocument` with its analyses, `EditSet` transforms that edit the SQL as written instead of regenerating it, and `StrictFragmentValidator`, the fail-closed screen for caller-supplied SQL fragments. The language includes `<name>.length` (`{% if Codes and Codes.length > 0 %}`) and the inline if (`{{ MaxRows | sqlNumber if MaxRows else 12 }}`), which many stored queries use; any other attribute access is refused.

  **Query metadata in the schema** (`@memberjunction/core-entities`). The schema records what the database server reports about a query's output: `QueryField` gains `SourceEntityFieldID` (linked to the entity field, cleared when that field is deleted), `IsNullable` and `SourceObjectName`, and `DetectionMethod` allows `Database` and `Parser`; `Query` gains `ExtractedSQLHash`, `ExtractionStatus` (`OK`, `Warning`, `Error`, `Skipped`) and `ExtractionMessage`. `MJ: Queries` declares `Parameters`, `Fields` and `Entities` collections, so a query and the child rows it declares save as one graph, and declared rows win over extraction for the same name. Query field nullability and source entity field are part of a query's definition signature.

  **Metadata sync** (`@memberjunction/metadata-sync`). `mj sync push` saves `relatedEntities` groups through a parent's declared collection, in the parent's graph save, and `mj sync pull` writes new records in the `collections` format. The `relatedEntities` file format keeps working.

  **Extraction on save** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Saving a new or edited query extracts its metadata from the database server's description of the query (the base render and one render per `{% if %}` branch) and from MJ's template parser: output fields with exact types, nullability and their source entity field, parameters with composition pass-throughs, the entities it reads (`DetectionMethod` `Parser` on parameters and entity links), and its dependencies. Facts are corrected on every row; authored annotations (descriptions, a `Manual` parameter's type, default, sample and filters) are kept. Doc comments (`{# @param / @field #}`, trailing `--:`) count as authored, and an authored parameter the SQL no longer uses is kept and flagged. `UsesTemplate` comes from the lexer, and `ExtractedSQLHash`, `ExtractionStatus` and `ExtractionMessage` record each run: external-data-source queries are `Skipped`, and a describe failure is an `Error` that keeps the stored rows. The derived rows are written as the system user, and the LLM only fills empty descriptions after the save commits (skipped with `SkipEntityAIActions`). `MJQueryEntityServer.ExtractionOverride` (`Auto` / `Skip` / `Force`) controls extraction per save, and `SkipEmbeddings` is honoured. A query that reads a table named by a template parameter (the External Change Detection queries) keeps its declared fields instead of describing a sample table.

  **Refresh without changing SQL** (`@memberjunction/core-entities-server`, `@memberjunction/cli`, `@memberjunction/codegen-lib`). `QueryExtractionService` (`RefreshQuery`, `RefreshQueries` by ID, name or full path, category path, entity read, or all) runs the same extraction a save runs: one transaction per query, the queries a composition depends on first, a dry run that reports the changes without writing, and an optional LLM description pass. Each query gets a report: its outcome, the child rows added, updated and removed, flagged parameters and the run's diagnostics. The entry points are the `Query.RefreshExtraction` remote operation (long-running with progress; API keys need the new `query:refresh` scope), `mj query refresh [--id|--name|--category|--entity|--all] [--dry-run] [--with-ai] [--format text|json]`, and a CodeGen pass that re-binds the queries reading an entity whose fields were added, dropped or changed type. That pass records a query the change broke as an `Error` with the server's message, and warns when a query authorized by its role list gains a field-restricted column.

  **Explorer** (`@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-query-viewer`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-code-editor`). The query form saves the query with its parameters, fields and entity links as one graph save; a refused save lists each finding with its rule code, line, column and fix, and marks it in the SQL editor (`<mj-code-editor>` gains `SetDiagnosticMarkers` and `RevealPosition`). The form shows the extraction status and message, and its field and parameter grids show how each row was detected, nullability and the source entity field (as a link) or server-reported object; facts are read-only and annotations editable. "Refresh metadata" in the form and in the Query Browser (the selected query, a category, or all) always runs a dry run first, shows live progress and a per-query report with change counts and a drill-in, then applies on request; a user setting skips the dry run for single-query refreshes. The save-query dialog, the data artifact's "update query" and the Query Browser editor show the server's findings instead of a generic failure; findings travel as text lines read with `ParseQuerySaveMessage` / `ParseQueryDiagnostics`.

  ### Improvements
  - **Shipped queries declare their metadata** (`metadata/queries`). Every shipped query declares its parameters and output fields, with field facts taken from the database server's description; primary keys reuse the IDs earlier releases gave the rows. `GetAgentRunTree` filters its parameters, the composition demo names its targets by full path, and 17 shipped queries gain PostgreSQL variants.
  - **External Change Detection queries take server-set values** (`@memberjunction/external-change-detection`). Every value is a server-set parameter, identifiers are quoted with `sqlIdentifier`, and `ChangeDetector` passes them as `ServerParameters`.
  - **Extraction reads the database, not the cache** (`@memberjunction/core-entities-server`). A query's stored child rows are read from the database on the save's transaction, so a dialect variant saved in the same push no longer overwrites them, and extraction uses the saving provider's platform.
  - **Materialized reads bind typed, named parameters** (`@memberjunction/generic-database-provider`), typed from the snapshot table's columns, so the database can use its indexes. Rows are unchanged.
  - **Paging and materialization edit the SQL as written** (`@memberjunction/generic-database-provider`, `@memberjunction/materialization`, `@memberjunction/codegen-lib`). Row caps, ORDER BY removal and CTE hoisting no longer regenerate the statement, so `CountSQL`, the persisted materialization `BroadSQL` and `StripTopLevelOrderBy` output keep the author's text; a `WITH`-headed source no longer lands inside a derived table, and a dependency's ORDER BY under TOP is kept.
  - **Engines coalesce remote reloads** (`@memberjunction/core`). When a burst of remote cache invalidations arrives without row data, a `BaseEngine` config reloads at most twice (one reload in flight plus one trailing reload) instead of once per event; invalidations that carry row data are still applied in place.
  - **Engines space out repeated reloads** (`@memberjunction/core`). When a stream of remote or peer changes keeps a `BaseEngine` config reloading, the next reload now starts at least `BaseEngine.ExternalChangeFollowUpDelayMs` (default 1 s) after the previous one ended, and every change that arrives meanwhile shares it. A steady stream costs about one reload per second instead of reloads back to back, each reading the whole table; the first reload after a quiet second still starts at once.
  - **The testing CLI starts engines the same way on PostgreSQL and SQL Server** (`@memberjunction/testing-cli`), so engines bind to the direct provider on both platforms.

  ### Bug fixes
  - **Query child rows past 1,000 are reconciled** (`@memberjunction/core-entities-server`, `@memberjunction/server`). Extraction, refresh, the CodeGen re-bind and the query resolvers read a query's stored rows without the entity's default row cap, so a query with more than 1,000 stale fields is cleaned up in one save and `mj query refresh --all` sees every query.
  - **`CreateQueryExtended` with `AutoResolveCollision` gives every concurrent request its own query** (#6007), and its existence checks read the database uncached. `CreateQueryExtended` / `UpdateQueryExtended` return every column of the child rows.
  - **Composed queries render correctly in cases that failed before**: doubled quotes in composed string arguments, `NaN` from untyped arithmetic, a query starting with `;`, and a caller's `null` reaching a composing query's template (`default(…)` now applies).
  - **Extraction fixes**: a refresh reports and writes a field whose nullability changed between unknown and known; an outer parameter read only by an arithmetic composition argument takes the number type of the parameter it feeds; describe renders give untyped and array parameters numeric samples; describing a statement with a leading or trailing `;` works on PostgreSQL; `MJQueryEntityServer` saved through a network provider leaves extraction to the server; doc-comment continuation lines lose their alignment spaces.
  - **Multiple row-level security filters are grouped in parentheses** (#4078) by `EntityInfo.GetUserRowLevelSecurityWhereClause`, so an `OR` between two filters no longer escapes the surrounding condition.
  - **The legacy extractors stop reporting phantom tables**: `ExtractTableRefs` / `Parse().Tables` no longer return CTE names, read nothing from comments or string literals, and no longer invent a `dbo` schema on PostgreSQL; `ExtractSelectColumns` / `ExtractColumnRefs` return results for SQL node-sql-parser rejects; `ExtractCTEs` returns each CTE's exact source text.

  ### Upgrade Notes

  **Run a query refresh after upgrading.** Two migrations apply on `mj migrate` (`Query_Extraction_Metadata` and `Query_Child_Detection_Methods`). After migrating, refresh every saved query so its fields, parameters, entities and extraction columns are established from its SQL and the database server:

  ```bash
  mj query refresh --all --dry-run   # review: writes nothing
  mj query refresh --all             # apply
  ```

  - The dry run lists each query as would-refresh or unchanged, with the field, parameter and entity rows it would add, update or remove, and its diagnostics. `--verbose` also lists unchanged queries; `--format json` gives a machine-readable report.
  - Expect most queries to show corrected field facts: exact types where a placeholder such as `decimal(18,2)` was stored, nullability, a linked source entity field, missing columns added, and columns collected from inside a CTE removed. Field descriptions and other authored values are kept.
  - The real run writes those rows and sets each query's `ExtractionStatus` (`OK`, `Warning`, `Error` or `Skipped`) and `ExtractionMessage`. It never changes a query's SQL. A dry run afterwards should report every query unchanged.
  - `mj query refresh` runs in process as the system user. A refresh started from Explorer or the `Query.RefreshExtraction` remote operation needs Update on `MJ: Queries`, Create/Update/Delete on `MJ: Query Fields`, `MJ: Query Parameters`, `MJ: Query Entities` and `MJ: Query Dependencies`, and read access to the entities the queries read; queries the caller may not refresh are reported as not permitted and left alone. The command exits non-zero when a query fails, or when a query named with `--id` or `--name` cannot be refreshed.
  - Client query caches miss once after the upgrade, because a query's definition signature now includes its field facts.

  **Saved queries with a template tag inside quotes stop running until they are fixed.** A saved query that writes a value tag inside a SQL string literal, such as `WHERE Region = '{{ Region }}'`, or inside a quoted identifier, such as `SELECT [{{ Col }}]` (`"{{ Col }}"` on PostgreSQL, backticks on MySQL and Databricks), is now refused on every run, not only when its SQL is saved: the value is pasted between the quotes without escaping, so a value containing the closing quote can change the statement. The refusal names the query, each tag's parameter, line and column, and the fix; a query with both kinds gets one message covering both. To find them, run `mj query refresh --all --dry-run`: they are listed as `Error` (`MJQ_TAG_IN_STRING_LITERAL` or `MJQ_TAG_IN_QUOTED_IDENTIFIER`). The fix is one line per tag. For a string literal, replace `'{{ Region }}'` with `{{ Region | sqlString }}` and drop the surrounding quotes (`sqlString` adds the quotes and escapes the value); use `sqlLikeContains` for `'%{{ x }}%'`, and `sqlNumber`, `sqlDate` or `sqlBoolean` when the value is not text. For a quoted identifier, replace `[{{ Col }}]` with `{{ Col | sqlIdentifier }}` and drop the brackets or quotes (`sqlIdentifier` quotes the name for the database and accepts only letters, digits and underscores). A caller who may not run the query still gets the not-found message.

  **Saved queries to review after the refresh.** These kinds of existing queries may report `Warning` or `Error`. Unless noted, they keep running as before, but a save that changes their SQL is refused until it is fixed; the message names the rule and the fix (`guides/MJ_QUERY_LANGUAGE.md` lists every rule, and which ones also stop a run).
  - A query that composes another query and relies on a same-named parameter flowing into it without passing it: `Warning` (`MJQ_COMPOSITION_IMPLICIT_ARGUMENT`), **and its results change** (see below).
  - A template tag inside a string literal (`'{{ x }}'`) or a quoted identifier (`[{{ x }}]`): **refused at run time** (see above).
  - A string, array or date value written into the SQL without an MJ SQL filter (`sqlString`, `sqlIn`, `sqlDate`, …), unless the parameter is server-set.
  - A composition reference whose category path is partial or wrong, or a composition outside a FROM / JOIN table position.
  - Two output columns with the same name (compared case-insensitively).
  - Arithmetic inside `{{ }}`, a non-literal `default(…)`, or a filter that does not match the parameter's type.
  - Template syntax outside the language: macros, includes, function calls, an unknown filter or `Context.*` token, member access other than `.length`, or a composition reference that names no existing query: **refused at run time**, because the template is checked before it is rendered. The dry run shows these as `Error`.
  - A query that writes, runs more than one statement, starts with `SET` / `DECLARE`, or calls a function the dialect forbids: **refused at run time** as well as at save.
  - A query whose SQL no longer runs against the current schema (a dropped or renamed column): `Error`, with the database server's message; its stored rows are kept.
  - A query against an external data source: `Skipped` (it is not described).

  **Behaviour changes.**
  - **Composition arguments must be listed explicitly.** A composed query only receives the arguments written in its reference, as in `{{query:"Path/Name(StartDate=StartDate)"}}`. An inner parameter that is not passed is absent (its `{% if %}` blocks are false), even when the outer query has a parameter of the same name. Before, same-named values could flow in by accident. A query that relied on that now returns the inner query's unfiltered rows; add the arguments to its reference. An unpassed _required_ parameter is an error, and a composed query's required parameters are now checked at run time.
  - **Composition lookup needs the category path.** The name-only fallback is gone. A new or edited query must give the full path; at run time an existing query whose partial path matches exactly one query still runs, and a warning is logged.
  - **New save-time refusals.** A new or edited query that breaks a rule of the MJ Query language, writes, or repeats an output column name is not saved: `Save()` fails, and `CreateQueryExtended` / `UpdateQueryExtended` return `Success: false` with each finding (rule code, line, column, fix). Agents and tools that create queries must handle the refusal. Existing queries keep running unless they use syntax outside the language (listed above); the refresh reports them.
  - **`.length` and the inline if are supported.** `{% if Codes and Codes.length > 0 %}` and `{{ X | sqlNumber if X else 12 }}` keep working; no other member access is allowed.
  - **Field-level security applies to queries.** A query is checked against the running user's field permissions on the rendered statement. When the query names a field the user may not read, the run is refused with the same message as a query that does not exist (`Query 'X' does not exist or you do not have permission to run it.`), so code that matched the old "Denied entities" text must change. A restricted field reached only through `SELECT *` or `alias.*` is dropped from that user's results instead of refusing the query, so result columns can differ per user. Queries authorized through Query Permissions (definer's rights) are unchanged. The Explorer grid builds its columns from the result, so a dropped column never appears.
  - **Extraction no longer overwrites what people wrote.** A parameter's authored type, required flag, default, sample and description are kept, and `DetectionMethod` is no longer forced to `AI`. Field facts (name, order, type, nullability, source, computed flag) follow the database server, and `SourceFieldName` is always the real entity field name, never the output alias. The LLM writes descriptions only, after the save commits, so descriptions are not yet present in the `CreateQueryExtended` result.
  - **`UsesTemplate` is a fact about the SQL.** A failed extraction no longer sets it to `false`, and a query with template syntax is rendered whatever the stored flag says.
  - **Rendering uses the request's dialect.** Template filters follow the provider that runs the query, not a process-wide platform, so one process can serve SQL Server and PostgreSQL providers.
  - **Composed SQL text differs.** `RenderedSQL`, `RenderResult.FinalSQL` and the paging `CountSQL` keep the same columns and rows but may differ in CTE names and whitespace, and a branch not taken emits no CTE. In `RenderResult.Trace`, `AfterComposition` and `AfterTemplates` both hold the assembled SQL, because templates are now rendered before composition. CodeGen may rewrite persisted `BroadSQL` text on its next run.
  - **The query form saves child rows with the query.** In Explorer, adding a parameter or field is saved when the query is saved, not immediately.
  - **Legacy extractor results change** as listed under Bug fixes: callers that subtracted CTE names keep working, code that expected them, or compared `SchemaName` with `'dbo'` to mean "unqualified", should be checked. `ExtractTemplateExpressions`, `ExtractCompositionRefs` and `ExtractParameterInfo` no longer report tags written inside SQL comments; `Tokenize` is unchanged.

  **Deprecations.** These keep working, unchanged, through 6.x and are removed no earlier than 7.0. Each JSDoc names its replacement.
  - `SQLParser` (`@memberjunction/sql-parser`), static and instance members: read SQL with `SqlDocument.Parse(sql, dialect)` (`TableReferences()`, `ColumnReferences()`, `OutputItems()`, `CTEs()`, `TopLevelOrderBy()`, `RowCaps()`, `StatementKinds()`, `HasStackedStatements()`), read templates with `QueryTemplate.Parse(sql, dialect)` (`Parameters()`, `CompositionReferences()`, its nodes), and change SQL with `EditSet` and the transforms (`StripOrderBy`, `SetRowCap`, `ReplaceSelectList`, `AppendTail`, `HoistCTEs`, `RenameCTE`, `WrapAsDerivedTable`). `Astify`, `ParseSQL`, `SqlifyAST`, `WalkAST` and the node-sql-parser AST stay for callers that walk that tree.
  - `SQLParser.HasWriteStatement` must not be used to decide whether SQL is safe to run (it returns false when it cannot parse). Use `IsReadOnlyQuery`, `SqlDocument.IsReadOnly()`, or `StrictFragmentValidator.ValidateReadOnlyStatement` for untrusted SQL.
  - `LexSQL`, `SignificantTokens`, `IsKeyword` → `SqlTokens.Lex(sql, dialect)`; `SplitLeadingCTEs` → `SqlDocument.CTEs()` or `HoistCTEs`; `AnalyzePagingShape` → `SqlDocument` analyses and the transforms; `AnalyzeTopLevelOrderBy`, `HasTopLevelOrderBy`, `ExtractOrderBy`, `FindOrderByStatement`, `IsOrderByLegalInCTE` → `SqlDocument.TopLevelOrderBy()` and `StripOrderBy`; `ParseToIR` / `RenderIR` → `QueryTemplate` and `EditSet`; `CheckAggregateExpression` → `StrictFragmentValidator.ValidateAggregateExpression`. `IsReadOnlyQuery` is not deprecated.
  - `SQLParserDialect` (`@memberjunction/sql-dialect`) → `ParserDialect` or a `QueryDialect`.
  - `RunQuerySQLFilterManager.SetPlatform` (`@memberjunction/core`): a render for a known provider passes its dialect instead.
  - `RunExtractionPipeline` (`@memberjunction/core-entities-server`): saves now extract with `ComputeQueryExtraction` and `WriteExtractedChildRows`.
  - `ClientClauseScreen.AstContainsWriteNode` → `StrictFragmentValidator.ValidateReadOnlyStatement`; `QueryPagingEngine.StripTopClause` → `SqlDocument.RowCaps()` and an `EditSet`; the `isPostgres` option of `buildMaterializedReadQuery` → pass the dialect (`@memberjunction/generic-database-provider`).

  **Security.** This release closes several ways a saved query, a query specification or caller-supplied SQL could get past the read-only check, and makes it fail closed: every query path now runs the same lexer-based check on the rendered statement, and writes and forbidden function calls are refused when a query is saved. Template values that were written into shipped queries without escaping are now filtered or server-set. Field-level security is enforced on query results, and the refresh service and the Explorer query views show nothing about fields or entities a user may not read. Deployments should upgrade; no configuration is needed beyond the refresh above.

### Patch Changes

- b42ee0e: `mj dev workspace`: the parent package.json gets a `build` script (`pnpm -r --workspace-concurrency=1 run build`) and no member's turbo.json is copied to the parent any more; a turbo.json an earlier version wrote is moved to `.bak` on regenerate and removed by `clean` (#4913). Lockfile pins count votes only from importers the workspace includes, so an excluded app shell no longer decides them (#4129).
- 2f7c891: `mj dev workspace doctor` now checks member packages' build output (#5494). Linking a package links its source folder, so a package that was never built, or was edited after its last build, used to pass doctor and fail only when Explorer loaded it (a missing export, or "No form is registered for …").
  - **Which packages.** Every package in a workspace member that has a `build` script and a `src/` folder. A package whose entry point is inside `src/` or at its root ships source and is not checked.
  - **Where the output is.** The folder holding the entry file the package declares (`main`, else `module`, else the `exports` root). With none declared, `dist/`.
  - **Missing output fails** (doctor exits 1) when that entry file, or `dist/`, does not exist.
  - **Stale output warns** when a `src/` file is newer than every file in the output folder. Test files (`*.spec.*`, `*.test.*`, `__tests__/`) do not count. It is a warning because a branch switch can update file times without changing code.
  - The fix names the package: `pnpm --filter <package> run build` at the parent. The check skips until `pnpm install` has run at the parent.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [1419ba7]
- Updated dependencies [305c429]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [8670958]
- Updated dependencies [e8b240f]
- Updated dependencies [971e7de]
- Updated dependencies [91cba84]
- Updated dependencies [8e10354]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [3db39aa]
- Updated dependencies [f938b65]
- Updated dependencies [9ec7306]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [b054fe5]
- Updated dependencies [f53d786]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [843193f]
- Updated dependencies [35c7289]
- Updated dependencies [6779eed]
- Updated dependencies [8992d9d]
- Updated dependencies [397ae9a]
- Updated dependencies [40308bf]
- Updated dependencies [c329c0d]
- Updated dependencies [cf6aee6]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [81458c0]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [d325691]
- Updated dependencies [7b543fb]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities-server@6.2.0-edge.7
  - @memberjunction/aiengine@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/open-app-engine@6.2.0-edge.7
  - @memberjunction/generic-database-provider@6.2.0-edge.7
  - @memberjunction/codegen-lib@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/work-queue-core@6.2.0-edge.7
  - @memberjunction/work-queue-engine@6.2.0-edge.7
  - @memberjunction/testing-cli@6.2.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.7
  - @memberjunction/metadata-sync@6.2.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.7
  - @memberjunction/redis-provider@6.2.0-edge.7
  - @memberjunction/sql-converter@6.2.0-edge.7
  - @memberjunction/record-cloning@6.2.0-edge.7
  - @memberjunction/ai-cli@6.2.0-edge.7
  - @memberjunction/query-gen@6.2.0-edge.7
  - @memberjunction/cli-core@6.2.0-edge.7
  - @memberjunction/db-auto-doc@6.2.0-edge.7
  - @memberjunction/config@6.2.0-edge.7
  - @memberjunction/dynamic-packages@6.2.0-edge.7
  - @memberjunction/installer@6.2.0-edge.7
  - @memberjunction/sqlglot-ts@6.2.0-edge.7
  - @memberjunction/standards@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

### Patch Changes

- 1eac509: Raise the timeout on the `mj queue` AWS-registration unit test to 120 seconds; its cold import exceeded 30 seconds on the release gate runner.
- 9241c65: Tell a missing GitHub credential apart from a missing tag when installing an Open App from a private repository (#4505). GitHub returns 404 rather than 403 for a repo it will not show you, so `mj app install` reported `Tag 'vX.Y.Z' not found` — and pointed at the repo's `/tags` page, where a signed-in maintainer sees the tag and concludes the CLI is right. The engine now probes repository visibility on the 404 path and names all three ways to supply a credential — `GITHUB_TOKEN`, `openApps.github.token`, and the per-repo `openApps.github.tokens` map — when none was supplied, and `mj app install --help` documents them.

  Behavioral note for consumers of `@memberjunction/open-app-engine` directly: `ValidateGitHubTag` and `FetchManifestFromGitHub` now issue one extra `GET /repos/{owner}/{repo}` request on every 404, so a caller validating many tags against an unauthenticated rate-limit budget spends two calls per miss instead of one.

  Two related fixes on the same path. An `openApps.github.tokens` entry keyed by the repository URL now also applies when a multi-app Open App is installed by its subpath URL (`https://github.com/<owner>/<repo>/<subpath>`); before, the token was not sent. An entry keyed by the exact subpath URL still wins. The "Available versions" link for such an app now points at the repository's tags page; before, it kept the subpath and led to a 404 page. And `mj app install` / `mj app upgrade` now exit 1 after one failure line when the install or upgrade fails; before, they printed a second failure line and `Error: EEXIT: 1`, and exited 2.

  `mj app upgrade <app>` with no `--version` now says why it could not resolve a version: for a repository the credential cannot see, it names the missing or insufficient credential instead of `Could not determine target version`. `@memberjunction/open-app-engine` exports one new function for this, `DescribeUnresolvedVersion(repoUrl, options, subpath?)`; nothing existing changed signature.

- 10ba687: Open App manifests can declare where a package runs: `platform: "node" | "browser" | "both"` on any `packages` entry. `mj app install` no longer writes Node-only `shared` packages into `dynamicPackages.client`, so an app that ships an actions package under `shared` can no longer break the host Explorer's build with unresolvable `fs` / `child_process` imports from `@google-cloud/storage` (#4428).

  `platform` defaults to `node` for role `actions` and `both` for every other role, so a manifest with no `role: "actions"` entry routes exactly as before. A `role: "actions"` entry with no `platform` does change: under `shared` it no longer reaches `dynamicPackages.client`, and under `client` it is now rejected at validation. An app that declares a Node-only package under `shared` with role `library` (bizapps-ats and bizapps-caliber do, as of this release) should add `"platform": "node"` to that entry, or move it to `server`. Once an app's manifest does that, hosts already carrying the bad entry drop it on their next `mj app upgrade`, which prunes against the corrected rule — the self-heal only takes effect after the publisher ships that manifest change; it does not happen on its own against an unchanged manifest.

  A manifest that puts `platform: "node"` in `client[]` (or `"browser"` in `server[]`) is now rejected at validation with a message naming the package. A `platform` value other than `node`, `browser` or `both` is rejected everywhere a manifest is read: `mj app install`, `mj dev workspace`, and the dynamic-package loader in a process running inside an Open App repository, which now warns with the file, package and value and loads none of that manifest's packages — the same handling as an unparseable `mj-app.json` — instead of silently skipping only the mistyped package.

- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [6770aad]
- Updated dependencies [c0ebd70]
- Updated dependencies [ea1a2fb]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [142d524]
- Updated dependencies [10a460b]
- Updated dependencies [1cbd9d0]
- Updated dependencies [e859749]
- Updated dependencies [45136f6]
- Updated dependencies [1b21a0e]
- Updated dependencies [45136f6]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [9241c65]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [96c44bf]
- Updated dependencies [2517b11]
- Updated dependencies [0c8adca]
- Updated dependencies [dae1d31]
- Updated dependencies [10ba687]
- Updated dependencies [edb0eaf]
- Updated dependencies [4c97994]
- Updated dependencies [a8bda68]
- Updated dependencies [74a3420]
- Updated dependencies [8ec184d]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [663ff80]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/aiengine@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/generic-database-provider@6.2.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.6
  - @memberjunction/codegen-lib@6.2.0-edge.6
  - @memberjunction/query-gen@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.6
  - @memberjunction/installer@6.2.0-edge.6
  - @memberjunction/open-app-engine@6.2.0-edge.6
  - @memberjunction/ai-cli@6.2.0-edge.6
  - @memberjunction/db-auto-doc@6.2.0-edge.6
  - @memberjunction/metadata-sync@6.2.0-edge.6
  - @memberjunction/sql-converter@6.2.0-edge.6
  - @memberjunction/record-cloning@6.2.0-edge.6
  - @memberjunction/standards@6.2.0-edge.6
  - @memberjunction/dynamic-packages@6.2.0-edge.6
  - @memberjunction/testing-cli@6.2.0-edge.6
  - @memberjunction/work-queue-engine@6.2.0-edge.6
  - @memberjunction/redis-provider@6.2.0-edge.6
  - @memberjunction/cli-core@6.2.0-edge.6
  - @memberjunction/config@6.2.0-edge.6
  - @memberjunction/sqlglot-ts@6.2.0-edge.6
  - @memberjunction/work-queue-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- 766eabc: DBAutoDoc for large databases:
  - `export --erd-mode clusters` draws the schema as hub-centred subject areas, one Mermaid diagram per area, for databases too large for a single ERD (Mermaid refuses sources above ~50,000 characters). Reference tables are listed beside each diagram instead of drawn, large areas are paginated, and `documentation.html` gains a Subject Areas section linking to them. Thresholds and manual overrides (`hubs`, `lookupTables`, `excludeTables`) live in `config.json` under `output.erd` and can be overridden per run by the new `--erd-*` flags, which `mj dbdoc export` passes through. The Mermaid generator also gains a `columns` option (`all`, `keys`, `none`).
  - `analyze --skip-sampling` (and `analysis.skipSampling`) skips the table data sampling pass. Sampling reports per-table progress, saves state every 25 tables, and a `--resume` samples only the tables that have no statistics yet, so an interrupted pass on a large database continues where it stopped. Organic-key detection is skipped with a warning when no table carries column statistics, since its cardinality gate needs them; a resume of a previously sampled run keeps its statistics and still runs it. A sampling pass with failed tables records `partial` rather than `completed` in `state.json`, and the subject-area planner warns about any area left below `minClusterSize`.
  - `seedContext.file` / `seedContext.files` read one or more context documents into `customInstructions`; a file that cannot be read is reported by setting name. `ai.model` is trimmed.

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [8443fd2]
- Updated dependencies [2ed72d8]
- Updated dependencies [832c63c]
- Updated dependencies [d26183d]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [a9344ad]
- Updated dependencies [d1a5833]
- Updated dependencies [6e93bd9]
- Updated dependencies [766eabc]
- Updated dependencies [29013dc]
- Updated dependencies [426af00]
- Updated dependencies [7cb8e8f]
- Updated dependencies [217bba3]
- Updated dependencies [d29b5c2]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [a0db1fb]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [e38710c]
- Updated dependencies [006a5e7]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [dc38250]
  - @memberjunction/generic-database-provider@6.2.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.5
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/aiengine@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.5
  - @memberjunction/codegen-lib@6.2.0-edge.5
  - @memberjunction/db-auto-doc@6.2.0-edge.5
  - @memberjunction/open-app-engine@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/metadata-sync@6.2.0-edge.5
  - @memberjunction/record-cloning@6.2.0-edge.5
  - @memberjunction/ai-cli@6.2.0-edge.5
  - @memberjunction/query-gen@6.2.0-edge.5
  - @memberjunction/testing-cli@6.2.0-edge.5
  - @memberjunction/work-queue-engine@6.2.0-edge.5
  - @memberjunction/redis-provider@6.2.0-edge.5
  - @memberjunction/cli-core@6.2.0-edge.5
  - @memberjunction/sql-converter@6.2.0-edge.5
  - @memberjunction/config@6.2.0-edge.5
  - @memberjunction/dynamic-packages@6.2.0-edge.5
  - @memberjunction/installer@6.2.0-edge.5
  - @memberjunction/sqlglot-ts@6.2.0-edge.5
  - @memberjunction/standards@6.2.0-edge.5
  - @memberjunction/work-queue-core@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- d86bcbc: Engine and shared-cache hardening: phases 1–3 (items 2.1–2.3, 3.1, N7, N11) and the non-breaking part of Phase 5 of `plans/engine-cache-architecture-plan.md`. The related-record collection migration is in its own change.
  - **Polled entities no longer fill Redis with write-only keys.** `MJ: User Routines`, `MJ: AI Agent Session Bridges` and `MJ: Action Execution Logs` are read on a schedule with a timestamp in the filter, so every poll minted a permanent cache key and published it to every server. They are now `AllowCaching = false` (metadata).
  - **Shared cache entries expire (default one hour) without leaking the index.** `RedisLocalStorageProvider` defaults `defaultTTLSeconds` to 3600 (`0` disables it; MJAPI reads `REDIS_TTL_SECONDS` or `cacheSettings.sharedCacheTTLSeconds`). The ever-growing `__categories__` set is gone. RunView entries are indexed per entity in `{prefix}:__group__:RunViewCache:<Entity>`, pruned on read. `ClearCategory` and `GetCategoryKeys` use `SCAN`. `ILocalStorageProvider.SetItem` accepts optional `{ TTLSeconds, IndexGroup }`, and providers may implement `GetIndexGroupKeys`.
  - **A save now reaches cache entries written by other servers**, not only those this process knows about. When a save finds that an indexed entry has expired, it invalidates the entry, so peer engines reload instead of staying stale.
  - **Identical cross-server payloads are skipped.** `BaseEngine` compares the payload's (primary key, `__mj_UpdatedAt`) pairs with the rows it holds, and skips the re-materialization, rebuild and notification when they match. Slot maintenance now stamps `maxUpdatedAt` from the rows rather than the clock.
  - **Permission-constrained engines stay empty.** Payloads from other servers never fill a config the user cannot read. Engines that load before `LocalCacheManager` initializes still register their cross-server callbacks.
  - **A cached slot that expired under a running engine now notifies peers whichever server takes the next save.** Engines hold rows in memory and never re-read their slot, so when a slot expires the save that would normally rewrite it has nothing to rewrite and publishes nothing. The slot's fingerprint is now also recorded when a process _reads_ it — previously only the process that wrote it knew — so the save still invalidates it and every peer reloads. Shared stores only: on a process-local store there are no peers, and indexing reads would suppress the category scan that finds slots persisted from an earlier session.
  - **Degradations are visible in production** through the new `LogWarning`.
  - **The periodic database checks now run only where an entity declares it can drift.** The engine sweep and the user-cache staleness check both compared held rows with the database on a timer. They now visit only entities whose `TrustServerCacheCompletely` is `false` (the user-cache check also runs whenever the cache is shared across processes) — MJ's existing declaration that rows can appear without firing an event (and the flag a database CHECK already requires for `AllowDirectSQLInsert`/`Update`/`Delete`). The user cache's periodic full reload (`databaseSettings.metadataCacheRefreshInterval`, in milliseconds, default 180000) is gated the same way — it previously reloaded every user and role unconditionally, which on its own kept the database awake. The engine sweep visits an untrusted entity only when a loaded engine holds it as a config. Untrusted entities read only through one-off `RunView` calls are never swept. The user-cache staleness check (two aggregate queries) runs on any fleet sharing a cache, because a lost notice would otherwise leave a deactivated user or revoked role in force on a peer. Any recurring query prevents Azure SQL serverless auto-pause, so a deployment that needs the database to idle must set `engineSweepIntervalSeconds` to `0` (with or without Redis, unless no loaded engine holds an untrusted entity) and, on a shared-cache fleet, `userCacheCheckIntervalSeconds` to `0`. `engineSweepIntervalSeconds: 0` / `userCacheCheckIntervalSeconds: 0` still disable the timers outright.
  - **`BaseEngine.GetStateCensus()`** reports what an engine holds, including derived-state counts. It is exposed by the `EngineStateCensus` GraphQL query (system user only).
  - **The CLI clears the shared cache after it changes the database** (closes #4083). When `REDIS_URL` is set (in the environment or the dotenv file the CLI loads; prefix `REDIS_KEY_PREFIX`), `mj sync push`, `mj codegen` and `mj migrate` clear the RunView, query, dataset and metadata categories and the metadata snapshot, so every server reloads its engines and re-checks its metadata.
    - `mj sync push` clears after a successful push **that wrote rows**, and after a failed one **only when it left rows behind**. A cancelled push, or one that created, updated and deleted nothing, does not clear: a no-op push runs in every deploy, and clearing after it would drop every server's cache for nothing. Since #4550 an atomic push (the default) rolls its writes back and says so, so a clean rollback does not clear either. A push whose outcome cannot be read still clears. A non-atomic push that fails reports exactly what stayed committed, and that does clear; an outcome the CLI cannot read clears too.
    - Opt out with `--skip-cache-clear` or `MJ_SKIP_SHARED_CACHE_CLEAR=1`. The new `mj cache clear [--dry-run] [--category]` does the same on demand, for example after direct SQL.
    - `ClearSharedCacheCategories` accepts `IncludeMetadataSnapshot` (default: on when no categories are given).
    - A server that hears the metadata snapshot was removed runs its staleness check (with up to 2 s of random delay, `ProviderBase.PeerMetadataNoticeJitterMs`) and reloads only if the database changed.
  - **The user cache now hears about users created on other servers** (plan §15). `UserCache` is consulted on the authentication path but had no invalidation path at all: it is not a `BaseEngine`, so neither the sweeper nor shared-cache events reached it, and its optional poll is off by default. A user created on one server was invisible to every other server until that server restarted — a newly onboarded organization's first API key was rejected as "invalid or expired" until then.
    - It now reloads when `MJ: Users` or `MJ: User Roles` rows are saved or deleted in this process, and tells other servers through a key-only notice on the shared cache (they reload after a short random delay). A shared-cache clear from the CLI heals it too.
    - `RefreshIfChangedInDatabase()` compares two row counts and the newest `__mj_UpdatedAt` with the database and reloads only on a difference; MJAPI runs it on the new `cacheSettings.userCacheCheckIntervalSeconds` (default 300, 0 disables).
    - New `UserCache.FindUser({ ID | Email })`: a hit is answered from memory, a **miss is checked against the database** instead of being reported as "no such user". Prefer it over `Users.find(...)` on any path that decides whether a request is allowed. MJServer's `verifyUserRecord` uses it.
    - Measured on SQL Server and PostgreSQL with three servers on one Redis: a user created, given a role, or deactivated on one server reaches the others in about a second; with unshared caches (the old behaviour) it never arrives.
  - **`cacheSettings` now take effect.** `LocalCacheManager.Initialize` applies a configuration passed by a later caller, so the settings a host hands to `StartupManager` are no longer dropped because the database provider initialized the cache manager first (every knob — `maxMemoryMB`, `maxPercentOfCachePerEntity`, `defaultTTLSeconds`, `evictionSweepIntervalSeconds`, `verboseLogging` — was inert). `UpdateConfig` re-arms the eviction sweep.
  - **Shared-cache entries are no longer aged out by each process's own clock.** With a store shared across processes, expiry is left to the store; a local `defaultTTLSeconds` would have had every server deleting the same keys on its own schedule and publishing an invalidation for each.
  - **Expiry is per category, and proxy keys never expire on their own.** New `RedisProviderConfig.categoryTTLSeconds` (default `{ default: 0 }`). The metadata timestamps key and a dataset's `_date` key are written after what they vouch for, so a single TTL let them outlive it: a server booting into that window adopted a freshness claim with no payload behind it and served empty metadata as current, and the dataset check threw. A metadata load now adopts stored timestamps only alongside their payload, and `IsDatasetCacheUpToDate` reports out-of-date instead of throwing.
  - **The Redis index-group prune fails closed.** An unusable pipeline reply keeps every member; it previously treated unanswered members as dead and removed live keys from the index, after which a save never invalidated peers' copies of that entity.
  - **Every transaction batches its cache maintenance, not just `BeginEntityTransaction`.** The raw `BeginTransaction` / `CommitTransaction` / `RollbackTransaction` path now opens and settles the same batch, so the 41 call sites that use it — new-user creation on first login, the magic-link service, the roles/users sync resolver, `MergeRecords`, every generated cascade-delete override — get one cache write per slot on commit instead of one per save, and a rollback no longer leaves rows in the shared cache that were never committed. A failed commit invalidates rather than writing.
  - **A transaction handle released or reset with a batch still open no longer disables the cache for its entities.** New `LocalCacheManager.AbandonEntityEventBatch`, called from `ReleaseIndependentInstance` and `ResetTransactionState`: the batch is dropped and its entities invalidated. Previously the batch became unreachable while its entities stayed marked pending, so every cached read of them missed for the life of the process.
  - **The engine sweep writes shared slots under the same lock the event path uses** (new `LocalCacheManager.ReplaceRunViewResultLocked`), so a sweep can no longer clobber a peer's in-flight read-modify-write.
  - **The sweep's freshness probe is robust.** It compares the held newest-`__mj_UpdatedAt` the way SQL `MAX` does (ignoring nulls), so one un-stamped row no longer makes a config reload on every interval forever; it selects `MAX(__mj_UpdatedAt)` only for entities that have the column, comparing by row count alone otherwise; and on SQL Server a failed batched probe falls back to per-item probes instead of failing every entity in the engine.
  - **A reloaded engine property is emitted once, after its derived state is rebuilt**, so subscribers never observe rows with the previous load's derived state.
  - **The user cache waits for the writing transaction before reloading.** A save raises its event inside the transaction that made it, so the reload used to read a database that did not have the row yet — and told other servers to reload early. It now waits for the transaction to settle (bounded), and on a miss reads only that user's roles rather than scanning the whole role table, with the remembered-miss map bounded so repeated lookups of unknown addresses cannot grow it.
  - **`mj migrate` clears the shared cache when it changed something, and only then.** A run that applied no migrations no longer makes the whole fleet drop its cache; a run that applied migrations before failing now does clear, matching `mj sync push`.
  - **`mj cache clear` reports per category and fails loudly.** A category that could not be cleared is warned about and exits non-zero instead of printing a key count and "servers will reload"; an unknown `--category` is rejected rather than silently doing nothing. New `RedisLocalStorageProvider.ClearCategoryChecked`; `SharedCacheCategoryClear` carries `Ok`/`Error`.
  - **Six CLI commands stop paying the full bootstrap.** oclif command ids are colon-separated, so the space-form entries in the light-command list (`cache clear`, `plugin add`, `migrate create`, `migrate convert`, `dev workspace *`, `codegen manifest`, `dbdoc *`) never matched — `cache clear` measured 2.44–2.62 s against 0.17–0.19 s once its id matched, on the same build. A test now fails on an entry that cannot match a real command id.
  - **An emptied Redis index-group set is deleted** rather than left behind as a persistent empty set that a `volatile-*` eviction policy can never reclaim.
  - **A category clear only reloads engines when the RunView category is cleared.** Clearing metadata or datasets no longer triggers a reload per category.
  - **The cache registry stays in each process on a shared store.** New `ILocalStorageProvider.SharedAcrossProcesses`, declared by the Redis provider. Servers no longer overwrite one shared registry key or broadcast it.
  - **Metadata changes reach other servers in seconds, as a small notice.** `RedisLocalStorageProvider` accepts `publishModes` / `defaultPublishMode` (`'full'`, `'notice'` or `'none'` per category). MJAPI publishes RunView rows in full and metadata-snapshot writes as key-only notices; everything else is not published. A server that hears a notice runs its metadata staleness check and adopts the shared snapshot. Previously each metadata save broadcast about 21 MB to every server, and other servers only noticed at the next poll (3 minutes by default). Browsers are now relayed only RunView changes.
  - **`SQLServerDataProvider.RefreshIfNeeded` passes its arguments through**, so event-driven metadata checks are no longer throttled away.
  - **The scheduled-job stale-lease sweep reads the database directly** (`BypassCache`).
  - **Servers load from the shared cache from the start.** A database provider installs `ProviderConfigDataBase.LocalStorageProvider` before loading metadata, and `StartupOptions.cacheManagerConfig` reaches `LocalCacheManager` (MJAPI's `cacheSettings` now take effect). MJAPI builds and subscribes to Redis before connecting to the database. A server that starts after the cache is warm reads metadata and startup-engine data from Redis instead of the database: 14 queries instead of 111 in the fleet test, with no broadcasts.
  - **Concurrent saves on different servers no longer lose rows from a shared cache entry.** `RedisLocalStorageProvider.WithKeyLock` (new optional `ILocalStorageProvider` member) serializes `LocalCacheManager`'s in-place read-modify-write across processes. If the lock cannot be taken, the entry is invalidated instead. One gap remains: a save that waits more than 5 s for the lock invalidates without it, and if the holder then writes a slot built from older rows, that save's row is missing until the slot is next reloaded. This is rarer than before, when there was no lock at all. In the fleet test, concurrent saves previously left the shared entry — and the servers that adopt it — permanently missing rows in up to 80% of rounds; 0 of 20 rounds disagree now.
  - **A PROVIDER transaction updates each cached result once, on commit, and never with rolled-back rows.** `DatabaseProviderBase.BeginEntityTransaction` opens an entity-event batch on the provider. This covers `BeginEntityTransaction` and `RunInEntityTransaction`. Raw `provider.BeginTransaction()` opens the same batch, but `CommitTransaction` closes it before running post-commit tasks, so an engine's `CacheLocal` slot is still rewritten once per save there (100 saves gave 101 slot writes, against 1 under `BeginEntityTransaction`). It does **not** cover `TransactionGroup.Submit()` / the `ExecuteTransactionGroup` resolver, which open a transaction directly on the connection pool rather than through the provider, so each item still publishes its own update — measured on two live servers as 40 rows producing 40 messages and 11.4 MB. That path is #4250. The saves and deletes inside it are recorded, then applied when the outermost scope settles. On commit, each affected RunView cache entry gets one read-modify-write, one write and one publish. On rollback or failure, the affected entries are invalidated. While a batch has pending changes for an entity, cached reads of that entity miss and fills are not stored, so code inside the transaction still reads its own writes. New public `LocalCacheManager.BeginEntityEventBatch` / `EndEntityEventBatch` / `RunInEntityEventBatch` / `IsBatchingEntityEvents` and `ApplyRowChanges`. Measured in the fleet test on one build, 100 records on 3 replicas: saving them one at a time costs 111 slot writes and 9.96 MB published, and every other server does 100 handler calls, ~100 rebuilds and 190 ms of work; the same 100 saves in one `BeginEntityTransaction` cost 12 writes and 3.45 MB, and each peer does 1 handler call, 1 rebuild and 3 ms. Deleting them one at a time costs 100 writes and 6.53 MB against 1 write and 17.5 KB. Before, a rolled-back transaction left its rows in the shared cache. When several cross-server payloads for one engine property arrive together, `BaseEngine` now materializes only the newest.
  - **An operator runbook for enabling sweeping** is in `guides/CACHING_AND_PUBSUB_GUIDE.md`: the four periodic checks and their settings, how to declare an entity as drifting, and why the metadata snapshot must be invalidated for a declaration to take effect (a restart alone is not enough, because a warm-booting server adopts the existing snapshot). Note that enabling the metadata sweep is itself a metadata change, so it needs one explicit `mj cache clear` or `mj sync push` to break the circle; after that it keeps metadata converged on its own.
  - **Metadata changed outside MJ now reaches running servers, if you say it can.** A new metadata sweep (`cacheSettings.metadataSweepIntervalSeconds`, default 300, 0 disables) compares this process's metadata with the database and reloads when it differs. Metadata staleness was otherwise entirely event-driven — a `BaseEntity` write to a member entity, a peer's snapshot notice, or a CLI clear — so metadata written with raw SQL was never noticed by a running process. The sweep reads the database **only when one of the entities the metadata is built from declares `TrustServerCacheCompletely = false`**; on a stock installation none do, so it issues no query and takes no lease. New `ProviderBase.SweepMetadataAgainstDatabase()` and `MetadataMembersDeclaringDrift()`.
  - **Changes made outside MJ now reach running engines.** `BaseEngine.SweepAgainstDatabase()` compares each loaded config's row count and newest `__mj_UpdatedAt` with the database (new optional `IRunViewProvider.GetRunViewsDatabaseStatus`, implemented by `GenericDatabaseProvider`), reloads what differs, and writes the fresh rows to the shared cache once so every server adopts them. `BaseEngineSweeper` runs it on an interval. MJAPI starts it from `cacheSettings.engineSweepIntervalSeconds` (default 300, 0 turns it off). On a shared cache, one server per interval sweeps each engine, using the new optional `ILocalStorageProvider.TryAcquireLease` / `ReleaseLease` (`SET NX PX` on Redis). In the fleet test, a direct SQL change reached every server in 1.28 s and 1.49 s against a 3 s interval, with exactly one replica sweeping and reloading while the others adopted its payload; before, it was never seen. The entity must declare `TrustServerCacheCompletely = false` — see the gating note above.
  - **Servers that start together no longer all query the database.** `StartupManager` takes a shared warm-up lease around engine loading (`StartupOptions.warmupLeaseMs`, default 30 s, 0 turns it off). The first server fills the cache and the others load from it, so fleet boot cost grows by **14 database calls per additional server instead of 111**: three simultaneous servers make 139 calls (111 + 2 x 14) and five make 167 (111 + 4 x 14), with every replica converging on an identical state.
  - **Periodic metadata checks no longer download the whole snapshot.** On a shared cache, each check now reads only the stored timestamps and loads the multi-megabyte snapshot only when another server stored a newer one.
  - **Entity Record Document syncing reads existing documents from the database** (`BypassCache`) instead of writing a cache entry per batch that its own saves discard.
  - **The PostgreSQL integration bootstrap now runs the startup engines**, as MJAPI does, so engine-backed checks run against loaded engines on PostgreSQL.
  - **`TemplateEngineBase`** now groups template content and params in one pass instead of filtering both arrays for every template, which also makes its rebuild idempotent — the shape #4470 fixed in `AIEngineBase`. Engines with non-trivial derived state should carry a unit test that runs the rebuild twice and compares the result; see `baseEngine.derivedStateIdempotency.test.ts`.

- 0e5a4cd: Template users: an account set up to be copied, with its pinned apps, views, settings, dashboards and Skip conversations, so a new user starts with all of it.
  - **`User.IsTemplate`** (migration). The User form shows it under Account Settings. A copy is never a template itself.
  - **The `template` preset on `MJ: Users`** copies a template user whole: views, settings, dashboards with their categories and links, conversations with their messages, and the artifacts and versions in them. Dashboard layouts, pinned items and artifact references point at the copies. The planner refuses the preset for any user not flagged `IsTemplate` (`TEMPLATE_SOURCE_REQUIRED`), so one person's private work is never copied to another. Only a template-mode preset may open a Locked edge or copy an entity marked `CloneableFromTemplate` (conversations and their messages); request overrides still cannot.
  - **First sign-in.** `userHandling.newUserTemplate: { email, preset }` in `mj.config.cjs` makes MJAPI create each new user as a copy of that template. Any problem falls back to a plain user, so sign-in never breaks.
  - **`mj user clone`** creates a user as a copy of another: `--from`, `--email`, `--first`, `--last`, `--preset` (default `template`), `--inactive`, `--dry-run`.
  - **Open Apps can ship a template user.** `templateUser: { email, description?, preset?, newUsers?: offer | always | never }` in `mj-app.json`. After install, the installer gets their own copy, from `MJ_INSTALL_USER_EMAIL` / `_FIRST_NAME` / `_LAST_NAME` or prompts. The template can also be set for later sign-ins (`MJ_INSTALL_TEMPLATE_FOR_NEW_USERS`). The step only warns on failure; it never fails the install.
  - **Explorer** shows a red banner while a template user is signed in, because everything changed there reaches every later copy.

  Fixes found on the way:
  - **CurrentUser** now returns `IsTemplate`, `FirstLast` and the `Employee*` fields. It returned null for every `UserInfo` field missing from its hand-written list. The list is now `SessionUserFields`, with a test that it covers every field the client requests.
  - **Artifact version saves inside a transaction.** `MJArtifactVersionEntityServer` read attributes through the global provider. On a server's per-request provider, inside a clone's transaction, each read waited about 30 s on the transaction's own locks. A 23-version copy took 11 minutes instead of seconds. It now reads through the entity's provider.
  - **Copies keep their rows' order.** The dependency walker reads children oldest first (`__mj_CreatedAt`). A row whose remapped column points only at its own ancestors, such as a copied user's messages naming the new user, now saves within the graph save instead of after it. Copied conversations kept their messages, but showed each answer above its question.
  - **User copies keep dashboard and view names.** The entities' `(copy)` rename applies only where a name could collide. A user copy owns its rows, so the rename only mislabelled them.
  - Record cloning: `Child.JoinField` preset keys, case-insensitive key lookup in JSON remap, Golden Layout and top-level-array JSON remap paths, and a descendant's `JsonRemap` merged with the entity's own.
  - A conversation message can be created during a clone save (`CloneContext`) by a user who doesn't own the conversation yet. Updates and deletes are still checked.

### Patch Changes

- 5b2162c: Use Skyway 0.7.1. Migration errors now keep the real cause: when a failed batch had already aborted its transaction (a timeout or severe error), the follow-up rollback's "Transaction has been aborted" no longer replaces the batch's own error, and driver errors keep their full detail (message number, procedure and line, earlier errors in the batch). Skyway 0.7.0 also lets a migration opt out of its transaction with a Flyway-style `<file>.sql.conf` containing `executeInTransaction=false`; migrations without one behave as before.
- ed668f0: `mj install` now sets up the database itself instead of leaving `mj-db-setup.sql` for the user to run by hand. The database phase signs in as the CodeGen and API logins; when they can't sign in yet, it runs the setup script with an administrator login (asked for interactively, or `MJ_INSTALL_DB_ADMIN_USER` / `MJ_INSTALL_DB_ADMIN_PASSWORD` / `DatabaseAdminUser` / `DatabaseAdminPassword`), then signs in as both logins again to confirm. The administrator login is never saved. Interactive installs can still choose to run the script themselves. `--yes` installs with no administrator login and no database now stop with instructions instead of continuing to a failing migrate. Names and passwords in the generated scripts are now properly quoted. Long database commands (`install`, `app install`, `app upgrade`, `migrate`) also start with a warning not to let the machine sleep until they finish.
- 7d5097d: `mj app install` is more robust for clean installs: package installs run asynchronously with a 30-minute default ceiling (override with `MJ_APP_PACKAGE_INSTALL_TIMEOUT_MS`) instead of a blocking 5-minute `execFileSync`; transient GitHub failures (connection resets, timeouts, 502/503/504) are retried with backoff instead of failing the whole dependency chain; and an app left Disabled because its packages did not install is reported as such — with the real remedy — instead of "Successfully installed" and an "npm auth" guess.

  `mj install --yes` no longer warns that config files were "created with default/empty values" when every value was supplied; it now names only the required connection values that are actually unset.

  On macOS, `mj install`, `mj app install`, `mj app upgrade` and `mj migrate` keep the machine awake while they run (a `caffeinate` assertion tied to the CLI process; `MJ_ALLOW_SLEEP=1` opts out). Sleeping mid-install paused the local database and every connection, and on wake in-flight migration batches reported spurious 300-second timeouts and downloads reported `ECONNRESET` — the cause of every intermittent chained-install failure seen in clean-install testing.

- b8a9e5e: Remove nested `UUIDsEqual` scans where both lists grow with the data or the code runs on every render. Fix one cross-database lookup bug.
  - **Rubric publish validation could miss advisory parents.** `ValidateRubricTree` looked a raw `parentId` up in a map with normalized keys. On SQL Server (upper-case IDs) the advisory-ancestor walk silently stopped, so a non-advisory criterion under an advisory group was not reported. The map is now a `UUIDMap`.
  - **Per-render getters no longer rescan the entity list.** The Entity form's `FormChromeCandidates`, the Data Explorer's `RecentEntities` / `FavoriteEntities` and the storage admin's `FilteredAccountRows` now read cached or once-built indexes.
  - **Entity lookups by ID** in the ERD, the get-entity-details and list-entities actions, recent-access and the form builder now use the provider's indexed `EntityByID`. The application dialog uses a once-built index.
  - **Other once-built indexes:** tag lookups, permission grantee names, orphaned-conversation owners and flow-editor node moves.
  - `createFakeProvider` (`ng-test-utils`) now implements `EntityByID`, like a real provider.
  - **New helper:** `GroupByUUID(items, getId?)` in `@memberjunction/global` groups items by a UUID in one pass, each group in input order.
  - **Server sites that matched two growing lists:** the user cache (users × user roles), resource-permission deduplication, user/role sync, default-app user applications, scheduled-job statistics, MCP action discovery, REST connector schema introspection and rubric calibration.
  - **Offline tools:** CodeGen relationship sync and CHECK-constraint value lists, CodeGen's related-entity form lookups, and `mj artifacts reclassify`.
  - **Angular screens that scale with the data:** the AI Agent form's linked prompts and actions, the prompt priority matrix, the Testing explorer, the conversations message cache, the Query Browser tree, the Actions overview and categories, the dashboard browser, list-form bulk remove and credentials bulk actions.

  Behaviour is unchanged otherwise, and each site has a test that also passes against the old code.

- Updated dependencies [a709bb6]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [5b2162c]
- Updated dependencies [dde482c]
- Updated dependencies [49f26d9]
- Updated dependencies [10c2311]
- Updated dependencies [1a091ac]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [df30e5c]
- Updated dependencies [0a7c255]
- Updated dependencies [32fedd8]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [79b3816]
- Updated dependencies [af6f892]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [ed668f0]
- Updated dependencies [fec0c86]
- Updated dependencies [d07faca]
- Updated dependencies [75814f5]
- Updated dependencies [3f41313]
- Updated dependencies [6d5c6ad]
- Updated dependencies [7d5097d]
- Updated dependencies [c0ebd97]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [33bd959]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [25f7b82]
- Updated dependencies [6ec7778]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [e1942c7]
- Updated dependencies [bdea87a]
- Updated dependencies [63479a1]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [b653746]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/aiengine@6.2.0-edge.4
  - @memberjunction/open-app-engine@6.2.0-edge.4
  - @memberjunction/generic-database-provider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.4
  - @memberjunction/codegen-lib@6.2.0-edge.4
  - @memberjunction/redis-provider@6.2.0-edge.4
  - @memberjunction/db-auto-doc@6.2.0-edge.4
  - @memberjunction/dynamic-packages@6.2.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.4
  - @memberjunction/installer@6.2.0-edge.4
  - @memberjunction/metadata-sync@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/record-cloning@6.2.0-edge.4
  - @memberjunction/ai-cli@6.2.0-edge.4
  - @memberjunction/testing-cli@6.2.0-edge.4
  - @memberjunction/query-gen@6.2.0-edge.4
  - @memberjunction/work-queue-engine@6.2.0-edge.4
  - @memberjunction/sql-converter@6.2.0-edge.4
  - @memberjunction/cli-core@6.2.0-edge.4
  - @memberjunction/config@6.2.0-edge.4
  - @memberjunction/sqlglot-ts@6.2.0-edge.4
  - @memberjunction/standards@6.2.0-edge.4
  - @memberjunction/work-queue-core@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- b545842: Rubric evaluators are pluggable. `RubricEngine` creates the evaluator a call names through the class factory (`BaseRubricEvaluator`), so a host can register its own and run it from `EvaluateRecord`, an agent-rubric link's `EvaluatorConfig`, a calibration test, the Evaluate Record Against Rubric action, or `mj rubric evaluate`. Adds a `Decision` evaluator that scores every level-scale criterion as a typed Score question on a Decision-type model (Default Decision: Jev, then LLM Decision) in one call. The LLM evaluator now honors `PromptID`/`PromptName`, `ModelID`, `Mode`, and `Samples`. Self-check, production sampling, and the rubric test oracle honor the link's whole evaluator selection. Evaluations record the evaluator's own type and name, and `AIPromptRunID`/`AIAgentRunID` now point at the run that produced the evaluation instead of the subject. The minor bump is for the updated Evaluate Record Against Rubric action metadata.

  The LLM evaluator's prompts are now metadata. It builds template data and composes three stored prompts into one call: **Rubric Evaluator** (the parent, which owns the JSON reply contract), a **judge** rendered into its `judgePrompt` slot through the prompt runner's child-prompt composition, and **Rubric Criterion**, which renders each criterion (the Decision evaluator asks the same text). The subject is a separate, nonce-delimited user message. `PromptID`/`PromptName` now name the judge; `SystemPromptID`/`Name`, `CriterionPromptID`/`Name`, and `ModelSelection` are new settings. The packaged template copy and `RenderRubricEvaluatorPrompt`, `BuildRubricEvaluatorMessages`, and `FillRubricEvaluatorTemplate` are removed; `BuildCriteriaPromptData`, `PromptData`, `RenderCriteriaText`, and `BuildSubjectMessage` replace them, and `RubricPromptService` gains `RenderCriteria` and `Preview`. Sixteen judge prompts ship, a default and one per core agent (Research Agent and its sub-agents, Sage, Query Builder, Query Strategist, ActionSmith, SkillSmith, Codesmith, Database Designer, Duplicate Resolution, Infographic), every core agent's rubric link names its own, and Sage gains an **Assistant reply** rubric and a Core agent rubrics test. The `llm-judge` oracle runs through the same prompts and accepts a `judgePrompt` config. Agent evaluation tests now propagate the agent link's evaluator configuration to implicit rubric oracles, conversational agent responses fall back to `Message` when `FinalPayload` is empty, and `TraceValidatorOracle` orders step records by `StepNumber` instead of `Sequence`.

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies
- Updated dependencies [49e0bd8]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [fe39606]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [b545842]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [e4654c8]
- Updated dependencies [e4654c8]
- Updated dependencies [ec97ad4]
- Updated dependencies [506f170]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/aiengine@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/generic-database-provider@6.2.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.3
  - @memberjunction/codegen-lib@6.2.0-edge.3
  - @memberjunction/testing-cli@6.2.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.3
  - @memberjunction/metadata-sync@6.2.0-edge.3
  - @memberjunction/open-app-engine@6.2.0-edge.3
  - @memberjunction/work-queue-core@6.2.0-edge.3
  - @memberjunction/work-queue-engine@6.2.0-edge.3
  - @memberjunction/ai-cli@6.2.0-edge.3
  - @memberjunction/db-auto-doc@6.2.0-edge.3
  - @memberjunction/query-gen@6.2.0-edge.3
  - @memberjunction/cli-core@6.2.0-edge.3
  - @memberjunction/sql-converter@6.2.0-edge.3
  - @memberjunction/config@6.2.0-edge.3
  - @memberjunction/dynamic-packages@6.2.0-edge.3
  - @memberjunction/installer@6.2.0-edge.3
  - @memberjunction/sqlglot-ts@6.2.0-edge.3
  - @memberjunction/standards@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

### Patch Changes

- ca98152: `mj agent init --skip-docker-check` now does what its description says: it skips the Docker availability probe and assumes Docker is running. It previously decided Docker was _unavailable_, so the stack was never started and the user was told to launch Docker Desktop — exactly the users who pass the flag (remote daemon, colima, Podman) got no environment. Pass `--no-start` to scaffold without starting the stack.
- 43c6e4c: `mj agent init` now pins the workspace it creates to the CLI's own release, and the workspace's container no longer reports success when provisioning fails.

  Previously the scaffolded `docker/Dockerfile` installed `@memberjunction/cli` unpinned — npm's `latest`, which can be a different major line — and the entrypoint ran `mj install --yes` with no tag, which takes the newest stable GitHub release. A workspace created by an edge CLI therefore ran a v5 CLI against a v6 install, and the entrypoint's `|| echo "Notice: … completed or skipped."` guards hid any failure that caused.
  - `mj agent init` writes `MJ_VERSION` to `.env`: its own version, read from its package.json (not `this.config.version`, which is the version of whatever package root oclif resolved). `docker-compose.yml` requires it, the Dockerfile installs `@memberjunction/cli@$MJ_VERSION`, and the entrypoint passes `--tag v$MJ_VERSION` to `mj install`.
  - The entrypoint no longer masks failures of `mj install`, `mj app install`, `mj sync push` (now `--ci`, so it cannot hang on an interactive prompt in a headless container) or `mj migrate`. Each provisioning step that must not run twice records its own completion on the workspace volume, so a failed step is retried on the next start without re-running the steps before it — previously a failure after `mj install` left `package.json` behind and every later start skipped the Open App install and metadata push entirely. Workspaces provisioned by the earlier script are treated as provisioned.

- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [8fd1c46]
- Updated dependencies [1580f34]
- Updated dependencies [21f9e15]
- Updated dependencies [4248fb3]
- Updated dependencies [01fafc6]
- Updated dependencies [0adaf76]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [662d68f]
- Updated dependencies [705ab4e]
- Updated dependencies [125f40a]
- Updated dependencies [d4e30c3]
- Updated dependencies [7e57b48]
- Updated dependencies [2ceedb4]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/aiengine@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/codegen-lib@6.2.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.2
  - @memberjunction/installer@6.2.0-edge.2
  - @memberjunction/open-app-engine@6.2.0-edge.2
  - @memberjunction/sql-converter@6.2.0-edge.2
  - @memberjunction/generic-database-provider@6.2.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.2
  - @memberjunction/metadata-sync@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/testing-cli@6.2.0-edge.2
  - @memberjunction/ai-cli@6.2.0-edge.2
  - @memberjunction/query-gen@6.2.0-edge.2
  - @memberjunction/db-auto-doc@6.2.0-edge.2
  - @memberjunction/cli-core@6.2.0-edge.2
  - @memberjunction/config@6.2.0-edge.2
  - @memberjunction/dynamic-packages@6.2.0-edge.2
  - @memberjunction/sqlglot-ts@6.2.0-edge.2
  - @memberjunction/standards@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [ddcd666]
- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [48f77ea]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [9b8a84e]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [0080f80]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [351ba9f]
  - @memberjunction/aiengine@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/standards@6.2.0-edge.1
  - @memberjunction/codegen-lib@6.2.0-edge.1
  - @memberjunction/ai-cli@6.2.0-edge.1
  - @memberjunction/config@6.2.0-edge.1
  - @memberjunction/db-auto-doc@6.2.0-edge.1
  - @memberjunction/dynamic-packages@6.2.0-edge.1
  - @memberjunction/generic-database-provider@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/installer@6.2.0-edge.1
  - @memberjunction/metadata-sync@6.2.0-edge.1
  - @memberjunction/open-app-engine@6.2.0-edge.1
  - @memberjunction/query-gen@6.2.0-edge.1
  - @memberjunction/sql-converter@6.2.0-edge.1
  - @memberjunction/sqlglot-ts@6.2.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.1
  - @memberjunction/testing-cli@6.2.0-edge.1
  - @memberjunction/cli-core@6.2.0-edge.1

## 6.2.0-edge.0

### Minor Changes

- 73fa918: Enhance agent-first tooling across MemberJunction with machine-readable diagnostics, hardened secret redaction, and native CLI execution trace auditing:
  - **Machine-Readable Diagnostics (`mj doctor --format json`)**: Added canonical format flag and `--scope [install|runtime|ai|metadata|agent]` filtering to `mj doctor`. When JSON format is requested, suppress all terminal formatting and output structured diagnostics adhering to the `Diagnostics.toJSON()` schema, exiting non-zero on failure.
  - **Diagnostic Codes & Subsystem Probes**: Added stable machine-readable check codes, scopes, contextual evidence, and actionable remediation descriptors. Added checks for `MJ_BASE_ENCRYPTION_KEY` and AI provider credentials (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`).
  - **Hardened Secret Redaction**: Extended credential pattern matching in `ReportGenerator` across sensitive environment variable names (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`, etc.) and high-entropy token shapes (`sk-...`, `Bearer ...`, `ghp_...`, JWTs) across file snapshots, markdown reports, and container service logs.
  - **Native CLI Trace Auditing**: Updated `citizen-builder/scripts/query-run-history.sh` to delegate to native `mj ai audit agent-run`, supporting `--format json`, step-by-step inspections, error audits, and agent name filtering.
  - **Citizen Agent Builder Documentation & Skills**: Detailed the complete 11-step agent engineering loop in `citizen-builder/AGENTS.md` and `README.md`, updated skill templates (`test-agent`, `package-agent`) to use native JSON auditing, and bundled updated template assets into `@memberjunction/cli`.

- d122a41: DOM-grounded selection and replay scripts for Computer Use tests.

  A Computer Use test currently pays full vision-model price on every run, re-deriving
  the same sequence of clicks against a build that changed nothing it touches. This makes
  the first passing run _compile_ a replay script that later runs _execute_ through the
  same browser adapter — no screenshots, no model calls — with the model returning only
  when replay stops working, which is exactly when a fresh derivation is worth paying for.

  **DOM selection.** Element grounding hands the model an indexed list of the page's
  interactive elements (role, accessible name, selector) so it acts by index instead of by
  coordinate; a recorded target is then the element the model actually chose rather than
  where its bounding box happened to be. `resolveActionLocator` narrows an ambiguous
  selector to a single locator before acting — preferring visible matches, then the
  smallest by area, which for a `:has-text()` ancestor chain is the element the model
  meant. A multi-match is a guaranteed strict-mode throw today (and worse than a lost
  click: the page does not change, so the loop detector ends the run as `LoopDetected`), so
  disambiguating cannot regress any action that currently works.

  **Replay.** Each step carries a multi-signal locator (selector primary; role + name as
  the heal fallback), a fail-fast precondition, and a postcondition that confirms the step
  advanced the page the way the recording did. Scripts are keyed by build hash, app
  version, and goal hash: an exact build match replays with no healing expected, any
  mismatch replays with healing, and a changed goal falls back to the model. Variable
  _values_ are never stored — recording tokenizes them to `%name%` and replay substitutes
  fresh values — so a script holds no credentials and stays valid when the values change.
  A replayed run is scored by deterministic goal postconditions distilled from the passing
  run, not by a model verdict, which is what keeps the tier free.

  **Storage.** Scripts live in the test row, at `Configuration.ReplayScript` on
  `MJ: Tests`. That column already exists, so there is **no migration** — this registers
  JSONType metadata on it (`ITestConfiguration`, alongside the ~20 JSONType columns already
  registered this way) and CodeGen emits a typed `ConfigurationObject` accessor. Reads are
  free because the TestingEngine already caches the entity. `ITestConfiguration` declares
  only framework-level properties over an index signature, so each driver's own
  configuration passes through untouched and a future framework option is an interface edit
  rather than a migration. The script shape necessarily exists twice — once as
  `ComputerUseTrace`, once as the JSONType, because CodeGen emits the definition into
  `core-entities`, which sits below the engine package. `__tests__/script-store.test-d.ts`
  holds the two field-for-field with vitest `expectTypeOf`, checked by tsc through
  `typecheck` in `vitest.config.ts` — the same idiom as the related-record-collection type
  tests in `core-entities`. The assertions were confirmed to fail on injected drift rather
  than assumed to work, since that precedent's own typecheck program was once empty and
  every assertion passing for free.

  **Fallback and review.** A diverged replay falls back to the model within the same
  attempt. The re-derived script does not take effect on its own: it lands in
  `PendingReplayScript` and replay keeps using the promoted `ReplayScript` until someone
  runs `mj test scripts`, sees what changed, and promotes it — so a UI change can never
  rewrite the suite unnoticed. The listing separates routine selector churn from a moved
  target, verb, or URL. A test's first script skips the gate, having no baseline to be
  diffed against. Until a pending script is promoted, the affected tests fall back on
  every run: they stay green and pay full model price, which is the cost of not letting
  the suite rewrite itself. The fallback restarts clean rather than inheriting
  the failed replay's memo, and a replay is never re-recorded (that would launder healed
  selectors into storage without re-deriving them). A test can refuse the pathway with
  `Configuration.AllowLLMFallback: false`, which makes a divergence the result instead —
  the right setting wherever a silent re-derivation would paper over the regression the
  test exists to catch. Defaults to `true`.

  Also adds `tier` and `ReplayTelemetry` (healed/diverged counts) to the testing-framework
  result types, so drift is visible per attempt and survives a green fallback. Design doc:
  `plans/regression-testing/dom-selection-and-replay-design.md`.

  **MetadataSync — JSON sub-property externalization.** `pull.externalizeFields` accepted
  entity fields only, so it could move a whole column into a side file but not a single
  property inside a JSON column. An entry may now be a dotted path (`Configuration.ReplayScript`),
  which externalizes that leaf and leaves an `@file:` reference in its place; push already
  resolves nested references, so there is no push-side change. A property the record does not
  carry is skipped entirely, and a whole-field config wins over its dotted paths. Pull's
  existing-file discovery moved to `lib/existing-record-files.ts`.

  **MJExplorer — a readiness beacon for automation.** The shell publishes `data-mj-ready="true"`
  on `<html>` when the active route's resource has finished loading, so a browser-driven suite
  can poll a fact instead of comparing screenshot hashes. The attribute is inert — nothing in
  the product reads it and no styling keys off it — and it is published from the `loading`
  accessor so all ~22 assignment sites stay correct.

  **Prompt model change.** The Computer Use controller and judge prompts in core `metadata/prompts`
  move from `Gemini 3.1 Flash-Lite` to `Gemini 3.6 Flash` and gain `Temperature`/`Seed` for
  determinism. This applies to every instance that syncs `metadata/`, not only the regression suite.

### Patch Changes

- 130a280: `mj agent init` scaffolds a workspace with a `.env` again. The bundled template under
  `src/init-templates/citizen-builder/` creates `.env` from its `.env.example`, but that file was
  caught by the repo's `.env.*` ignore rule (only the root `citizen-builder/.env.example` was
  whitelisted) — so it existed only where it was authored, and every clean checkout, CI included,
  scaffolded a workspace with no `.env`. The file is now tracked and whitelisted; the two
  `agent-init` tests that pinned this pass on a clean checkout.
- 8f23b23: Fix `mj app install` rejecting every first-party BizApp schema (#3302). The installer blocked any schema name starting with `__`, but MJ's own app convention is `__mj_<AppName>` — so installing `bizapps-common`, `-forms`, `-tasks`, `-caliber` or `-ats` required the hidden `--dangerously-ignore-dbl-underscore-schema-rule` flag. `__mj_<AppName>` is now the documented app namespace and installs with no flag; `__mj_UDT` joins the reserved set (MJ core owns it as the user-defined-table sandbox); reserved-name matching is now case-insensitive; and the schema name is validated before an app can adopt an already-existing schema, which previously bypassed the guard entirely.

  Opening `__mj_` made every first-party schema name reachable on the default install path, which put weight on the reserved set that it could not previously carry. The set now covers every schema the **database platform** owns, on both dialects: PostgreSQL's `public` and the whole `pg_` prefix (which also covers the per-session `pg_temp_N` / `pg_toast_temp_N` schemas an enumerated list cannot), and SQL Server's nine fixed database-role schemas (`db_owner`, `db_accessadmin`, `db_securityadmin`, `db_ddladmin`, `db_backupoperator`, `db_datareader`, `db_datawriter`, `db_denydatareader`, `db_denydatawriter`). Each of these exists in a stock database, which is exactly what made them dangerous: an app declaring one was never _creating_ a schema, it was **adopting** one on the default path with no flag — and `mj app remove` would then drop it. Verified against SQL Server 2022: all nine accept tables and all nine `DROP SCHEMA` cleanly. The reserved-name error now names the real owner ("reserved by the database platform" vs "by MemberJunction") rather than claiming MJ owns `dbo`.

  `mj app upgrade` now validates the schema name too. Validation previously lived only on the install path, so a v2 manifest could rename its schema to `public` or `db_owner` and the upgrade would run that version's migrations straight into it.

  Installing an app that adopts a schema another installed app already owns now emits a warning. Sharing remains supported and the install still succeeds, but the operator is told that `mj app remove` will from then on skip the schema and metadata cleanup for **both** apps, to avoid destroying the co-tenant's data.

  **Behaviour change for existing installs.** An app installed under a name that is reserved only as of this release — `public` on PostgreSQL, or a casing like `PUBLIC` / `Dbo` / `__mj_udt` that case-insensitive matching now catches — can no longer have its schema dropped, with or without any flag. `mj app remove` refuses, and the app lands in status `Error` while staying installed; reinstalling fails on the same name. This is deliberate (these are schemas MJ must never drop), and `mj app remove <app> --keep-data` is the way out: it unregisters the app and leaves the schema in place. An app installed under a different `__`-prefixed name outside the `__mj_<AppName>` namespace is not stuck the same way: re-running `mj app remove <app> --dangerously-ignore-dbl-underscore-schema-rule` — the same override its install needed — drops the schema.

  Deferred, tracked separately: an optional `coreSchemaName` on `ValidateSchemaNameOptions` so a non-default `MJCoreSchema` is reserved too (#4559), factoring the duplicated rollback drop-result block into a shared helper so the install-rollback path gains the same classified remedy text as remove (#4560), and a shared mock for the three orchestrator suites' identical `vi.mock` spread (#4561).

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [73fa918]
- Updated dependencies [ee5c033]
- Updated dependencies [ce55864]
- Updated dependencies [662d47e]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [3062639]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [8f23b23]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [ce55864]
- Updated dependencies [f48dffc]
- Updated dependencies [2771f01]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [58faa68]
- Updated dependencies [bfd67c6]
- Updated dependencies [e6c8f53]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [2cd8411]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [e9dbf77]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [2c590b0]
  - @memberjunction/aiengine@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/installer@6.2.0-edge.0
  - @memberjunction/codegen-lib@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/generic-database-provider@6.2.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.0
  - @memberjunction/db-auto-doc@6.2.0-edge.0
  - @memberjunction/testing-cli@6.2.0-edge.0
  - @memberjunction/metadata-sync@6.2.0-edge.0
  - @memberjunction/open-app-engine@6.2.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.2.0-edge.0
  - @memberjunction/sql-converter@6.2.0-edge.0
  - @memberjunction/ai-cli@6.2.0-edge.0
  - @memberjunction/query-gen@6.2.0-edge.0
  - @memberjunction/cli-core@6.2.0-edge.0
  - @memberjunction/config@6.2.0-edge.0
  - @memberjunction/dynamic-packages@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/sqlglot-ts@6.2.0-edge.0
  - @memberjunction/standards@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 076fa5d: Add a provider-neutral native tool-calling surface to `BaseLLM`, implement it in the Anthropic, OpenAI and Gemini drivers, give the prompt stack its own configuration bag, and gate the whole thing behind metadata in the prompt runner . MJ's LLM providers have described agent actions as prose in the system prompt and parsed a JSON envelope back; newer agentically-trained models increasingly fight that, and the prose action catalog is most of a 56–104KB Loop system prompt. This lands the plumbing, end to end and switched off. **Nothing in the tool-calling path changes behavior on merge.** The catalog now records which models and vendor servings _can_ do native tool calling — that is the audit this branch produced — but every one of them carries `LLM.DefaultToNativeToolCalling: false`, no prompt sets `LLM.UseNativeToolCalling`, and no MJ caller passes tools, so the gate resolves false on every existing path and each run takes exactly the code it takes today. Capability is a statement of fact and is safe to ship; policy is the switch, and it is off. The first behavior change is a deliberate one: flipping the policy on a specific model, and a caller that supplies tools.

  **Model selection does change on merge, and is not gated.** Query Builder and the Research Agent family (7 agents, 8 prompts) move from `Gemini 3.5 Flash` to `Gemini 3.8 Flash` — 16 `ModelID` changes across 8 prompt seed files. The Flash-Lite rows that outranked them are set `Status: "Inactive"` rather than deleted, because `mj sync push` never deletes; removing the rows from JSON would have left those agents on Flash-Lite in every existing database. Once this metadata is pushed, those eight prompts are served by a different model than they are today.

  `ChatParams` gains `tools` (declarations as JSON Schema — the one format all three vendors accept), `toolChoice` (`'auto' | 'none' | 'required' | { name }`) and `parallelToolCalls`. Responses normalize to `ChatCompletionMessage.toolCalls` with **parsed** arguments plus a `'tool_calls'` finish reason; a turn can carry text _and_ calls, because all three providers structurally allow it, and nothing may assume text exists on a tool-call turn. Multi-turn tool use round-trips through a new `tool` message role and `tool_result` content block, which reuse the existing content-block serialization so tool turns persist correctly in message logs. `BaseLLM.SupportsTools` declares whether a driver has the mapping (default `false`); a driver without it ignores declarations rather than failing.

  **Schema — a JSON bag at the prompt layers.** `AIPrompt.PromptConfiguration` and `AIPromptModel.PromptConfiguration` (`nvarchar(max) NULL`) mirror the model catalog's `ModelConfiguration` cascade, resolving prompt-model over prompt over catalog. This resolves the plan's open question in favour of a bag over bit columns: `AIPrompt` already carries fifty-odd columns, and a bag lets the shape keep adapting without a migration per knob — a knob graduates to a real column when it needs a foreign key or becomes a first-class platform concept. It is named `PromptConfiguration` rather than `Configuration` because `AIPromptModel.ConfigurationID` already makes CodeGen emit a `Configuration` display column in the base view, which a same-named base column would collide with.

  **One source of truth for the modality sections.** `metadata/entities/JSONType-interfaces/IAIConfiguration.ts` now defines `LLMConfigurationSettings`, `RealtimeConfigurationSettings`, `VisionConfigurationSettings` and `AudioConfigurationSettings` once, plus one outer type per column (`IAIModelConfiguration`, `IAIPromptConfiguration`, `IAIPromptModelConfiguration`); all five `EntityField` rows point at that single file. It has to be one file because `JSONTypeDefinition` is stored verbatim and emitted inline per entity — a definition cannot import a sibling. The package-side mirror in `@memberjunction/ai` matches, keeping `AIModelConfiguration` and the existing resolver exports intact (the old section names remain as deprecated aliases). Two typed flags join the `LLM` section: `SupportsNativeToolCalling` (capability — a hard gate) and `DefaultToNativeToolCalling` (policy), joined at the prompt layers by `UseNativeToolCalling` (preference). All are tri-state — absent means _inherit_, distinct from an explicit `false` that overrides a lower layer.

  **Guard.** An assistant turn must carry `toolCalls` for the `tool_result` answering it to be valid; forgetting to copy them is the easy mistake, and Anthropic rejects it with an error naming only an opaque id. `validateToolConversation` now catches orphaned results at the MJ boundary with a message that says what to fix, run from `BaseLLM.ChatCompletion` for tool-capable drivers.

  **Shared conformance suite.** `RunLLMToolCallingConformanceSuite` in `@memberjunction/unit-testing` asserts the provider-independent half of the contract — capability declaration, parsed arguments, the `'tool_calls'` finish reason, text-and-calls coexistence, a text-free call counting as success, the streaming downgrade, and the orphan guard — and is adopted by all three tool-capable drivers. It is a separate entry point from the streaming/cancellation suite so a driver can conform on tools without first scripting a mock for every streaming path. Provider-specific request mapping stays in each driver's own tests.

  Per-provider notes. Anthropic coalesces consecutive tool turns into the single user turn its API requires, so parallel-call results are not orphaned by the role-alternation filler, and drops the empty text block a tool-only turn would otherwise send. OpenAI expands one tool turn into its per-result `tool` messages and surfaces a call whose arguments are malformed JSON rather than dropping it — the agent loop must be able to see a bad call, not silently nothing. Gemini's "no output received from model" guard now accepts a tool call as output; without that, every clean text-free tool call would have been reported as a failed generation. Drivers extending `OpenAILLM` inherit the mapping (OpenRouter, xAI, Zhipu, MiniMax, LlamaCpp); `ai-inception` overrides `SupportsTools` back to false, since Mercury Edit is a next-edit-prediction model on a custom endpoint that takes no `tools` parameter.

  Native tool calling is non-streaming: when a caller requests streaming with tools declared, `BaseLLM` takes the non-streaming path and records `streamingSuppressedForTools` on the result, mirroring the existing streaming-unsupported fallback.

  `ai-cerebras` and `ai-lmstudio` pass MJ roles straight to SDKs that accept only system/user/assistant; both now narrow through the new `toClassicChatMessageRole` helper, which maps `tool` to `user` — the role a tool result reads as to a provider with no tool support.

  **Gating (layer 3).** `AIPromptRunner` is the only layer that reads metadata to decide whether tools go out. The decision itself is a pure function, `ResolveNativeToolCalling`, so the design's truth table is asserted directly rather than through the runner. It resolves inside `executeModel` — per model call, not once per run — because failover can move a run to a (model, vendor) whose capability differs, and the failover loop already threads each candidate's own `AIPromptModel` row so a candidate with no such row contributes no override. Callers supply tools through new `AIPromptParams.tools` / `toolChoice` / `parallelToolCalls`; the runner never invents them. The gate is wrapped so that any failure to resolve configuration degrades to the envelope path — an opt-in enhancement must never fail a run that would otherwise succeed.

  **Instrumentation and fallback (layer 4).** New `AIPromptRun.ToolCallingMode` column (`'Native' | 'Envelope' | 'NativeFallback'`, CHECK-constrained) records which path each run took, so the envelope-vs-native comparison is queryable from run history. It is a column rather than a bag key precisely because its purpose is to be filtered and grouped across many runs. When a native call fails in a _tools-specific_ way — the provider rejecting the declarations, an unusable tool call, a tool-related discarded turn — the runner retries once with tools stripped and records `NativeFallback`. That classification is deliberately narrow and biased toward missing a tool failure rather than catching an unrelated one: a rate limit or context-length error must reach the existing retry/failover logic unchanged. The retry shares the original call's timeout budget rather than silently doubling the caller's timeout.

  **Provider probe.** `integration-test-suite/rigs/native-tool-matrix.ts` sweeps each tool-capable driver directly against live providers across {no tools | auto | none | required | named} × {responseFormat Any | JSON} × an optional thinking axis, recording call well-formedness, parallel count, text/call coexistence, envelope compliance, forcing adherence, finish reason and prompt tokens. It answers the plan's §5.6 and §9.3 open questions with data rather than inference, and it is deliberately not a test: it reports rates, asserts nothing, is dry-run by default, and `mj test` never dispatches it. The evaluators live apart from the runner in `src/native-tool-matrix/` as framework-free pure functions with 37 unit tests, so the measuring instrument is verified on every PR without spending a token. The first sweep against Google found: forcing semantics are 100% honored; **forced tool choice combined with JSON mode is a hard 400 on every current Gemini model**, not just 2.x as the audit had it, which constrains the per-step forcing policy; and Gemini 3.7 Flash under JSON mode answers a tool question natively while ignoring the requested envelope entirely — the malformed-response mechanism reproduced in three calls at the driver layer. It also confirms two PR 2 decisions were load-bearing: text NEVER accompanied a tool call on Google (so the "no text on a tool-call turn" rule is the only case there), and the extended Gemini empty-output guard would otherwise have failed every successful tool call in the sweep.

  **Prompt-exemplar audit (plan open question §9.4).** Every JSON exemplar in `metadata/prompts/` — the shapes agent prompts show models and the `OutputExample` values injected into them — was checked against `LoopAgentResponse`, the validator, and the dispatcher. 20 defects across 8 files, **13 of which made a forced retry the guaranteed outcome of following the prompt**: `message` nested inside `nextStep` on a Chat step (it is top-level; the runtime retries without it) across seven research-agent exemplars, `"type": "Action"` with `action: {name, input}` across six Codesmith exemplars — one labelled "✅ CORRECT Response" — a lowercase `"chat"` the validator accepts case-insensitively and the dispatcher then cannot switch on, and `nextStep: {type: "Success"}` beside `taskComplete: true`. Separately, `database-schema-designer.example.json` had four trailing commas and did not parse: since `AIPromptRunner` parses `OutputExample` as a validation schema and that prompt is `ValidationBehavior: 'Strict'`, **every run of `Database Schema Designer - Main Prompt` failed validation regardless of what the model produced**. Also fixed: raw newlines inside a JSON string, a `//` comment inside an exemplar, bare `...` array placeholders, and invented keys that were silently dropped (`subAgent.payload`, `suggestedResponses`, and Codesmith's `finalCode`/`result`/`iterations`, now written through `payloadChangeRequest` under the names its own `FinalPayloadValidation` requires).

  To stop the class from returning, `LOOP_NEXT_STEP_TYPES` is now exported from `loop-agent-response-type.ts` with two-way compile-time checks against the interface union (a plain `readonly T[]` annotation accepts a subset, so it catches an invented value but not a forgotten one — both directions are asserted), `LoopAgentType.isValidLoopResponse` derives its accept-list from it instead of restating it, and `ai-agents` gains `loop-exemplar-conformance.test.ts`, which brace-matches every shipped exemplar out of `metadata/prompts/` — blockquotes stripped, so quoted and nested-fence exemplars are covered — and fails per offending exemplar. Full findings: prompt-exemplar audit.

  **Two repairs found while building the above.** `integration-test-suite/rigs/lib/harness.ts` re-exported `createRunQueryFixtures` / `teardownRunQueryFixtures`, which had moved into this package's own `runquery-cache` checks. A named re-export of a binding the source module does not provide is an ESM _link-time_ error, so it did not fail where it was written — it took down **all six rigs** that import the shim, before a line of their own code ran, and `tsc` never saw it because `rigs/` sits outside the package's tsconfig `include`. No rig ever used either symbol; removing the two lines revives every rig (verified by linking all sixteen). `src/__tests__/rig-harness-shim.test.ts` guards it by checking each forwarded name against the package's real exports — note that merely importing the shim under vitest does **not** reproduce the failure, because Vite transforms rather than links, so the name check is the part that bites.

  The matrix rig also now proves a credential before spending a sweep on it. A revoked key previously produced one identical 401 per cell — 186 across the two Claude rows — burying the real findings and reporting models as 100%-failed that were never actually asked anything; it now costs one eight-token preflight call per model, plus a mid-sweep abort after three consecutive auth failures, and the run ends by naming every unmeasured model so a partial scorecard cannot pass for a complete one. The classifier (`src/native-tool-matrix/credentials.ts`) is deliberately conservative — a rate limit, quota, unknown model or 5xx is not an auth failure, since a false positive discards a model that would have produced data — and is unit-tested against all three providers' verbatim rejection messages and against near-misses like a token count containing "1401".

  **The Action→tool mapping, measured before the framework implements it — and corrected.** The matrix grew a second scenario family that builds tools from **real `ActionParam` rows** (snapshotted into a fixture so the probe stays database-free) using a faithful restatement of the Action→`ChatTool` table, then asked providers what they make of it. Two results. First, the `Scalar` → `{type: ["string","number","boolean"]}` union type — which appears to contradict §8.2's own "stay inside the cross-provider common subset" rule, since OpenAPI has no union type — measured clean: identical error counts to a conservative `{type:"string"}` arm across 192 calls, and 6/6 tool selection among three real MJ Actions. It stands as written. Second, and less comfortably, `ValueType: 'Other'` → `{type:"object"}` does **not** hold. `Run Ad-hoc Query.Query` is `Other` but carries a SQL string, and typing it as an object makes models emit `Query: {}` — a well-formed, dispatchable, useless call that no well-formedness oracle would catch. Usable arguments: **60% as specified, 100% mapped to `{type:"string"}`** on identical prompts. The mapping has been corrected (`Other`/`MediaOutput` → string; `Simple Object`/`BaseEntity Sub-Class` stay object), its "exact parity with the prose catalog" claim retracted, and the `ValueSchema`-on-`ActionParam` question reopened — the baseline turns out to recover that case only by _guessing_ a type, which is precisely what `ValueSchema` would make unnecessary. The mapping ships here as a tested rig-side module, not as the framework's generator; `observedArguments` was added to the observation record because a failed matcher says fidelity was lost while only the payload says how.

  **The baseline eval harness.** The harness that has to exist _before_ the feature can be measured now exists.

  `trace-validate-sub-agents` (**T1**) is implemented and registered. It was referenced by shipped metadata that never had an implementation: both stock research-agent tests weight it at 0.25 and 0.3, the engine logged `Oracle not found`, and that fraction of each test's score silently vanished while the tests reported green on the rest. It walks the run tree through the **Sub-Agent step's `TargetLogID`** rather than `AIAgentRun.ParentRunID` — the generated ORM is explicit that ParentRunID "records parentage but is not a link the tree traverses" — recursing so a required agent two levels down still counts, and gives partial credit across the `requiredAgents` / `forbiddenAgents` / `minIterations` checks a test configures.

  `PromptEvalDriver` + the `Prompt Eval` test type (**T2**) evaluate ONE model decision from frozen mid-loop state. No action executes: the runner returns the reply and deterministic oracles read it. It is separate from `AgentEvalDriver` because a loop confounds the measurement — a run that recovered on iteration three answers a different question than "does this model, in this state, choose action B". Three easily-missed execution details are handled explicitly: an explicit `contextUser` (#3251), `AIEngine.Config()` before the first run, and `WaitForPendingPromptRunSaves()` before any oracle reads a prompt run back.

  `agent-decision-match` and `response-well-formed` (**T3**) are the decision oracles. The first reads a decision off **whichever channel the model used** — envelope `nextStep.actions[]` or native `ChatToolCall[]` — and scores it against an encoding-independent expectation, which is what makes a baseline cell and a native cell comparable on an identical corpus case. Its details carry the components apart (decision kind / action accuracy / param fidelity / per-matcher outcomes) so §6.1's metrics aggregate out of stored `ResultDetails` without re-running a single model call. The second measures the malformed class on its own, because "malformed rate fell" and "decision accuracy rose" are different claims.

  The corpus (**T4**) ships as golden files under `metadata-optional/prompt-eval-corpus/` with a validating loader, eight starter cases spanning the plan's categories against real shipped agents, and a generator that expands corpus × matrix into `MJ: Tests` records with stable per-cell IDs (so regeneration updates rather than orphans, and `mj test history` survives) plus an estimated-token manifest per run. Verified end to end: 8 cases generate, push, and validate through the real `mj test` pipeline against the registered driver.

  Everything scoring-related lives in `Engine/src/eval/` as **framework-free pure functions** per test plan §2.1 — no import from the testing engine anywhere in that directory — so the same logic runs behind the `IOracle` wrappers today and would run unchanged under the documented bespoke-runner fallback. 45 unit tests pin the instrument, including the rule that a corpus expectation may never name `nextStep` or `toolCalls`.

  **Corpus and harness verification.** The corpus is 57 golden cases spanning every category the test plan's §4.3 table names, written against the real shipped agents and their actual action names: first-step selection, mid-loop params, error recovery, disambiguation across Sage's 26-action catalog, parallel fan-out, sub-agent dispatch through Marketing's five specialists, terminal synthesis, clarify, payload change, forced control flow at the iteration ceiling, and six adversarial cases that specifically detect the malformed shapes MJ's own exemplars taught before the audit.

  A pinned matrix (`matrix/envelope-baseline.json`) fixes the (model, vendor) pairs by catalog ID rather than by name, so a rerun months later addresses the same rows; expanding corpus × matrix yields **399 test records, all validating through `mj test`**.

  `prompt-eval-harness` (IT87) verifies the instrument in the deterministic tier, for zero tokens: every case names capabilities that actually exist (PE1 — which caught two unsatisfiable cases the moment it was written), the generated records have not drifted from the golden files AND cover the pinned matrix in full (PE2 — which caught real drift on its first real run, and whose matrix half exists because a suite generated against the wrong matrix passes every other check while measuring the wrong models under the right name), every expectation is decidable (PE3), a scripted correct reply scores correct through the **real `AIPromptRunner`** with `TestLLM` registered over the driver classes (PE4), five distinct malformed shapes are provably caught (PE5), and a wrong-but-well-formed reply separates decision accuracy from malformed rate (PE6). PE5 is the load-bearing negative: a harness that cannot fail on demand makes every rate it reports a fiction.

  One evaluator gap closed along the way: an undispatchable `nextStep.type` — `'Success'`, or a lower-cased `'chat'` — previously scored as well-formed even though the runtime rejects it into a forced Retry. `evaluateWellFormed` now checks the raw step type against `LOOP_NEXT_STEP_TYPES`, derived from the agent framework rather than restated.

  The deterministic tier is 65/71 with the new bundle in it, 558 oracle results, zero failures.

  **The cost manifest is measured, not guessed.** It originally priced a run at a flat 12,000 tokens of composed prompt per call. Measuring the real templates showed that to be **38% low** — the Loop agent-type system prompt _alone_ is ~12,700 tokens (50KB, consistent with the issue's 56–104KB claim) before any agent's own prompt or its action catalog. Per-agent sizes now range 12.7k (an agent with no actions) to 33k (Report Writer), and the generator reads them from a committed `matrix/prompt-size-baseline.json` regenerated by `rigs/measure-prompt-sizes.cjs`. A full baseline run at N=20 is **~158M prompt tokens, not ~96M** — and that still reads low, since it is chars/4 over raw metadata rather than the rendered catalog. A cost manifest wrong by 64% is worse than none, because it gets believed.

  **The matrix is pinned to the deployed configuration, at N=3, for ~$11.** Two problems with the first pinning, both caught by asking what it would cost. First, it pinned one model per generation per developer — right for the provider probe, wrong for a baseline whose stated job is _"the quantified current-state of the framework"_: only 2 of 15 corpus agents had even one of those models in their real configuration, so it would have measured models nobody deploys. The cells are now the (model, vendor) pairs the agents actually run on, ranked by adoption, led by **GPT-OSS-120B on Cerebras — which all 15 corpus agents list**.

  Second, N=20 was over-specified. The plan justifies it from an experiment that ran 40 repetitions of _one_ prompt, where repetition was the only source of variation; here the corpus is the variation, and 57 cases × N=3 gives 171 observations per cell — well past what a two-proportion test on the aggregate needs. Escalating to N=20 belongs on the (case, cell) pairs that come back non-unanimous, which is the only place more repetition resolves anything.

  GPT 5.5 / 5.5 Instant are excluded on cost: at \$5/\$30 per 1M they were \$121 of a \$196 run, two thirds of the bill for one sixth of the cells. Aggregator pairs (Vertex, Bedrock, OpenRouter, Azure) are deferred to a run where vendor divergence is the thing being measured.

  The manifest now prices in **dollars per cell**, reading `AIModelCost` at pin time so the estimate works offline — a token count nobody can convert is a cost control nobody uses. The full baseline: **285 cells, ~$11.36**, down from $196.

  **A finding that outlives the baseline:** `CerebrasLLM` and `GroqLLM` extend `BaseLLM` directly rather than `OpenAILLM`, so `SupportsTools` is `false` on both. GPT-OSS-120B — the single most-deployed model across the corpus agents — **cannot do native tool calling in MJ today at all**; the gate would resolve `Envelope` whatever metadata is set. Irrelevant to an envelope-only baseline, but it means the primary deployed configuration is not reachable without driver work on those two providers.

  **Native tool calling on Cerebras and Groq — the deployed workhorse.** `CerebrasLLM` and `GroqLLM` extend `BaseLLM` directly rather than `OpenAILLM`, so unlike OpenRouter/xAI/Zhipu/MiniMax/LlamaCpp they inherited nothing and reported `SupportsTools: false`. That mattered more than the provider count suggests: **GPT-OSS-120B on Cerebras is the single most-deployed model across MJ's shipped agents** (all 15 in the eval corpus list it; Groq is second at 11), so the one configuration the feature most needed to reach was the one it could not — the capability gate resolved to the envelope no matter what metadata said.

  Rather than write the mapping a third and fourth time, it now lives once in `@memberjunction/ai` as `openAICompatibleTools.ts`, and **OpenAI delegates to it too**. That format is the de-facto standard — Groq, Cerebras, Fireworks, xAI, Together, LM Studio, DeepSeek, Moonshot, Z.AI, MiniMax and OpenRouter all speak it — and the mapping has three details that are easy to get quietly wrong: arguments cross the wire as a JSON **string**; one MJ tool turn expands into **N** provider `tool` messages; and a call with malformed arguments must be **surfaced**, because an agent loop that sees nothing cannot tell "said nothing" from "said something broken". Four copies of that would drift. The wire types carry an open index signature deliberately — several provider SDKs declare their own with one, and a closed type is not assignable to an open one.

  Two provider-specific facts are encoded rather than assumed. **Groq does not support parallel tool calls on the gpt-oss family** — precisely what MJ deploys most — so `parallel_tool_calls` is forwarded only when a caller sets it explicitly, never inferred. **Cerebras can emit a call to a tool that was never declared**; the shared extractor surfaces it rather than dropping it, so the agent loop can reject it by name instead of receiving silence.

  One latent bug fixed on the way: Groq's converter appended a dummy `"OK"` user message whenever the last turn was not from a user. After tool results that would have separated them from the assistant call they answer — the same hazard as the Anthropic alternation filler — so the filler now skips a turn ending in tool results. Its multimodal branch also cast the role through with `as`, which would have sent a raw `tool` role the API rejects; it narrows through `toClassicChatMessageRole` now.

  Both drivers adopt `RunLLMToolCallingConformanceSuite`, and their `@memberjunction/ai` test mocks import the real mapping by path rather than re-mocking it — a mocked copy would be exactly the second implementation the shared module exists to prevent.

  **Reachable, not enabled.** This makes the deployed configuration _reachable_; whether anything uses it is the policy flag's business, and that ships off (see the capability audit below).

  **`reasoning_effort` gained the two levels it was missing.** `OpenAILLM.getReasoningLevel` accepted `low`/`medium`/`high` or a number and threw on anything else, so OpenAI's `xhigh` and `none` were unreachable through MJ — verified against the live API, whose own rejection message enumerates `none, low, medium, high, xhigh`. Both are now accepted **by name only**: MJ's numeric 1-100 scale is a cross-provider convention whose three bands are replicated in the Groq and Cerebras drivers, so re-banding it to make room would silently reclassify every documented `effortLevel: 85` and mean something different per provider. `AIPromptParams.effortLevel` widens to `number | string` to carry a named level (`.toString()` on the runner's path already handled both); `AIPromptRun.EffortLevel` is a numeric column with a 1-100 CHECK, so a named level is deliberately not persisted there. The GPT-OSS path writes `Reasoning: <level>` into the system prompt rather than sending an API field, and harmony defines only three levels, so it clamps `xhigh`→`high` and `none`→`low`.

  **The hybrid agent loop, opt-in and inert.** Actions are now declarable as native tools and a tool call _is_ an Actions step. `buildActionToolSet` (§8.2) maps `ActionParam` metadata onto JSON Schema using the two mappings measurement settled — `Scalar` keeps the union type, and every opaque `ValueType` becomes `string` rather than `object`, which took usable arguments from 60% to 100% on `Run Ad-hoc Query.Query`. Only `Input`/`Both` params are declared, and a post-sanitization tool-name collision is a hard error at build time, because two Actions sharing one tool name would dispatch whichever registered last — a routing bug that presents as a model error. `LoopAgentType` checks native tool calls **before** the envelope (§8.1): Measurement showed that a model given tools answers through them and stops emitting the envelope entirely on some providers, so the two cannot be asked for in one turn. A call naming an undeclared tool is a Retry naming it, never a silent drop — Cerebras does this at roughly one forced call in six. The loop template drops its action catalog and the `'Actions'` step type under `_NATIVE_TOOL_CALLING` (§8.4), which is where the 56–104KB prompt reduction comes from; the flag is set from the gate's **real** decision before rendering, not from the caller's intent, so a prompt can never suppress its catalog while the model receives no tools. `AIAgentRunStep` gains `ToolCallingMode` and `NativeToolCallCount` (§8.5) so a comparison groups by its independent variable instead of reconstructing it through a lossy join.

  **The capability audit, and the policy that ships off.** `metadata/ai-models/.ai-models.json` now carries `ModelConfiguration.LLM` on **139 model rows** — `SupportsNativeToolCalling: true`, plus `NativeControlFlow: 'implicit'` and `NativeToolResults: true` describing which protocol that model can hold — and **83 vendor-level rows** that override it to `false` for a serving path verified not to accept tools. Those three are statements of fact about a model, and the gate treats capability as a hard gate that no policy can override, so recording them turns nothing on. Every one of the 139 also carries `DefaultToNativeToolCalling: false`: written explicitly rather than omitted, because "we know this model can, and we are choosing not to yet" is the thing a reader needs to see, and flipping it later is then a one-word edit per row rather than a new key. No prompt carries a `UseNativeToolCalling` preference. That is the measurement's own recommendation applied as written: revert the preference, keep the capability flags.

  `BaseAgentType.SupportsNativeToolCalls` (false; `true` on `LoopAgentType`, inherited by Harness) gates whether `BaseAgent` declares an agent's Actions as tools at all — without it a catalog default would have offered tools to the four Flow agents with Actions, whose type cannot read a call back and would have turned every such reply into a Retry.

  A full-corpus comparison then ran both arms — four times at N=3, 1,026 observations each, no observations lost — and returned **NO-GO on all three providers on every run**. The decomposition (results §9) is the useful part. Native tool calling delivers exactly the gain it should: given that an action is the right answer, GPT 5.6-luna acts 76% of the time through the envelope and 96% with tools declared, and every native turn that picks the right tool fills it correctly. That gain is then spent, almost to the turn, on two losses. Tool _selection_ got worse — the same confusion pairs as the envelope, confused more — and richer declarations fixed it only in compact form (outputs and result codes as names, +6 to +11pp on two models) while full-detail prose reversed the gain and cost the smallest model ~700 tokens a call. And models call a tool on 5–20% of turns whose right answer is chat, completion or delegation; that number did not move across four runs and two interventions, is concentrated in five specific corpus cases, and is the blocker. **The prompt-size premise did not hold** on any run: tokens fell on one model and rose on the other two. The single largest source of "wrong tool" in every arm is the action catalog itself — `Search Query Catalog`'s description prescribes search-before-SQL and the corpus expects direct SQL — which is a product question, not a model one. The recommendation on the record is to revert the prompt-level `UseNativeToolCalling` before merge and keep the capability flags, which change nothing on their own.

  **Tool declarations now carry what the prose catalog carries.** `buildToolFromAction` folds output params and result codes into the description, restoring the rule the file already stated (never less informative than the prose). The description ceiling is 1,024 characters as a _measured operating point_ — no provider enforces a limit anywhere near it (all three accepted 8,000 on a live probe), but the compact form measured better than full detail and the code comment says so. `resolveToolChoiceForTurn` forces `'none'` on the last permitted iteration, where a tool call would be executed and discarded; that is correct and unit-tested, and could not affect the single-decision corpus.

  **Six defects the measurement surfaced, all fixed here.** A tool-call-only turn carries no text, and the runner scored that as `No output received from model` — a warning on every native turn, and under `ValidationBehavior: 'Strict'` a retry that could never succeed; tool calls now count as output. The Layer-4 fallback only inspected a _returned_ failed result, but OpenAI's SDK _raises_ its 400, so a tools rejection bypassed the strip-and-retry entirely and hard-failed the run; both shapes now take the same one-shot retry. OpenAI additionally rejects tools alongside `reasoning_effort` on `/v1/chat/completions`, so **native tool calling and reasoning are mutually exclusive on OpenAI until the driver speaks the Responses API** — the earlier probe missed this by testing a non-reasoning model. `CerebrasLLM` drops `response_format` when a request declares tools, which Cerebras rejects outright. On the harness side, `PromptEvalConfig` gained the `toolCallingMode` axis it was always documented to have (an `envelope` cell withholds the declarations the composer attached, which is the gate's `toolsProvided` term and the only difference between the arms); the decision normalizer maps sanitized tool names back to Action names through the framework's own binding table, without which a corpus expectation written as `Execute Code` scores a correct `execute_code` call as the wrong action; and pinned matrix cells now decline vendor failover, after a first attempt lost 42% of its observations to rows that had quietly failed over to a different vendor and were recorded under the pinned one's label.

  `FailoverConfiguration` is now exported from `@memberjunction/ai-prompts` — it is the return type of `getFailoverConfiguration`, a `protected` method documented as an override point, which a subclass outside the package could not name.

  **Implicit control flow (opt-in, and off).** Under `LLM.NativeControlFlow: 'implicit'` the loop stops splitting its turn between two channels: sub-agents are declared as `delegate_to_<name>` tools, `payload_change_request` and `ask_user` join them, a tool call continues the loop, and **plain text with no call ends the turn as task completion**. The Loop agent-type template renders that protocol instead of the `'Actions'`/`'Sub-Agent'`/`'Chat'` step types, which is the rest of the prompt reduction the hybrid could not reach — the hybrid still had to describe the envelope because completion lived there. `ToolCallingMode` gains `'NativeImplicit'` so the two native protocols are distinguishable in run history rather than both reading as `Native`.

  **Tool results as tool turns.** When the catalog says `LLM.NativeToolResults`, a step's action results go back as native `tool` turns answering the assistant's call turn, instead of the markdown "Action results:" user message. `AIAgentRunStep.NativeToolResultsSent` records which encoding a step used, so the scorecard can tell them apart without reconstructing them from `AIPromptRun.Messages`. The two encodings are one function apart: `EncodeToolTurnsAsText` in `@memberjunction/ai` converts native tool turns back to the markdown form, and both the envelope fallback retry and the eval harness's history builder now call it rather than carrying their own copy — the fallback previously stripped the _declarations_ while leaving native `tool` turns in the history, which is a shape no envelope-path provider accepts.

  **Declaration control, per agent and per action.** `AIAgent.DeclareActionsAsNativeTools` and `AIAgentAction.DeclareAsNativeTool` (both `BIT NOT NULL DEFAULT 1`) decide whether an agent's Actions are _supplied_ as tools, independent of whether the gate would use them. Measurement found this was the missing switch: the Research Agent's prompt says it never does work itself, yet declaring its one action made GPT 5.6-luna use it on 7 of 9 turns against 0 of 9 on the envelope. Declaration turns a dormant capability into an active one and no prompt text can undo it, because the prompt already says never. `metadata/agents/.research-agent.json` sets the agent-level flag to `false` for exactly that reason. `AIAgentRunStep.NativeDualChannel` counts the other half of the same finding: turns that carried a tool call _and_ a complete Loop envelope, where the loop takes the call and discards the envelope silently.

  **Provider repairs found by running it.** Gemini rejects a request whose `contents` do not begin with a user turn, and a Skip-style caller that puts everything in the system instruction sends none — every such run died on a 400 naming `function call turn comes immediately after a user turn`. `geminiMessageSpacing` now prepends a minimal user turn when the first turn is the model's. Anthropic gained a `thinking-config` module so a thinking request and tool declarations no longer contradict each other in the mapping.

  **One step-save defect.** `AIAgentRunStep.StepName` is 255 characters and the loop writes a failure message into it; a 327-character provider error therefore failed the step save, and the run reported "2 step record save(s) failed" while hiding the actual error. `BaseAgent.fitStepName` truncates to the column's declared `MaxLength` read off the entity, so the row saves and the message is still readable.

  **Two toolchain repairs, unrelated to the feature but on its path.** `mj dev workspace` generated a root manifest with a `pnpm` block that pnpm 10.33 ignores — settings have to live in `pnpm-workspace.yaml` — and could not express a consumer-scoped override, so a member repo's own copy of a package lost to another member's `workspace:*`. The generator now emits its settings into the workspace file, pins patched packages to their patch version, and resolves duplicate providers with `parent>child` selectors pointing at the owning member. It also relaxes `strict-peer-dependencies` from `true` to `false` in the process: a mixed workspace resolving published `@mj-biz-apps/*` against linked MJ source now reports its peer gaps and completes, where it previously failed the install on peers no member can fix. Separately, `mj app install` resolved hook modules from the repo root only, which fails whenever the app's packages live in an installed tree or a dev-workspace parent; `ResolveHookModule` now walks the installed app packages, the server/client workspaces and the repo root, and names every base it tried when it fails.

  **Schema ships as one migration.** The seven migrations this work accumulated are consolidated into `V202609122036__v6.1.x__Native_Tool_Calling.sql` — hand-written DDL for all four groups above, then the CodeGen fold, generated from a from-scratch database so the tail reflects `next`'s schema rather than overwriting the procs `next`'s own migrations regenerate. The PostgreSQL counterpart is deferred to the release build, per `migrations/CLAUDE.md`.

### Patch Changes

- cffd286: Fix five gaps in the agent-first CLI work, found in review.

  **`-f` works again on `mj test *`.** Widening `--format` to the canonical vocabulary had
  swapped in a flag with no short form, so `mj test run -f json` — and the same on `list`,
  `history`, `compare`, `validate`, `suite`, and `regression compare` — started failing with
  "Nonexistent flag". Widening the accepted _values_ must not narrow the accepted
  _spellings_; `-f` is restored on all seven. The `mj ai` family deliberately keeps no `-f`:
  `--format` is new there, and `mj ai audit agent-run` already spends `-f` on `--file`.

  **`mj ai agents run --chat` no longer hangs when spawned.** It went straight into an stdin
  REPL without passing through the interactivity guard. It now refuses up front — before
  loading the AI services — and points at `--prompt`, which does work headlessly.

  **`mj install` fails before it writes anything.** The guard lived in the prompt handler, so
  a non-interactive install got as far as scaffolding files and only then hit the version
  picker it could not answer. A preflight check now refuses at the start, leaving the target
  directory untouched. Relatedly, the CLI no longer registers its interactive prompt bridge
  under `--yes`: it was racing the engine's own auto-resolver safety net and could turn a
  working headless install into an exit(1).

  **Machine output stays machine-readable.** `mj ai actions run --dry-run` printed coloured
  prose regardless of `--format`, and an empty `mj ai agents list` / `actions list` returned
  the sentence "No agents found." even under `--format=json`, which no JSON parser accepts.
  The dry run now renders through the resolved formatter, and an empty list is `[]` in json
  mode while keeping the readable sentence for humans.

  **`mj sync file-reset` validates before it connects.** It opened a database connection and
  loaded the sync engine before checking whether `--sections` or `--all` was supplied, so a
  run missing them paid for a full connection just to be told which flag to pass. All input
  resolution now happens first.

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- d1d74c2: Open App CodeGen writes `CodeGen_Run_*.sql` (EntityField INSERTs) to the app's `migrations/codegen` when cwd has `mj-app.json`. Running from the MJ repo with `includeSchemas` set to an app schema fails instead of dumping metadata SQL into `MJ/migrations/v*`. If SQLOutput is enabled but no log file is open, metadata SQL is not applied. `--sql-output-dir` overrides the folder.
- 698aeaf: A statement the converter could not parse now fails the run.

  Two rules write a marker comment into their own output at the point where they knowingly could not produce SQL — `DeclareDmlBlockRule` emits `-- Could not parse: …` and `BatchConverter` emits `-- ERROR converting batch …` — and then return normally. On the legacy `migrate convert` path the batch was therefore counted as `Converted`, so a file that PostgreSQL rejects was reported as `Files: 1 (1 OK, 0 errors)` and the command exited 0. The unusable `.pg.sql` was then committed like any other.

  The markers now live in one place (`CONVERSION_GAP_MARKERS`), the assembled output is scanned for exactly those strings, and matches are counted as `Gaps`. Adding a marker to that list is all a new rule needs to have its gaps reported — an emitter and the scan cannot drift apart, which is the failure mode that made this invisible in the first place.

  `Gaps` is deliberately distinct from `Errors`: an error is a throw the converter CAUGHT and already counted as a failure, while a gap is output it knowingly could not produce, where the rule returned normally and nothing downstream ever learned the file was unusable. An errored batch leaves a marker too, so it is counted in both channels — the scan reports what is actually in the file.

  `decideLegacyConvertExit` fails the run on gaps unless `--allow-gaps` is passed, which finally gives that flag meaning on the legacy path. It never suppresses a caught error, and when both are present the message names both.

- 64bc5dc: New `mj dev workspace` command set: generates the four parent files of the multi-repo Open App dev workspace (`pnpm-workspace.yaml`, `.npmrc`, `package.json`, `turbo.json`) reproducing the manual setup it replaces, with sibling-repo member detection (+ include/exclude), an opt-out `pnpm install` step, a `status` subcommand, and never-overwrite-silently protection (`--force` writes `.bak` backups). App registration into a running host is deliberately out of scope for this MVP.

  Generation also writes a `.mj-dev-workspace.json` sentinel manifest at the parent — the `generatedBy` marker, the files written, and the member repo names, with no timestamp so regenerating an unchanged workspace is byte-identical. `mj dev workspace clean` uses it as proof of ownership: it removes exactly the workspace residue (the four files, the sentinel, `pnpm-lock.yaml`, `node_modules`) and refuses to touch a parent whose sentinel is missing or not ours unless given `--force`, so a hand-made workspace can't be torn down by accident. `--dry-run` lists what would go without deleting, `.bak` backups are always kept, absent paths are reported as already gone rather than failing, and `status` now reports whether a sentinel is present.

  All three commands bind `--dir` to the `MJ_DEV_WORKSPACE_DIR` environment variable, so a shell that exports it once can drive generate/status/clean without repeating the path; an explicit `--dir` still wins, and `status` reports which of flag, environment, or default supplied the directory it used.

  `mj dev usage` joins the progressive-disclosure surface: `dev` now appears in `mj usage`, and the tier-2 command documents each dev command's flags, examples, and runtime expectations — including the rules an agent would otherwise have to guess (the parent must be a plain directory rather than a git repo root, how members are detected, what the sentinel gates, and that a shell declares its own auth-SDK peers). Because the dev commands are plain oclif commands that must stay bootstrap-free rather than `BaseCLIPlugin` plugins, `@memberjunction/cli-core` gains `CLIPluginRegistry.RegisterUsage()` so a command shipping inside the CLI can declare usage without being plugin-backed; plugin-declared usage still wins on a key collision.

  The generated `.npmrc` carries no `public-hoist-pattern[]` block. The 78-entry hoist set the manual setup carried was written for the npm-hoisted era; an attribution audit of all 78 entries against the monorepo found none that still needs hoisting — every package an MJ library imports is declared by that library, and every third-party peer relationship in the set is satisfied by a real declaration, because pnpm's strict layout forced those fixes during the pnpm conversion. The only residue is the auth SDK family, which MJ correctly exposes as `peerDependencies` of `@memberjunction/ng-auth-services` because the choice of provider belongs to the shell; the command now prints that as guidance instead of hoisting the whole family.

- 4acaeed: `mj dev workspace` now reads each member's committed `mj-app.json` and registers every
  `packages.client[]` and `packages.shared[]` entry in the generated parent `package.json` as
  `dependencies` at `workspace:*` — the same set, at every role, that the host emits into
  `dynamicPackages.client` and that `mj codegen manifest` turns into imports in an app shell's
  generated class-registrations manifest. Unmet shell-provided peers of those packages are reported
  per shell with the version the parent already pins (found under per-major override keys too), and
  `mj dev workspace doctor` gains a check that a member's declared client packages are linked at the
  parent — scoped to actual workspace members, and skipped until `pnpm install` has run there. Fixes
  a page-load resolve failure that presented with a completely green build (#4364).
- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- fd0a019: Follow-ups to the dynamic-package loader (#4199) from testing it end to end:
  - The `mj` CLI's config schema no longer requires `AppName` on hand-authored `dynamicPackages.server[]` entries and accepts every `policy` value the loader accepts, so the README's own examples no longer make `mj migrate` / `mj clean` / `mj app check-updates` abort with a misleading "Database credentials are missing" error.
  - A workspace member found on disk via `mj-app.json` but not yet built is reported as not-found (with the missing entry file named) instead of as a load failure that warned on every command.
  - The standalone `mj-ai` / `mj-testing` provider bootstraps log through a new `StderrDynamicPackagesLogger`, so `--format=json` / `--output=json` stdout is no longer prefixed with loader progress lines.
  - README: scoping examples use `cli:codegen` instead of `cli:migrate` (migrate is a light command that never loads app packages), and mode `none` is documented as skipping the host's generated packages too.

- dec0349: New `mj dev workspace doctor`: a read-only health check for a generated cross-repo workspace that prints PASS/WARN/FAIL/SKIP per check and exits non-zero on any failure — including a one-copy census of the parent package store that fails when more than one version of `@angular/core`, `@angular/common`, `@angular/compiler`, `rxjs`, `zone.js`, `@memberjunction/core` or `@memberjunction/global` is installed.
- e5063c5: `mj dev workspace`: generate member globs from each member's own `pnpm-workspace.yaml` instead of a hardcoded `packages/*`. Fixes the silent split-registry failure where MJ's 42 nested globs (248 packages) fell out of the generated workspace and resolved from npm (#3795). Positive globs must be packages-rooted; negation guards are always kept and re-prefixed; a member whose workspace file yields no packages-rooted globs now triggers a loud warning instead of a silent `packages/*` fallback.
- beae186: Follow-up to the Open App client bootstrap fix: number the generated namespace-import aliases off their position in `OPEN_APP_CLIENT_MODULES` rather than off the entry index, so the declared aliases and the array contents share one counter by construction. They agreed before, but nothing pinned that — and any skew between the two emits an array element naming a variable that was never declared, which surfaces as a TS2304 in the host app's build rather than a CLI test failure. Adds regression tests for mixed enabled/disabled entry sets and the all-disabled case, and records in the emitter's docs that the `globalThis` anchor is a deliberate variant of (not the same mechanism as) the `CLASS_REGISTRATIONS` array-spread anchor, and that a package declaring `"sideEffects": false` while self-registering classes is the underlying false declaration this block defends against.
- d90a3ea: After each Open App migrate (`mj migrate --schema` and `mj app install`), run the core metadata-heal steps (SQL Server: R\_\_RefreshMetadata members with dependency-ordered view refresh; PostgreSQL: AllowsNull, orphan prune, catalog Sequence). CodeGen inserts new EntityFields at the live BaseView ordinal after parking existing sequences, then `spUpdateExistingEntityFieldsFromSchema` rewrites the entity — Pass 2 after views are current.

  **Superseded in part by #4292**: the "insert at the live BaseView ordinal after parking existing sequences" step was reverted. CodeGen inserts carry an apply-time `MAX(Sequence)` expression and there is no park; the post-migrate heal steps described above are unchanged.

- 23c2521: Close silent-failure gaps in Open App config writes, class registration, and update checks — and
  fix the first real collision the new class-registration diagnostic found.

  `dynamicPackages` idempotency matched the whole config file rather than the target array, so a
  `shared` package — which must be written to both `server` and `client` — had its client insert
  skipped by the server entry written moments earlier. The package never reached
  `dynamicPackages.client`, so its `@RegisterClass` components were tree-shaken out of the browser
  bundle with no error raised anywhere. The check is now scoped to the target array's body.

  Upgrades were add-only, so `mj.config.cjs` converged on the union of every version ever installed
  and a package dropped in v2 kept being bootstrapped. `PruneDynamicPackagesNotInManifest` now runs
  on the upgrade path, after the adds; surviving entries are left byte-identical so an operator's
  `Enabled: false` is not silently reset, keep-sets are per-array, and an entry shape that cannot be
  parsed is a no-op rather than a guess. A renamed `startupExport` is retargeted in place — keying
  only on package name left the old export name in the config forever, and ServerBootstrap then reads
  `mod[StartupExport]`, gets `undefined`, skips it because it is not a function, and still logs
  `(ran <old name>)`. The add-then-prune order is chosen for the failure case: these are two writes
  to the same files with no rollback between them, and adding first leaves that window holding
  (old ∪ new), so a server that restarts mid-upgrade still finds every entry it needs. Pruning first
  would leave a subset of both versions and the app's registrations would vanish.

  `@RegisterClass` passes `priority = 0`, which routes to the auto-increment branch, so a later
  registration always wins — correct for an inheritance chain, silently wrong for two unrelated
  classes colliding on a key. Only `priority > 0` ever warned, so in practice nothing warned.
  `ClassFactory.Register` now warns naming every prior unrelated registration for that
  `(base class, key)` pair, using a new `AreClassesRelated` that compares by name as well as identity
  so a module loaded through two paths does not read as a collision. Registration behavior is
  unchanged; the warning is diagnostic only. Measured over a realistic MJAPI load — 1,318 real
  registrations across 697 `(base, key)` groups — it fires on exactly one pair, with no false
  positives.

  That one pair was a real bug, fixed here. `MJConversationDetailEntityServer` and
  `MJConversationDetailEntityExtended` both registered for `BaseEntity` under
  `'MJ: Conversation Details'` as siblings, each extending the generated entity directly. The server
  package loads last, so it won outright and the Extended class's `Save`/`Delete` permission gate —
  the check that only a conversation's owner may set `UserRating`/`UserFeedback`, and that a
  non-owner without a resource grant cannot write at all — never ran. The gate is explicitly written
  to run server-side (`ProviderType === 'Database'`), which is exactly where it was being shadowed
  out. `MJConversationDetailEntityServer` now extends `MJConversationDetailEntityExtended`, so the
  edit-flag logic and the permission gate compose instead of one replacing the other. The resolved
  class is unchanged; only its base is.

  `mj app check-updates` dropped the per-repo `TokenMap` that `install` and `upgrade` both use, so
  private repos reported "up to date" forever; dropped each app's `Subpath`, so a multi-app repo
  reported a **sibling app's** version as this app's latest; and let one throwing app kill the sweep
  or vanish from a report that still concluded "All apps are up to date". The loop moved into a
  testable `CheckAppsForUpdates` helper with the version lookup injected, and failures are collected
  per app and reported.

  A lookup that returns no version at all is now reported as `Unresolved` — a third outcome, distinct
  from both an update and a failure — and the green "All apps are up to date" line is printed only
  when every app actually produced an answer. Every app in the list is installed, so it resolved from
  a real ref once; finding no version now means the resolver and the repository disagree. This matters
  because `ListGitHubTags` reads a single page of the GitHub tags API: against
  `MemberJunction/Integrations` (374 tags), the scoped `<subpath>@<semver>` tag line for every
  installed connector sits past page 1, so all nine apps resolve to nothing. Without this, scoping the
  lookup by `Subpath` would have traded a wrong-but-obvious answer for a confident false green.
  Pagination itself is fixed separately in #3353, which should land with or before this.

- ac0275b: Seed the BIT/BOOLEAN registry from the live catalog when baking PostgreSQL migrations. The registry was collected only from the migration set's own baseline, which declares the app's tables and never MJ core's — so an Open App migration seeding `__mj.EntityField` had no type information for `AllowsNull` / `IsVirtual` / `IsPrimaryKey`, emitted bare `0`/`1`, and failed with `column "AllowsNull" is of type boolean but expression is of type integer`, halting the whole bake chain. `--bake-codegen` already requires a live connection, so `information_schema` is now read for the core and app schemas and merged in via the new `MJPostgresTranspiler.addExtraBitColumns()`. Also corrects the registry's type: entries are `[table, column]` pairs (`BitColumnRef`), not the `string[]` the signature claimed — a `"Table.Column"` string would have serialized fine and matched nothing.
- 517d18b: Resolve `${mjSchema}` when converting migrations. `${flyway:defaultSchema}` (the app's own schema) was substituted but `${mjSchema}` (MJ core) was not, so the macro survived into the emitted `.pg.sql` and into the SQL `--bake-codegen` executes against the working database — failing with `relation "${mjSchema}.Entity" does not exist` and halting the entire bake chain at the first migration that referenced core. Adds a `coreSchema` option to `convertMigration` and `IncrementalBaker`, plus a `--core-schema` CLI flag (default `__mj`). The two are deliberately separate values: an Open App names itself with `${flyway:defaultSchema}` and core with `${mjSchema}`, and for every app those differ.
- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.

  (A third change in this set applied to `@memberjunction/scheduled-actions-server` — dropping `@types/axios`, a deprecated stub carrying no type definitions. That package has since been removed from the workspace, so its entry is no longer part of this changeset.)

- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [6dbe524]
- Updated dependencies [834f8d7]
- Updated dependencies [cffd286]
- Updated dependencies [574008d]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [f5e91a7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies
- Updated dependencies [d735407]
- Updated dependencies [4586215]
- Updated dependencies [d430fa5]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [099b4d9]
- Updated dependencies [cd520e2]
- Updated dependencies [5ef97ff]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [c49a34a]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [67e4c9e]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [698aeaf]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [407f2f7]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [64bc5dc]
- Updated dependencies [07cb22e]
- Updated dependencies [8643a3d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [e2ad3c0]
- Updated dependencies [9fe3019]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [047a80f]
- Updated dependencies [9699d0e]
- Updated dependencies [887ba9c]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [6bb2e1f]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [8ec1515]
- Updated dependencies [eb962a1]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [394d276]
- Updated dependencies [50860ad]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [d6e854b]
- Updated dependencies [956f0e0]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [6cbed1d]
- Updated dependencies [b42c125]
- Updated dependencies [f4fedab]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [328a98d]
- Updated dependencies [a4bb2f7]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [7857d8e]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [49f3592]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [23c2521]
- Updated dependencies [1fdd5d0]
- Updated dependencies [aa4fbe9]
- Updated dependencies [ac0275b]
- Updated dependencies [517d18b]
- Updated dependencies [9864d86]
- Updated dependencies [1d3ab82]
- Updated dependencies [a788e27]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
- Updated dependencies [048c5ce]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [6b971ab]
- Updated dependencies [80fcb61]
- Updated dependencies [b46330e]
- Updated dependencies [8b78695]
- Updated dependencies [cdd25c0]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fefca2]
- Updated dependencies [bae672c]
- Updated dependencies [cda0187]
- Updated dependencies [2741d46]
- Updated dependencies [f2f1491]
- Updated dependencies [a1a8989]
- Updated dependencies [e76b195]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [ac96bb6]
- Updated dependencies [190db45]
- Updated dependencies [d8adda1]
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/sql-converter@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/aiengine@6.1.0
  - @memberjunction/ai-cli@6.1.0
  - @memberjunction/cli-core@6.1.0
  - @memberjunction/codegen-lib@6.1.0
  - @memberjunction/server-bootstrap-lite@6.1.0
  - @memberjunction/sqlserver-dataprovider@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/standards@6.1.0
  - @memberjunction/metadata-sync@6.1.0
  - @memberjunction/installer@6.1.0
  - @memberjunction/testing-cli@6.1.0
  - @memberjunction/open-app-engine@6.1.0
  - @memberjunction/dynamic-packages@6.1.0
  - @memberjunction/sqlglot-ts@6.1.0
  - @memberjunction/db-auto-doc@6.1.0
  - @memberjunction/query-gen@6.1.0
  - @memberjunction/config@6.1.0

## 6.1.0-edge.7

### Minor Changes

- 076fa5d: Add a provider-neutral native tool-calling surface to `BaseLLM`, implement it in the Anthropic, OpenAI and Gemini drivers, give the prompt stack its own configuration bag, and gate the whole thing behind metadata in the prompt runner . MJ's LLM providers have described agent actions as prose in the system prompt and parsed a JSON envelope back; newer agentically-trained models increasingly fight that, and the prose action catalog is most of a 56–104KB Loop system prompt. This lands the plumbing, end to end and switched off. **Nothing in the tool-calling path changes behavior on merge.** The catalog now records which models and vendor servings _can_ do native tool calling — that is the audit this branch produced — but every one of them carries `LLM.DefaultToNativeToolCalling: false`, no prompt sets `LLM.UseNativeToolCalling`, and no MJ caller passes tools, so the gate resolves false on every existing path and each run takes exactly the code it takes today. Capability is a statement of fact and is safe to ship; policy is the switch, and it is off. The first behavior change is a deliberate one: flipping the policy on a specific model, and a caller that supplies tools.

  **Model selection does change on merge, and is not gated.** Query Builder and the Research Agent family (7 agents, 8 prompts) move from `Gemini 3.5 Flash` to `Gemini 3.8 Flash` — 16 `ModelID` changes across 8 prompt seed files. The Flash-Lite rows that outranked them are set `Status: "Inactive"` rather than deleted, because `mj sync push` never deletes; removing the rows from JSON would have left those agents on Flash-Lite in every existing database. Once this metadata is pushed, those eight prompts are served by a different model than they are today.

  `ChatParams` gains `tools` (declarations as JSON Schema — the one format all three vendors accept), `toolChoice` (`'auto' | 'none' | 'required' | { name }`) and `parallelToolCalls`. Responses normalize to `ChatCompletionMessage.toolCalls` with **parsed** arguments plus a `'tool_calls'` finish reason; a turn can carry text _and_ calls, because all three providers structurally allow it, and nothing may assume text exists on a tool-call turn. Multi-turn tool use round-trips through a new `tool` message role and `tool_result` content block, which reuse the existing content-block serialization so tool turns persist correctly in message logs. `BaseLLM.SupportsTools` declares whether a driver has the mapping (default `false`); a driver without it ignores declarations rather than failing.

  **Schema — a JSON bag at the prompt layers.** `AIPrompt.PromptConfiguration` and `AIPromptModel.PromptConfiguration` (`nvarchar(max) NULL`) mirror the model catalog's `ModelConfiguration` cascade, resolving prompt-model over prompt over catalog. This resolves the plan's open question in favour of a bag over bit columns: `AIPrompt` already carries fifty-odd columns, and a bag lets the shape keep adapting without a migration per knob — a knob graduates to a real column when it needs a foreign key or becomes a first-class platform concept. It is named `PromptConfiguration` rather than `Configuration` because `AIPromptModel.ConfigurationID` already makes CodeGen emit a `Configuration` display column in the base view, which a same-named base column would collide with.

  **One source of truth for the modality sections.** `metadata/entities/JSONType-interfaces/IAIConfiguration.ts` now defines `LLMConfigurationSettings`, `RealtimeConfigurationSettings`, `VisionConfigurationSettings` and `AudioConfigurationSettings` once, plus one outer type per column (`IAIModelConfiguration`, `IAIPromptConfiguration`, `IAIPromptModelConfiguration`); all five `EntityField` rows point at that single file. It has to be one file because `JSONTypeDefinition` is stored verbatim and emitted inline per entity — a definition cannot import a sibling. The package-side mirror in `@memberjunction/ai` matches, keeping `AIModelConfiguration` and the existing resolver exports intact (the old section names remain as deprecated aliases). Two typed flags join the `LLM` section: `SupportsNativeToolCalling` (capability — a hard gate) and `DefaultToNativeToolCalling` (policy), joined at the prompt layers by `UseNativeToolCalling` (preference). All are tri-state — absent means _inherit_, distinct from an explicit `false` that overrides a lower layer.

  **Guard.** An assistant turn must carry `toolCalls` for the `tool_result` answering it to be valid; forgetting to copy them is the easy mistake, and Anthropic rejects it with an error naming only an opaque id. `validateToolConversation` now catches orphaned results at the MJ boundary with a message that says what to fix, run from `BaseLLM.ChatCompletion` for tool-capable drivers.

  **Shared conformance suite.** `RunLLMToolCallingConformanceSuite` in `@memberjunction/unit-testing` asserts the provider-independent half of the contract — capability declaration, parsed arguments, the `'tool_calls'` finish reason, text-and-calls coexistence, a text-free call counting as success, the streaming downgrade, and the orphan guard — and is adopted by all three tool-capable drivers. It is a separate entry point from the streaming/cancellation suite so a driver can conform on tools without first scripting a mock for every streaming path. Provider-specific request mapping stays in each driver's own tests.

  Per-provider notes. Anthropic coalesces consecutive tool turns into the single user turn its API requires, so parallel-call results are not orphaned by the role-alternation filler, and drops the empty text block a tool-only turn would otherwise send. OpenAI expands one tool turn into its per-result `tool` messages and surfaces a call whose arguments are malformed JSON rather than dropping it — the agent loop must be able to see a bad call, not silently nothing. Gemini's "no output received from model" guard now accepts a tool call as output; without that, every clean text-free tool call would have been reported as a failed generation. Drivers extending `OpenAILLM` inherit the mapping (OpenRouter, xAI, Zhipu, MiniMax, LlamaCpp); `ai-inception` overrides `SupportsTools` back to false, since Mercury Edit is a next-edit-prediction model on a custom endpoint that takes no `tools` parameter.

  Native tool calling is non-streaming: when a caller requests streaming with tools declared, `BaseLLM` takes the non-streaming path and records `streamingSuppressedForTools` on the result, mirroring the existing streaming-unsupported fallback.

  `ai-cerebras` and `ai-lmstudio` pass MJ roles straight to SDKs that accept only system/user/assistant; both now narrow through the new `toClassicChatMessageRole` helper, which maps `tool` to `user` — the role a tool result reads as to a provider with no tool support.

  **Gating (layer 3).** `AIPromptRunner` is the only layer that reads metadata to decide whether tools go out. The decision itself is a pure function, `ResolveNativeToolCalling`, so the design's truth table is asserted directly rather than through the runner. It resolves inside `executeModel` — per model call, not once per run — because failover can move a run to a (model, vendor) whose capability differs, and the failover loop already threads each candidate's own `AIPromptModel` row so a candidate with no such row contributes no override. Callers supply tools through new `AIPromptParams.tools` / `toolChoice` / `parallelToolCalls`; the runner never invents them. The gate is wrapped so that any failure to resolve configuration degrades to the envelope path — an opt-in enhancement must never fail a run that would otherwise succeed.

  **Instrumentation and fallback (layer 4).** New `AIPromptRun.ToolCallingMode` column (`'Native' | 'Envelope' | 'NativeFallback'`, CHECK-constrained) records which path each run took, so the envelope-vs-native comparison is queryable from run history. It is a column rather than a bag key precisely because its purpose is to be filtered and grouped across many runs. When a native call fails in a _tools-specific_ way — the provider rejecting the declarations, an unusable tool call, a tool-related discarded turn — the runner retries once with tools stripped and records `NativeFallback`. That classification is deliberately narrow and biased toward missing a tool failure rather than catching an unrelated one: a rate limit or context-length error must reach the existing retry/failover logic unchanged. The retry shares the original call's timeout budget rather than silently doubling the caller's timeout.

  **Provider probe.** `integration-test-suite/rigs/native-tool-matrix.ts` sweeps each tool-capable driver directly against live providers across {no tools | auto | none | required | named} × {responseFormat Any | JSON} × an optional thinking axis, recording call well-formedness, parallel count, text/call coexistence, envelope compliance, forcing adherence, finish reason and prompt tokens. It answers the plan's §5.6 and §9.3 open questions with data rather than inference, and it is deliberately not a test: it reports rates, asserts nothing, is dry-run by default, and `mj test` never dispatches it. The evaluators live apart from the runner in `src/native-tool-matrix/` as framework-free pure functions with 37 unit tests, so the measuring instrument is verified on every PR without spending a token. The first sweep against Google found: forcing semantics are 100% honored; **forced tool choice combined with JSON mode is a hard 400 on every current Gemini model**, not just 2.x as the audit had it, which constrains the per-step forcing policy; and Gemini 3.7 Flash under JSON mode answers a tool question natively while ignoring the requested envelope entirely — the malformed-response mechanism reproduced in three calls at the driver layer. It also confirms two PR 2 decisions were load-bearing: text NEVER accompanied a tool call on Google (so the "no text on a tool-call turn" rule is the only case there), and the extended Gemini empty-output guard would otherwise have failed every successful tool call in the sweep.

  **Prompt-exemplar audit (plan open question §9.4).** Every JSON exemplar in `metadata/prompts/` — the shapes agent prompts show models and the `OutputExample` values injected into them — was checked against `LoopAgentResponse`, the validator, and the dispatcher. 20 defects across 8 files, **13 of which made a forced retry the guaranteed outcome of following the prompt**: `message` nested inside `nextStep` on a Chat step (it is top-level; the runtime retries without it) across seven research-agent exemplars, `"type": "Action"` with `action: {name, input}` across six Codesmith exemplars — one labelled "✅ CORRECT Response" — a lowercase `"chat"` the validator accepts case-insensitively and the dispatcher then cannot switch on, and `nextStep: {type: "Success"}` beside `taskComplete: true`. Separately, `database-schema-designer.example.json` had four trailing commas and did not parse: since `AIPromptRunner` parses `OutputExample` as a validation schema and that prompt is `ValidationBehavior: 'Strict'`, **every run of `Database Schema Designer - Main Prompt` failed validation regardless of what the model produced**. Also fixed: raw newlines inside a JSON string, a `//` comment inside an exemplar, bare `...` array placeholders, and invented keys that were silently dropped (`subAgent.payload`, `suggestedResponses`, and Codesmith's `finalCode`/`result`/`iterations`, now written through `payloadChangeRequest` under the names its own `FinalPayloadValidation` requires).

  To stop the class from returning, `LOOP_NEXT_STEP_TYPES` is now exported from `loop-agent-response-type.ts` with two-way compile-time checks against the interface union (a plain `readonly T[]` annotation accepts a subset, so it catches an invented value but not a forgotten one — both directions are asserted), `LoopAgentType.isValidLoopResponse` derives its accept-list from it instead of restating it, and `ai-agents` gains `loop-exemplar-conformance.test.ts`, which brace-matches every shipped exemplar out of `metadata/prompts/` — blockquotes stripped, so quoted and nested-fence exemplars are covered — and fails per offending exemplar. Full findings: prompt-exemplar audit.

  **Two repairs found while building the above.** `integration-test-suite/rigs/lib/harness.ts` re-exported `createRunQueryFixtures` / `teardownRunQueryFixtures`, which had moved into this package's own `runquery-cache` checks. A named re-export of a binding the source module does not provide is an ESM _link-time_ error, so it did not fail where it was written — it took down **all six rigs** that import the shim, before a line of their own code ran, and `tsc` never saw it because `rigs/` sits outside the package's tsconfig `include`. No rig ever used either symbol; removing the two lines revives every rig (verified by linking all sixteen). `src/__tests__/rig-harness-shim.test.ts` guards it by checking each forwarded name against the package's real exports — note that merely importing the shim under vitest does **not** reproduce the failure, because Vite transforms rather than links, so the name check is the part that bites.

  The matrix rig also now proves a credential before spending a sweep on it. A revoked key previously produced one identical 401 per cell — 186 across the two Claude rows — burying the real findings and reporting models as 100%-failed that were never actually asked anything; it now costs one eight-token preflight call per model, plus a mid-sweep abort after three consecutive auth failures, and the run ends by naming every unmeasured model so a partial scorecard cannot pass for a complete one. The classifier (`src/native-tool-matrix/credentials.ts`) is deliberately conservative — a rate limit, quota, unknown model or 5xx is not an auth failure, since a false positive discards a model that would have produced data — and is unit-tested against all three providers' verbatim rejection messages and against near-misses like a token count containing "1401".

  **The Action→tool mapping, measured before the framework implements it — and corrected.** The matrix grew a second scenario family that builds tools from **real `ActionParam` rows** (snapshotted into a fixture so the probe stays database-free) using a faithful restatement of the Action→`ChatTool` table, then asked providers what they make of it. Two results. First, the `Scalar` → `{type: ["string","number","boolean"]}` union type — which appears to contradict §8.2's own "stay inside the cross-provider common subset" rule, since OpenAPI has no union type — measured clean: identical error counts to a conservative `{type:"string"}` arm across 192 calls, and 6/6 tool selection among three real MJ Actions. It stands as written. Second, and less comfortably, `ValueType: 'Other'` → `{type:"object"}` does **not** hold. `Run Ad-hoc Query.Query` is `Other` but carries a SQL string, and typing it as an object makes models emit `Query: {}` — a well-formed, dispatchable, useless call that no well-formedness oracle would catch. Usable arguments: **60% as specified, 100% mapped to `{type:"string"}`** on identical prompts. The mapping has been corrected (`Other`/`MediaOutput` → string; `Simple Object`/`BaseEntity Sub-Class` stay object), its "exact parity with the prose catalog" claim retracted, and the `ValueSchema`-on-`ActionParam` question reopened — the baseline turns out to recover that case only by _guessing_ a type, which is precisely what `ValueSchema` would make unnecessary. The mapping ships here as a tested rig-side module, not as the framework's generator; `observedArguments` was added to the observation record because a failed matcher says fidelity was lost while only the payload says how.

  **The baseline eval harness.** The harness that has to exist _before_ the feature can be measured now exists.

  `trace-validate-sub-agents` (**T1**) is implemented and registered. It was referenced by shipped metadata that never had an implementation: both stock research-agent tests weight it at 0.25 and 0.3, the engine logged `Oracle not found`, and that fraction of each test's score silently vanished while the tests reported green on the rest. It walks the run tree through the **Sub-Agent step's `TargetLogID`** rather than `AIAgentRun.ParentRunID` — the generated ORM is explicit that ParentRunID "records parentage but is not a link the tree traverses" — recursing so a required agent two levels down still counts, and gives partial credit across the `requiredAgents` / `forbiddenAgents` / `minIterations` checks a test configures.

  `PromptEvalDriver` + the `Prompt Eval` test type (**T2**) evaluate ONE model decision from frozen mid-loop state. No action executes: the runner returns the reply and deterministic oracles read it. It is separate from `AgentEvalDriver` because a loop confounds the measurement — a run that recovered on iteration three answers a different question than "does this model, in this state, choose action B". Three easily-missed execution details are handled explicitly: an explicit `contextUser` (#3251), `AIEngine.Config()` before the first run, and `WaitForPendingPromptRunSaves()` before any oracle reads a prompt run back.

  `agent-decision-match` and `response-well-formed` (**T3**) are the decision oracles. The first reads a decision off **whichever channel the model used** — envelope `nextStep.actions[]` or native `ChatToolCall[]` — and scores it against an encoding-independent expectation, which is what makes a baseline cell and a native cell comparable on an identical corpus case. Its details carry the components apart (decision kind / action accuracy / param fidelity / per-matcher outcomes) so §6.1's metrics aggregate out of stored `ResultDetails` without re-running a single model call. The second measures the malformed class on its own, because "malformed rate fell" and "decision accuracy rose" are different claims.

  The corpus (**T4**) ships as golden files under `metadata-optional/prompt-eval-corpus/` with a validating loader, eight starter cases spanning the plan's categories against real shipped agents, and a generator that expands corpus × matrix into `MJ: Tests` records with stable per-cell IDs (so regeneration updates rather than orphans, and `mj test history` survives) plus an estimated-token manifest per run. Verified end to end: 8 cases generate, push, and validate through the real `mj test` pipeline against the registered driver.

  Everything scoring-related lives in `Engine/src/eval/` as **framework-free pure functions** per test plan §2.1 — no import from the testing engine anywhere in that directory — so the same logic runs behind the `IOracle` wrappers today and would run unchanged under the documented bespoke-runner fallback. 45 unit tests pin the instrument, including the rule that a corpus expectation may never name `nextStep` or `toolCalls`.

  **Corpus and harness verification.** The corpus is 57 golden cases spanning every category the test plan's §4.3 table names, written against the real shipped agents and their actual action names: first-step selection, mid-loop params, error recovery, disambiguation across Sage's 26-action catalog, parallel fan-out, sub-agent dispatch through Marketing's five specialists, terminal synthesis, clarify, payload change, forced control flow at the iteration ceiling, and six adversarial cases that specifically detect the malformed shapes MJ's own exemplars taught before the audit.

  A pinned matrix (`matrix/envelope-baseline.json`) fixes the (model, vendor) pairs by catalog ID rather than by name, so a rerun months later addresses the same rows; expanding corpus × matrix yields **399 test records, all validating through `mj test`**.

  `prompt-eval-harness` (IT87) verifies the instrument in the deterministic tier, for zero tokens: every case names capabilities that actually exist (PE1 — which caught two unsatisfiable cases the moment it was written), the generated records have not drifted from the golden files AND cover the pinned matrix in full (PE2 — which caught real drift on its first real run, and whose matrix half exists because a suite generated against the wrong matrix passes every other check while measuring the wrong models under the right name), every expectation is decidable (PE3), a scripted correct reply scores correct through the **real `AIPromptRunner`** with `TestLLM` registered over the driver classes (PE4), five distinct malformed shapes are provably caught (PE5), and a wrong-but-well-formed reply separates decision accuracy from malformed rate (PE6). PE5 is the load-bearing negative: a harness that cannot fail on demand makes every rate it reports a fiction.

  One evaluator gap closed along the way: an undispatchable `nextStep.type` — `'Success'`, or a lower-cased `'chat'` — previously scored as well-formed even though the runtime rejects it into a forced Retry. `evaluateWellFormed` now checks the raw step type against `LOOP_NEXT_STEP_TYPES`, derived from the agent framework rather than restated.

  The deterministic tier is 65/71 with the new bundle in it, 558 oracle results, zero failures.

  **The cost manifest is measured, not guessed.** It originally priced a run at a flat 12,000 tokens of composed prompt per call. Measuring the real templates showed that to be **38% low** — the Loop agent-type system prompt _alone_ is ~12,700 tokens (50KB, consistent with the issue's 56–104KB claim) before any agent's own prompt or its action catalog. Per-agent sizes now range 12.7k (an agent with no actions) to 33k (Report Writer), and the generator reads them from a committed `matrix/prompt-size-baseline.json` regenerated by `rigs/measure-prompt-sizes.cjs`. A full baseline run at N=20 is **~158M prompt tokens, not ~96M** — and that still reads low, since it is chars/4 over raw metadata rather than the rendered catalog. A cost manifest wrong by 64% is worse than none, because it gets believed.

  **The matrix is pinned to the deployed configuration, at N=3, for ~$11.** Two problems with the first pinning, both caught by asking what it would cost. First, it pinned one model per generation per developer — right for the provider probe, wrong for a baseline whose stated job is _"the quantified current-state of the framework"_: only 2 of 15 corpus agents had even one of those models in their real configuration, so it would have measured models nobody deploys. The cells are now the (model, vendor) pairs the agents actually run on, ranked by adoption, led by **GPT-OSS-120B on Cerebras — which all 15 corpus agents list**.

  Second, N=20 was over-specified. The plan justifies it from an experiment that ran 40 repetitions of _one_ prompt, where repetition was the only source of variation; here the corpus is the variation, and 57 cases × N=3 gives 171 observations per cell — well past what a two-proportion test on the aggregate needs. Escalating to N=20 belongs on the (case, cell) pairs that come back non-unanimous, which is the only place more repetition resolves anything.

  GPT 5.5 / 5.5 Instant are excluded on cost: at \$5/\$30 per 1M they were \$121 of a \$196 run, two thirds of the bill for one sixth of the cells. Aggregator pairs (Vertex, Bedrock, OpenRouter, Azure) are deferred to a run where vendor divergence is the thing being measured.

  The manifest now prices in **dollars per cell**, reading `AIModelCost` at pin time so the estimate works offline — a token count nobody can convert is a cost control nobody uses. The full baseline: **285 cells, ~$11.36**, down from $196.

  **A finding that outlives the baseline:** `CerebrasLLM` and `GroqLLM` extend `BaseLLM` directly rather than `OpenAILLM`, so `SupportsTools` is `false` on both. GPT-OSS-120B — the single most-deployed model across the corpus agents — **cannot do native tool calling in MJ today at all**; the gate would resolve `Envelope` whatever metadata is set. Irrelevant to an envelope-only baseline, but it means the primary deployed configuration is not reachable without driver work on those two providers.

  **Native tool calling on Cerebras and Groq — the deployed workhorse.** `CerebrasLLM` and `GroqLLM` extend `BaseLLM` directly rather than `OpenAILLM`, so unlike OpenRouter/xAI/Zhipu/MiniMax/LlamaCpp they inherited nothing and reported `SupportsTools: false`. That mattered more than the provider count suggests: **GPT-OSS-120B on Cerebras is the single most-deployed model across MJ's shipped agents** (all 15 in the eval corpus list it; Groq is second at 11), so the one configuration the feature most needed to reach was the one it could not — the capability gate resolved to the envelope no matter what metadata said.

  Rather than write the mapping a third and fourth time, it now lives once in `@memberjunction/ai` as `openAICompatibleTools.ts`, and **OpenAI delegates to it too**. That format is the de-facto standard — Groq, Cerebras, Fireworks, xAI, Together, LM Studio, DeepSeek, Moonshot, Z.AI, MiniMax and OpenRouter all speak it — and the mapping has three details that are easy to get quietly wrong: arguments cross the wire as a JSON **string**; one MJ tool turn expands into **N** provider `tool` messages; and a call with malformed arguments must be **surfaced**, because an agent loop that sees nothing cannot tell "said nothing" from "said something broken". Four copies of that would drift. The wire types carry an open index signature deliberately — several provider SDKs declare their own with one, and a closed type is not assignable to an open one.

  Two provider-specific facts are encoded rather than assumed. **Groq does not support parallel tool calls on the gpt-oss family** — precisely what MJ deploys most — so `parallel_tool_calls` is forwarded only when a caller sets it explicitly, never inferred. **Cerebras can emit a call to a tool that was never declared**; the shared extractor surfaces it rather than dropping it, so the agent loop can reject it by name instead of receiving silence.

  One latent bug fixed on the way: Groq's converter appended a dummy `"OK"` user message whenever the last turn was not from a user. After tool results that would have separated them from the assistant call they answer — the same hazard as the Anthropic alternation filler — so the filler now skips a turn ending in tool results. Its multimodal branch also cast the role through with `as`, which would have sent a raw `tool` role the API rejects; it narrows through `toClassicChatMessageRole` now.

  Both drivers adopt `RunLLMToolCallingConformanceSuite`, and their `@memberjunction/ai` test mocks import the real mapping by path rather than re-mocking it — a mocked copy would be exactly the second implementation the shared module exists to prevent.

  **Reachable, not enabled.** This makes the deployed configuration _reachable_; whether anything uses it is the policy flag's business, and that ships off (see the capability audit below).

  **`reasoning_effort` gained the two levels it was missing.** `OpenAILLM.getReasoningLevel` accepted `low`/`medium`/`high` or a number and threw on anything else, so OpenAI's `xhigh` and `none` were unreachable through MJ — verified against the live API, whose own rejection message enumerates `none, low, medium, high, xhigh`. Both are now accepted **by name only**: MJ's numeric 1-100 scale is a cross-provider convention whose three bands are replicated in the Groq and Cerebras drivers, so re-banding it to make room would silently reclassify every documented `effortLevel: 85` and mean something different per provider. `AIPromptParams.effortLevel` widens to `number | string` to carry a named level (`.toString()` on the runner's path already handled both); `AIPromptRun.EffortLevel` is a numeric column with a 1-100 CHECK, so a named level is deliberately not persisted there. The GPT-OSS path writes `Reasoning: <level>` into the system prompt rather than sending an API field, and harmony defines only three levels, so it clamps `xhigh`→`high` and `none`→`low`.

  **The hybrid agent loop, opt-in and inert.** Actions are now declarable as native tools and a tool call _is_ an Actions step. `buildActionToolSet` (§8.2) maps `ActionParam` metadata onto JSON Schema using the two mappings measurement settled — `Scalar` keeps the union type, and every opaque `ValueType` becomes `string` rather than `object`, which took usable arguments from 60% to 100% on `Run Ad-hoc Query.Query`. Only `Input`/`Both` params are declared, and a post-sanitization tool-name collision is a hard error at build time, because two Actions sharing one tool name would dispatch whichever registered last — a routing bug that presents as a model error. `LoopAgentType` checks native tool calls **before** the envelope (§8.1): Measurement showed that a model given tools answers through them and stops emitting the envelope entirely on some providers, so the two cannot be asked for in one turn. A call naming an undeclared tool is a Retry naming it, never a silent drop — Cerebras does this at roughly one forced call in six. The loop template drops its action catalog and the `'Actions'` step type under `_NATIVE_TOOL_CALLING` (§8.4), which is where the 56–104KB prompt reduction comes from; the flag is set from the gate's **real** decision before rendering, not from the caller's intent, so a prompt can never suppress its catalog while the model receives no tools. `AIAgentRunStep` gains `ToolCallingMode` and `NativeToolCallCount` (§8.5) so a comparison groups by its independent variable instead of reconstructing it through a lossy join.

  **The capability audit, and the policy that ships off.** `metadata/ai-models/.ai-models.json` now carries `ModelConfiguration.LLM` on **139 model rows** — `SupportsNativeToolCalling: true`, plus `NativeControlFlow: 'implicit'` and `NativeToolResults: true` describing which protocol that model can hold — and **83 vendor-level rows** that override it to `false` for a serving path verified not to accept tools. Those three are statements of fact about a model, and the gate treats capability as a hard gate that no policy can override, so recording them turns nothing on. Every one of the 139 also carries `DefaultToNativeToolCalling: false`: written explicitly rather than omitted, because "we know this model can, and we are choosing not to yet" is the thing a reader needs to see, and flipping it later is then a one-word edit per row rather than a new key. No prompt carries a `UseNativeToolCalling` preference. That is the measurement's own recommendation applied as written: revert the preference, keep the capability flags.

  `BaseAgentType.SupportsNativeToolCalls` (false; `true` on `LoopAgentType`, inherited by Harness) gates whether `BaseAgent` declares an agent's Actions as tools at all — without it a catalog default would have offered tools to the four Flow agents with Actions, whose type cannot read a call back and would have turned every such reply into a Retry.

  A full-corpus comparison then ran both arms — four times at N=3, 1,026 observations each, no observations lost — and returned **NO-GO on all three providers on every run**. The decomposition (results §9) is the useful part. Native tool calling delivers exactly the gain it should: given that an action is the right answer, GPT 5.6-luna acts 76% of the time through the envelope and 96% with tools declared, and every native turn that picks the right tool fills it correctly. That gain is then spent, almost to the turn, on two losses. Tool _selection_ got worse — the same confusion pairs as the envelope, confused more — and richer declarations fixed it only in compact form (outputs and result codes as names, +6 to +11pp on two models) while full-detail prose reversed the gain and cost the smallest model ~700 tokens a call. And models call a tool on 5–20% of turns whose right answer is chat, completion or delegation; that number did not move across four runs and two interventions, is concentrated in five specific corpus cases, and is the blocker. **The prompt-size premise did not hold** on any run: tokens fell on one model and rose on the other two. The single largest source of "wrong tool" in every arm is the action catalog itself — `Search Query Catalog`'s description prescribes search-before-SQL and the corpus expects direct SQL — which is a product question, not a model one. The recommendation on the record is to revert the prompt-level `UseNativeToolCalling` before merge and keep the capability flags, which change nothing on their own.

  **Tool declarations now carry what the prose catalog carries.** `buildToolFromAction` folds output params and result codes into the description, restoring the rule the file already stated (never less informative than the prose). The description ceiling is 1,024 characters as a _measured operating point_ — no provider enforces a limit anywhere near it (all three accepted 8,000 on a live probe), but the compact form measured better than full detail and the code comment says so. `resolveToolChoiceForTurn` forces `'none'` on the last permitted iteration, where a tool call would be executed and discarded; that is correct and unit-tested, and could not affect the single-decision corpus.

  **Six defects the measurement surfaced, all fixed here.** A tool-call-only turn carries no text, and the runner scored that as `No output received from model` — a warning on every native turn, and under `ValidationBehavior: 'Strict'` a retry that could never succeed; tool calls now count as output. The Layer-4 fallback only inspected a _returned_ failed result, but OpenAI's SDK _raises_ its 400, so a tools rejection bypassed the strip-and-retry entirely and hard-failed the run; both shapes now take the same one-shot retry. OpenAI additionally rejects tools alongside `reasoning_effort` on `/v1/chat/completions`, so **native tool calling and reasoning are mutually exclusive on OpenAI until the driver speaks the Responses API** — the earlier probe missed this by testing a non-reasoning model. `CerebrasLLM` drops `response_format` when a request declares tools, which Cerebras rejects outright. On the harness side, `PromptEvalConfig` gained the `toolCallingMode` axis it was always documented to have (an `envelope` cell withholds the declarations the composer attached, which is the gate's `toolsProvided` term and the only difference between the arms); the decision normalizer maps sanitized tool names back to Action names through the framework's own binding table, without which a corpus expectation written as `Execute Code` scores a correct `execute_code` call as the wrong action; and pinned matrix cells now decline vendor failover, after a first attempt lost 42% of its observations to rows that had quietly failed over to a different vendor and were recorded under the pinned one's label.

  `FailoverConfiguration` is now exported from `@memberjunction/ai-prompts` — it is the return type of `getFailoverConfiguration`, a `protected` method documented as an override point, which a subclass outside the package could not name.

  **Implicit control flow (opt-in, and off).** Under `LLM.NativeControlFlow: 'implicit'` the loop stops splitting its turn between two channels: sub-agents are declared as `delegate_to_<name>` tools, `payload_change_request` and `ask_user` join them, a tool call continues the loop, and **plain text with no call ends the turn as task completion**. The Loop agent-type template renders that protocol instead of the `'Actions'`/`'Sub-Agent'`/`'Chat'` step types, which is the rest of the prompt reduction the hybrid could not reach — the hybrid still had to describe the envelope because completion lived there. `ToolCallingMode` gains `'NativeImplicit'` so the two native protocols are distinguishable in run history rather than both reading as `Native`.

  **Tool results as tool turns.** When the catalog says `LLM.NativeToolResults`, a step's action results go back as native `tool` turns answering the assistant's call turn, instead of the markdown "Action results:" user message. `AIAgentRunStep.NativeToolResultsSent` records which encoding a step used, so the scorecard can tell them apart without reconstructing them from `AIPromptRun.Messages`. The two encodings are one function apart: `EncodeToolTurnsAsText` in `@memberjunction/ai` converts native tool turns back to the markdown form, and both the envelope fallback retry and the eval harness's history builder now call it rather than carrying their own copy — the fallback previously stripped the _declarations_ while leaving native `tool` turns in the history, which is a shape no envelope-path provider accepts.

  **Declaration control, per agent and per action.** `AIAgent.DeclareActionsAsNativeTools` and `AIAgentAction.DeclareAsNativeTool` (both `BIT NOT NULL DEFAULT 1`) decide whether an agent's Actions are _supplied_ as tools, independent of whether the gate would use them. Measurement found this was the missing switch: the Research Agent's prompt says it never does work itself, yet declaring its one action made GPT 5.6-luna use it on 7 of 9 turns against 0 of 9 on the envelope. Declaration turns a dormant capability into an active one and no prompt text can undo it, because the prompt already says never. `metadata/agents/.research-agent.json` sets the agent-level flag to `false` for exactly that reason. `AIAgentRunStep.NativeDualChannel` counts the other half of the same finding: turns that carried a tool call _and_ a complete Loop envelope, where the loop takes the call and discards the envelope silently.

  **Provider repairs found by running it.** Gemini rejects a request whose `contents` do not begin with a user turn, and a Skip-style caller that puts everything in the system instruction sends none — every such run died on a 400 naming `function call turn comes immediately after a user turn`. `geminiMessageSpacing` now prepends a minimal user turn when the first turn is the model's. Anthropic gained a `thinking-config` module so a thinking request and tool declarations no longer contradict each other in the mapping.

  **One step-save defect.** `AIAgentRunStep.StepName` is 255 characters and the loop writes a failure message into it; a 327-character provider error therefore failed the step save, and the run reported "2 step record save(s) failed" while hiding the actual error. `BaseAgent.fitStepName` truncates to the column's declared `MaxLength` read off the entity, so the row saves and the message is still readable.

  **Two toolchain repairs, unrelated to the feature but on its path.** `mj dev workspace` generated a root manifest with a `pnpm` block that pnpm 10.33 ignores — settings have to live in `pnpm-workspace.yaml` — and could not express a consumer-scoped override, so a member repo's own copy of a package lost to another member's `workspace:*`. The generator now emits its settings into the workspace file, pins patched packages to their patch version, and resolves duplicate providers with `parent>child` selectors pointing at the owning member. It also relaxes `strict-peer-dependencies` from `true` to `false` in the process: a mixed workspace resolving published `@mj-biz-apps/*` against linked MJ source now reports its peer gaps and completes, where it previously failed the install on peers no member can fix. Separately, `mj app install` resolved hook modules from the repo root only, which fails whenever the app's packages live in an installed tree or a dev-workspace parent; `ResolveHookModule` now walks the installed app packages, the server/client workspaces and the repo root, and names every base it tried when it fails.

  **Schema ships as one migration.** The seven migrations this work accumulated are consolidated into `V202609122036__v6.1.x__Native_Tool_Calling.sql` — hand-written DDL for all four groups above, then the CodeGen fold, generated from a from-scratch database so the tail reflects `next`'s schema rather than overwriting the procs `next`'s own migrations regenerate. The PostgreSQL counterpart is deferred to the release build, per `migrations/CLAUDE.md`.

### Patch Changes

- 4acaeed: `mj dev workspace` now reads each member's committed `mj-app.json` and registers every
  `packages.client[]` and `packages.shared[]` entry in the generated parent `package.json` as
  `dependencies` at `workspace:*` — the same set, at every role, that the host emits into
  `dynamicPackages.client` and that `mj codegen manifest` turns into imports in an app shell's
  generated class-registrations manifest. Unmet shell-provided peers of those packages are reported
  per shell with the version the parent already pins (found under per-major override keys too), and
  `mj dev workspace doctor` gains a check that a member's declared client packages are linked at the
  parent — scoped to actual workspace members, and skipped until `pnpm install` has run there. Fixes
  a page-load resolve failure that presented with a completely green build (#4364).
- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [099b4d9]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [9864d86]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/aiengine@6.1.0-edge.7
  - @memberjunction/codegen-lib@6.1.0-edge.7
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/open-app-engine@6.1.0-edge.7
  - @memberjunction/sql-converter@6.1.0-edge.7
  - @memberjunction/sqlglot-ts@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ai-cli@6.1.0-edge.7
  - @memberjunction/metadata-sync@6.1.0-edge.7
  - @memberjunction/query-gen@6.1.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.7
  - @memberjunction/testing-cli@6.1.0-edge.7
  - @memberjunction/db-auto-doc@6.1.0-edge.7
  - @memberjunction/cli-core@6.1.0-edge.7
  - @memberjunction/config@6.1.0-edge.7
  - @memberjunction/dynamic-packages@6.1.0-edge.7
  - @memberjunction/installer@6.1.0-edge.7
  - @memberjunction/standards@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- d1d74c2: Open App CodeGen writes `CodeGen_Run_*.sql` (EntityField INSERTs) to the app's `migrations/codegen` when cwd has `mj-app.json`. Running from the MJ repo with `includeSchemas` set to an app schema fails instead of dumping metadata SQL into `MJ/migrations/v*`. If SQLOutput is enabled but no log file is open, metadata SQL is not applied. `--sql-output-dir` overrides the folder.
- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- fd0a019: Follow-ups to the dynamic-package loader (#4199) from testing it end to end:
  - The `mj` CLI's config schema no longer requires `AppName` on hand-authored `dynamicPackages.server[]` entries and accepts every `policy` value the loader accepts, so the README's own examples no longer make `mj migrate` / `mj clean` / `mj app check-updates` abort with a misleading "Database credentials are missing" error.
  - A workspace member found on disk via `mj-app.json` but not yet built is reported as not-found (with the missing entry file named) instead of as a load failure that warned on every command.
  - The standalone `mj-ai` / `mj-testing` provider bootstraps log through a new `StderrDynamicPackagesLogger`, so `--format=json` / `--output=json` stdout is no longer prefixed with loader progress lines.
  - README: scoping examples use `cli:codegen` instead of `cli:migrate` (migrate is a light command that never loads app packages), and mode `none` is documented as skipping the host's generated packages too.

- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [489aecd]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [eb962a1]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [d6e854b]
- Updated dependencies [956f0e0]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [328a98d]
- Updated dependencies [a4bb2f7]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [80fcb61]
- Updated dependencies [cdd25c0]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [ac96bb6]
  - @memberjunction/aiengine@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/codegen-lib@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/metadata-sync@6.1.0-edge.6
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.6
  - @memberjunction/generic-database-provider@6.1.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.6
  - @memberjunction/dynamic-packages@6.1.0-edge.6
  - @memberjunction/ai-cli@6.1.0-edge.6
  - @memberjunction/testing-cli@6.1.0-edge.6
  - @memberjunction/installer@6.1.0-edge.6
  - @memberjunction/open-app-engine@6.1.0-edge.6
  - @memberjunction/db-auto-doc@6.1.0-edge.6
  - @memberjunction/query-gen@6.1.0-edge.6
  - @memberjunction/cli-core@6.1.0-edge.6
  - @memberjunction/sql-converter@6.1.0-edge.6
  - @memberjunction/config@6.1.0-edge.6
  - @memberjunction/sqlglot-ts@6.1.0-edge.6
  - @memberjunction/standards@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- cffd286: Fix five gaps in the agent-first CLI work, found in review.

  **`-f` works again on `mj test *`.** Widening `--format` to the canonical vocabulary had
  swapped in a flag with no short form, so `mj test run -f json` — and the same on `list`,
  `history`, `compare`, `validate`, `suite`, and `regression compare` — started failing with
  "Nonexistent flag". Widening the accepted _values_ must not narrow the accepted
  _spellings_; `-f` is restored on all seven. The `mj ai` family deliberately keeps no `-f`:
  `--format` is new there, and `mj ai audit agent-run` already spends `-f` on `--file`.

  **`mj ai agents run --chat` no longer hangs when spawned.** It went straight into an stdin
  REPL without passing through the interactivity guard. It now refuses up front — before
  loading the AI services — and points at `--prompt`, which does work headlessly.

  **`mj install` fails before it writes anything.** The guard lived in the prompt handler, so
  a non-interactive install got as far as scaffolding files and only then hit the version
  picker it could not answer. A preflight check now refuses at the start, leaving the target
  directory untouched. Relatedly, the CLI no longer registers its interactive prompt bridge
  under `--yes`: it was racing the engine's own auto-resolver safety net and could turn a
  working headless install into an exit(1).

  **Machine output stays machine-readable.** `mj ai actions run --dry-run` printed coloured
  prose regardless of `--format`, and an empty `mj ai agents list` / `actions list` returned
  the sentence "No agents found." even under `--format=json`, which no JSON parser accepts.
  The dry run now renders through the resolved formatter, and an empty list is `[]` in json
  mode while keeping the readable sentence for humans.

  **`mj sync file-reset` validates before it connects.** It opened a database connection and
  loaded the sync engine before checking whether `--sections` or `--all` was supplied, so a
  run missing them paid for a full connection just to be told which flag to pass. All input
  resolution now happens first.

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- 23c2521: Close silent-failure gaps in Open App config writes, class registration, and update checks — and
  fix the first real collision the new class-registration diagnostic found.

  `dynamicPackages` idempotency matched the whole config file rather than the target array, so a
  `shared` package — which must be written to both `server` and `client` — had its client insert
  skipped by the server entry written moments earlier. The package never reached
  `dynamicPackages.client`, so its `@RegisterClass` components were tree-shaken out of the browser
  bundle with no error raised anywhere. The check is now scoped to the target array's body.

  Upgrades were add-only, so `mj.config.cjs` converged on the union of every version ever installed
  and a package dropped in v2 kept being bootstrapped. `PruneDynamicPackagesNotInManifest` now runs
  on the upgrade path, after the adds; surviving entries are left byte-identical so an operator's
  `Enabled: false` is not silently reset, keep-sets are per-array, and an entry shape that cannot be
  parsed is a no-op rather than a guess. A renamed `startupExport` is retargeted in place — keying
  only on package name left the old export name in the config forever, and ServerBootstrap then reads
  `mod[StartupExport]`, gets `undefined`, skips it because it is not a function, and still logs
  `(ran <old name>)`. The add-then-prune order is chosen for the failure case: these are two writes
  to the same files with no rollback between them, and adding first leaves that window holding
  (old ∪ new), so a server that restarts mid-upgrade still finds every entry it needs. Pruning first
  would leave a subset of both versions and the app's registrations would vanish.

  `@RegisterClass` passes `priority = 0`, which routes to the auto-increment branch, so a later
  registration always wins — correct for an inheritance chain, silently wrong for two unrelated
  classes colliding on a key. Only `priority > 0` ever warned, so in practice nothing warned.
  `ClassFactory.Register` now warns naming every prior unrelated registration for that
  `(base class, key)` pair, using a new `AreClassesRelated` that compares by name as well as identity
  so a module loaded through two paths does not read as a collision. Registration behavior is
  unchanged; the warning is diagnostic only. Measured over a realistic MJAPI load — 1,318 real
  registrations across 697 `(base, key)` groups — it fires on exactly one pair, with no false
  positives.

  That one pair was a real bug, fixed here. `MJConversationDetailEntityServer` and
  `MJConversationDetailEntityExtended` both registered for `BaseEntity` under
  `'MJ: Conversation Details'` as siblings, each extending the generated entity directly. The server
  package loads last, so it won outright and the Extended class's `Save`/`Delete` permission gate —
  the check that only a conversation's owner may set `UserRating`/`UserFeedback`, and that a
  non-owner without a resource grant cannot write at all — never ran. The gate is explicitly written
  to run server-side (`ProviderType === 'Database'`), which is exactly where it was being shadowed
  out. `MJConversationDetailEntityServer` now extends `MJConversationDetailEntityExtended`, so the
  edit-flag logic and the permission gate compose instead of one replacing the other. The resolved
  class is unchanged; only its base is.

  `mj app check-updates` dropped the per-repo `TokenMap` that `install` and `upgrade` both use, so
  private repos reported "up to date" forever; dropped each app's `Subpath`, so a multi-app repo
  reported a **sibling app's** version as this app's latest; and let one throwing app kill the sweep
  or vanish from a report that still concluded "All apps are up to date". The loop moved into a
  testable `CheckAppsForUpdates` helper with the version lookup injected, and failures are collected
  per app and reported.

  A lookup that returns no version at all is now reported as `Unresolved` — a third outcome, distinct
  from both an update and a failure — and the green "All apps are up to date" line is printed only
  when every app actually produced an answer. Every app in the list is installed, so it resolved from
  a real ref once; finding no version now means the resolver and the repository disagree. This matters
  because `ListGitHubTags` reads a single page of the GitHub tags API: against
  `MemberJunction/Integrations` (374 tags), the scoped `<subpath>@<semver>` tag line for every
  installed connector sits past page 1, so all nine apps resolve to nothing. Without this, scoping the
  lookup by `Subpath` would have traded a wrong-but-obvious answer for a confident false green.
  Pagination itself is fixed separately in #3353, which should land with or before this.

- ac0275b: Seed the BIT/BOOLEAN registry from the live catalog when baking PostgreSQL migrations. The registry was collected only from the migration set's own baseline, which declares the app's tables and never MJ core's — so an Open App migration seeding `__mj.EntityField` had no type information for `AllowsNull` / `IsVirtual` / `IsPrimaryKey`, emitted bare `0`/`1`, and failed with `column "AllowsNull" is of type boolean but expression is of type integer`, halting the whole bake chain. `--bake-codegen` already requires a live connection, so `information_schema` is now read for the core and app schemas and merged in via the new `MJPostgresTranspiler.addExtraBitColumns()`. Also corrects the registry's type: entries are `[table, column]` pairs (`BitColumnRef`), not the `string[]` the signature claimed — a `"Table.Column"` string would have serialized fine and matched nothing.
- 517d18b: Resolve `${mjSchema}` when converting migrations. `${flyway:defaultSchema}` (the app's own schema) was substituted but `${mjSchema}` (MJ core) was not, so the macro survived into the emitted `.pg.sql` and into the SQL `--bake-codegen` executes against the working database — failing with `relation "${mjSchema}.Entity" does not exist` and halting the entire bake chain at the first migration that referenced core. Adds a `coreSchema` option to `convertMigration` and `IncrementalBaker`, plus a `--core-schema` CLI flag (default `__mj`). The two are deliberately separate values: an Open App names itself with `${flyway:defaultSchema}` and core with `${mjSchema}`, and for every app those differ.
- Updated dependencies [6dbe524]
- Updated dependencies [cffd286]
- Updated dependencies [574008d]
- Updated dependencies [b1b24d7]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [d735407]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [9fe3019]
- Updated dependencies [047a80f]
- Updated dependencies [887ba9c]
- Updated dependencies
- Updated dependencies [d66a26a]
- Updated dependencies [b42c125]
- Updated dependencies [23c2521]
- Updated dependencies [ac0275b]
- Updated dependencies [517d18b]
- Updated dependencies [1d3ab82]
- Updated dependencies [4eb87c5]
- Updated dependencies [8b78695]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/sql-converter@6.1.0-edge.5
  - @memberjunction/ai-cli@6.1.0-edge.5
  - @memberjunction/cli-core@6.1.0-edge.5
  - @memberjunction/aiengine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/codegen-lib@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/open-app-engine@6.1.0-edge.5
  - @memberjunction/sqlglot-ts@6.1.0-edge.5
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.5
  - @memberjunction/generic-database-provider@6.1.0-edge.5
  - @memberjunction/metadata-sync@6.1.0-edge.5
  - @memberjunction/db-auto-doc@6.1.0-edge.5
  - @memberjunction/query-gen@6.1.0-edge.5
  - @memberjunction/testing-cli@6.1.0-edge.5
  - @memberjunction/config@6.1.0-edge.5
  - @memberjunction/installer@6.1.0-edge.5
  - @memberjunction/standards@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- 698aeaf: A statement the converter could not parse now fails the run.

  Two rules write a marker comment into their own output at the point where they knowingly could not produce SQL — `DeclareDmlBlockRule` emits `-- Could not parse: …` and `BatchConverter` emits `-- ERROR converting batch …` — and then return normally. On the legacy `migrate convert` path the batch was therefore counted as `Converted`, so a file that PostgreSQL rejects was reported as `Files: 1 (1 OK, 0 errors)` and the command exited 0. The unusable `.pg.sql` was then committed like any other.

  The markers now live in one place (`CONVERSION_GAP_MARKERS`), the assembled output is scanned for exactly those strings, and matches are counted as `Gaps`. Adding a marker to that list is all a new rule needs to have its gaps reported — an emitter and the scan cannot drift apart, which is the failure mode that made this invisible in the first place.

  `Gaps` is deliberately distinct from `Errors`: an error is a throw the converter CAUGHT and already counted as a failure, while a gap is output it knowingly could not produce, where the rule returned normally and nothing downstream ever learned the file was unusable. An errored batch leaves a marker too, so it is counted in both channels — the scan reports what is actually in the file.

  `decideLegacyConvertExit` fails the run on gaps unless `--allow-gaps` is passed, which finally gives that flag meaning on the legacy path. It never suppresses a caught error, and when both are present the message names both.

- d90a3ea: After each Open App migrate (`mj migrate --schema` and `mj app install`), run the core metadata-heal steps (SQL Server: R\_\_RefreshMetadata members with dependency-ordered view refresh; PostgreSQL: AllowsNull, orphan prune, catalog Sequence). CodeGen inserts new EntityFields at the live BaseView ordinal after parking existing sequences, then `spUpdateExistingEntityFieldsFromSchema` rewrites the entity — Pass 2 after views are current.
- Updated dependencies [e533ce5]
- Updated dependencies [f5e91a7]
- Updated dependencies [4586215]
- Updated dependencies [698aeaf]
- Updated dependencies [8643a3d]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [50860ad]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [6cbed1d]
- Updated dependencies [f4fedab]
- Updated dependencies [7857d8e]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [6b971ab]
- Updated dependencies [0db4f4f]
- Updated dependencies [bae672c]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/aiengine@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/codegen-lib@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/sql-converter@6.1.0-edge.4
  - @memberjunction/open-app-engine@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.4
  - @memberjunction/metadata-sync@6.1.0-edge.4
  - @memberjunction/ai-cli@6.1.0-edge.4
  - @memberjunction/db-auto-doc@6.1.0-edge.4
  - @memberjunction/query-gen@6.1.0-edge.4
  - @memberjunction/generic-database-provider@6.1.0-edge.4
  - @memberjunction/testing-cli@6.1.0-edge.4
  - @memberjunction/cli-core@6.1.0-edge.4
  - @memberjunction/config@6.1.0-edge.4
  - @memberjunction/installer@6.1.0-edge.4
  - @memberjunction/sqlglot-ts@6.1.0-edge.4
  - @memberjunction/standards@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 64bc5dc: New `mj dev workspace` command set: generates the four parent files of the multi-repo Open App dev workspace (`pnpm-workspace.yaml`, `.npmrc`, `package.json`, `turbo.json`) reproducing the manual setup it replaces, with sibling-repo member detection (+ include/exclude), an opt-out `pnpm install` step, a `status` subcommand, and never-overwrite-silently protection (`--force` writes `.bak` backups). App registration into a running host is deliberately out of scope for this MVP.

  Generation also writes a `.mj-dev-workspace.json` sentinel manifest at the parent — the `generatedBy` marker, the files written, and the member repo names, with no timestamp so regenerating an unchanged workspace is byte-identical. `mj dev workspace clean` uses it as proof of ownership: it removes exactly the workspace residue (the four files, the sentinel, `pnpm-lock.yaml`, `node_modules`) and refuses to touch a parent whose sentinel is missing or not ours unless given `--force`, so a hand-made workspace can't be torn down by accident. `--dry-run` lists what would go without deleting, `.bak` backups are always kept, absent paths are reported as already gone rather than failing, and `status` now reports whether a sentinel is present.

  All three commands bind `--dir` to the `MJ_DEV_WORKSPACE_DIR` environment variable, so a shell that exports it once can drive generate/status/clean without repeating the path; an explicit `--dir` still wins, and `status` reports which of flag, environment, or default supplied the directory it used.

  `mj dev usage` joins the progressive-disclosure surface: `dev` now appears in `mj usage`, and the tier-2 command documents each dev command's flags, examples, and runtime expectations — including the rules an agent would otherwise have to guess (the parent must be a plain directory rather than a git repo root, how members are detected, what the sentinel gates, and that a shell declares its own auth-SDK peers). Because the dev commands are plain oclif commands that must stay bootstrap-free rather than `BaseCLIPlugin` plugins, `@memberjunction/cli-core` gains `CLIPluginRegistry.RegisterUsage()` so a command shipping inside the CLI can declare usage without being plugin-backed; plugin-declared usage still wins on a key collision.

  The generated `.npmrc` carries no `public-hoist-pattern[]` block. The 78-entry hoist set the manual setup carried was written for the npm-hoisted era; an attribution audit of all 78 entries against the monorepo found none that still needs hoisting — every package an MJ library imports is declared by that library, and every third-party peer relationship in the set is satisfied by a real declaration, because pnpm's strict layout forced those fixes during the pnpm conversion. The only residue is the auth SDK family, which MJ correctly exposes as `peerDependencies` of `@memberjunction/ng-auth-services` because the choice of provider belongs to the shell; the command now prints that as guidance instead of hoisting the whole family.

- dec0349: New `mj dev workspace doctor`: a read-only health check for a generated cross-repo workspace that prints PASS/WARN/FAIL/SKIP per check and exits non-zero on any failure — including a one-copy census of the parent package store that fails when more than one version of `@angular/core`, `@angular/common`, `@angular/compiler`, `rxjs`, `zone.js`, `@memberjunction/core` or `@memberjunction/global` is installed.
- e5063c5: `mj dev workspace`: generate member globs from each member's own `pnpm-workspace.yaml` instead of a hardcoded `packages/*`. Fixes the silent split-registry failure where MJ's 42 nested globs (248 packages) fell out of the generated workspace and resolved from npm (#3795). Positive globs must be packages-rooted; negation guards are always kept and re-prefixed; a member whose workspace file yields no packages-rooted globs now triggers a loud warning instead of a silent `packages/*` fallback.
- beae186: Follow-up to the Open App client bootstrap fix: number the generated namespace-import aliases off their position in `OPEN_APP_CLIENT_MODULES` rather than off the entry index, so the declared aliases and the array contents share one counter by construction. They agreed before, but nothing pinned that — and any skew between the two emits an array element naming a variable that was never declared, which surfaces as a TS2304 in the host app's build rather than a CLI test failure. Adds regression tests for mixed enabled/disabled entry sets and the all-disabled case, and records in the emitter's docs that the `globalThis` anchor is a deliberate variant of (not the same mechanism as) the `CLASS_REGISTRATIONS` array-spread anchor, and that a package declaring `"sideEffects": false` while self-registering classes is the underlying false declaration this block defends against.
- Updated dependencies [834f8d7]
- Updated dependencies [5ef97ff]
- Updated dependencies [407f2f7]
- Updated dependencies [64bc5dc]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [49f3592]
- Updated dependencies [1fdd5d0]
- Updated dependencies [a788e27]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [2e2879e]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [2741d46]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/aiengine@6.1.0-edge.3
  - @memberjunction/codegen-lib@6.1.0-edge.3
  - @memberjunction/cli-core@6.1.0-edge.3
  - @memberjunction/installer@6.1.0-edge.3
  - @memberjunction/generic-database-provider@6.1.0-edge.3
  - @memberjunction/metadata-sync@6.1.0-edge.3
  - @memberjunction/ai-cli@6.1.0-edge.3
  - @memberjunction/sql-converter@6.1.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.3
  - @memberjunction/testing-cli@6.1.0-edge.3
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.3
  - @memberjunction/open-app-engine@6.1.0-edge.3
  - @memberjunction/db-auto-doc@6.1.0-edge.3
  - @memberjunction/query-gen@6.1.0-edge.3
  - @memberjunction/config@6.1.0-edge.3
  - @memberjunction/sqlglot-ts@6.1.0-edge.3
  - @memberjunction/standards@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [d430fa5]
- Updated dependencies [c49a34a]
- Updated dependencies [255d506]
- Updated dependencies [59def38]
- Updated dependencies [6bb2e1f]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [aa4fbe9]
- Updated dependencies [fccd0b2]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/codegen-lib@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/generic-database-provider@6.1.0-edge.2
  - @memberjunction/open-app-engine@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/aiengine@6.1.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.2
  - @memberjunction/ai-cli@6.1.0-edge.2
  - @memberjunction/metadata-sync@6.1.0-edge.2
  - @memberjunction/query-gen@6.1.0-edge.2
  - @memberjunction/testing-cli@6.1.0-edge.2
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.2
  - @memberjunction/db-auto-doc@6.1.0-edge.2
  - @memberjunction/cli-core@6.1.0-edge.2
  - @memberjunction/config@6.1.0-edge.2
  - @memberjunction/installer@6.1.0-edge.2
  - @memberjunction/sql-converter@6.1.0-edge.2
  - @memberjunction/sqlglot-ts@6.1.0-edge.2
  - @memberjunction/standards@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.1
  - @memberjunction/generic-database-provider@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/open-app-engine@6.1.0-edge.1
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.1
  - @memberjunction/standards@6.1.0-edge.1
  - @memberjunction/ai-cli@6.1.0-edge.1
  - @memberjunction/codegen-lib@6.1.0-edge.1
  - @memberjunction/aiengine@6.1.0-edge.1
  - @memberjunction/db-auto-doc@6.1.0-edge.1
  - @memberjunction/metadata-sync@6.1.0-edge.1
  - @memberjunction/query-gen@6.1.0-edge.1
  - @memberjunction/testing-cli@6.1.0-edge.1
  - @memberjunction/cli-core@6.1.0-edge.1
  - @memberjunction/config@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/installer@6.1.0-edge.1
  - @memberjunction/sql-converter@6.1.0-edge.1
  - @memberjunction/sqlglot-ts@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.
  - **`@memberjunction/scheduled-actions-server`**: drops `@types/axios`, a deprecated stub package that carries no type definitions; its presence made TypeScript auto-include it and then fail to find any types. axios ships its own.

- Updated dependencies
- Updated dependencies [cd520e2]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [8d0d45a]
- Updated dependencies [1100077]
- Updated dependencies [e76b195]
- Updated dependencies [190db45]
  - @memberjunction/standards@6.1.0-edge.0
  - @memberjunction/codegen-lib@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.0
  - @memberjunction/generic-database-provider@6.1.0-edge.0
  - @memberjunction/ai-cli@6.1.0-edge.0
  - @memberjunction/testing-cli@6.1.0-edge.0
  - @memberjunction/aiengine@6.1.0-edge.0
  - @memberjunction/server-bootstrap-lite@6.1.0-edge.0
  - @memberjunction/metadata-sync@6.1.0-edge.0
  - @memberjunction/open-app-engine@6.1.0-edge.0
  - @memberjunction/query-gen@6.1.0-edge.0
  - @memberjunction/db-auto-doc@6.1.0-edge.0
  - @memberjunction/cli-core@6.1.0-edge.0
  - @memberjunction/config@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/installer@6.1.0-edge.0
  - @memberjunction/sql-converter@6.1.0-edge.0
  - @memberjunction/sqlglot-ts@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-cli@6.0.0
  - @memberjunction/codegen-lib@6.0.0
  - @memberjunction/db-auto-doc@6.0.0
  - @memberjunction/generic-database-provider@6.0.0
  - @memberjunction/metadata-sync@6.0.0
  - @memberjunction/open-app-engine@6.0.0
  - @memberjunction/query-gen@6.0.0
  - @memberjunction/sqlserver-dataprovider@6.0.0
  - @memberjunction/server-bootstrap-lite@6.0.0
  - @memberjunction/testing-cli@6.0.0
  - @memberjunction/cli-core@6.0.0
  - @memberjunction/config@6.0.0
  - @memberjunction/installer@6.0.0
  - @memberjunction/sql-converter@6.0.0
  - @memberjunction/sqlglot-ts@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/codegen-lib@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-cli@5.51.0
  - @memberjunction/server-bootstrap-lite@5.51.0
  - @memberjunction/db-auto-doc@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/metadata-sync@5.51.0
  - @memberjunction/open-app-engine@5.51.0
  - @memberjunction/query-gen@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/testing-cli@5.51.0
  - @memberjunction/cli-core@5.51.0
  - @memberjunction/config@5.51.0
  - @memberjunction/installer@5.51.0
  - @memberjunction/sql-converter@5.51.0
  - @memberjunction/sqlglot-ts@5.51.0

## 5.50.0

### Patch Changes

- ae992d2: fix(migrate-convert): stop `mj migrate convert` silently dropping statements and emitting empty PG migrations while reporting success (#3252)

  The split-and-regenerate converter could emit empty or broken `.pg.sql` migrations while printing `unhandled stmts: 0` and exiting 0. Three independent root causes are fixed at the dialect, classifier, and bake-path layers:
  - **RC1 — block-less `IF NOT EXISTS(...) CREATE INDEX ...;`** (the v5.49 FK-index shape) fell through to sqlglot, parsed as `exp.IfBlock`, and emitted a bare `;` with no gap reported. The `IF-EXISTS` envelope now captures a block-less guard's single governed statement (so `sys.indexes`/`columns`/`tables` guards translate to the same `DO $$ … pg_indexes … END IF $$` as the `BEGIN…END` form), an `exp.If`/`exp.IfBlock` guard plus an EMPTY-EMISSION postcondition report any node that renders to nothing instead of dropping it, and an inline named `DEFAULT` constraint (`CONSTRAINT [DF_x] DEFAULT (75)` — invalid PG) has its name stripped.
  - **RC2 — a hand-written trigger classified as a CodeGen object and silently dropped** (the file reported a clean `converted` with empty T-SQL). The bare `trg` alternative was removed from the CodeGen-name convention (ledger-verified safe), and an unbannered file now requires a `vw*`/`sp*`/`fn*` object before flipping into statement-mode, so a lone trigger/index can't route a hand-authored file into the drop path.
  - **RC3 — the `--bake-codegen` path applied gappy SQL to the working DB and crashed with zero artifacts.** Forward-mode baking now gates on conversion gaps before touching the working DB, the CLI halts at the first bake-mode gap with a guaranteed non-zero exit, forces a `.needs-hand` artifact for any gap, writes an artifact (never a bare error) on any failure, and rejects `--allow-gaps` together with `--bake-codegen`.

  Adds a soft statement-accounting reconciliation: the dialect self-checks `parsed == emitted + unhandled + dropped` (surfacing an `ACCOUNTING-LEAK` gap, never raising), and each conversion carries a coarse source→output reconciliation that flags substantive T-SQL producing empty output. Validated by a full-ledger sweep over all 201 v5 migrations: zero crashes, zero accounting leaks, zero bare-`;` bodies, zero reconciliation false-positives.

- a7dfaf5: fix(open-app): detect the workspace layout and write config to every file a consumer loads (#3270, #3271)

  `mj app install` could complete — or report success — while leaving an app that never actually loads. Two causes, both in the install's `[Packages]` / `[Config]` steps.

  **#3270 — workspace layout.** The installer defaulted to the monorepo paths (`packages/MJAPI`, `packages/MJExplorer`), but `mj install` scaffolds a distribution under `apps/`. Installing onto a host created by MJ's own installer failed with `Could not read package.json at <root>/packages/MJAPI/package.json: ENOENT`, and it failed _after_ schema creation and migrations had committed, leaving the app recorded with `Status='Error'`. Both paths are now probed (`packages/…`, then `apps/…`) via a shared `workspace-paths` module, so a plain `mj app install` works on either layout with no configuration; an explicit `openApps.serverPackagePath` / `clientPackagePath` still wins.

  **#3271 — config write target.** Config edits went to a single file: the server workspace's `mj.config.cjs` when present, else the repo root. But the `dynamicPackages.client` array is consumed by `mj codegen manifest --open-app-client-bootstrap`, which resolves config from the _client_ workspace and so never sees a server-workspace config; and a container / App Service deployment that ships only the root config never sees the `server` entry. Either way the miss is silent: the client bootstrap reports `0 client packages wired` so the app's `@RegisterClass` decorators never fire, and a deployed API loads no server package at all — its GraphQL schema lacks every one of the app's types while `__mj.OpenApp` still reports the app `Active`. All config writes (`dynamicPackages`, `entityPackageName`, `excludeSchemas`) now target **every** `mj.config.cjs` a consumer may load. Entry insertion is idempotent, so a config that already has the entry is unchanged.

  A file that genuinely cannot be edited — most commonly the distribution's `module.exports = require('../../mj.config.cjs')` re-export, which has no object literal to insert into — is now reported as a warning instead of failing the install, since it re-exports the root config that _did_ get written. The install fails only when no config could be updated. `ConfigOperationResult` gains an optional `Warnings` field and the orchestrator surfaces them via `OnWarn`.

- 284de20: Fix TS4111 in the Open App client manifest so MJExplorer can build when Open Apps are present

  `mj codegen manifest --open-app-client-bootstrap` emitted its `globalThis` anchor using dot
  access on a property that comes from an index signature (`globalThis` is cast to
  `Record<string, unknown>`). Consumers compile that generated file under their own tsconfig, and
  MJExplorer sets `noPropertyAccessFromIndexSignature: true` — so the generated manifest failed to
  type-check and the Explorer build exited 1 having emitted zero JS. `ng serve` printed
  "Watch mode enabled" after the error and then served nothing, which made it easy to misread as a
  working dev server.

  The anchor now uses bracket access. Runtime behavior is unchanged — JavaScript draws no
  distinction between dot- and bracket-written properties — and bracket access is valid under every
  strictness configuration, so no consumer is made worse.

  This affected any installation with at least one Open App in `dynamicPackages.client`, whether
  installed via `mj app install` or dev-linked. MJ core has none, which is why its CI never
  generated the line and never type-checked it.

  The regression escaped because the generator's test asserted the emitted _string_ — it passed
  precisely because the text matched, while that text did not compile in the consumer. The test
  now type-checks the generated output under `noPropertyAccessFromIndexSignature` instead, so a
  type error in generated code fails here rather than in a downstream build.

- d5904e3: `mj migrate` now prints the batch context Skyway already collects when a migration fails: the batch number and its line range in the script, how many batches applied before it, and either the lines matched to identifiers named in the error or a preview of the failing batch SQL. Previously only `Error.message` was shown, so a failure in a large generated migration gave a line range with no way to see what was in it.
- df50da3: Fix Open App client packages being tree-shaken out of production MJExplorer builds. `mj codegen manifest --open-app-client-bootstrap` emitted bare side-effect imports (`import '<pkg>';`), which bundlers legally drop when the imported package declares `"sideEffects": false` — the default for any Angular library built with ng-packagr. The package's module-scope `@RegisterClass(...)` calls then never ran, so its resource/view components were silently absent from the build with no error. The block now emits referenced namespace imports collected into an exported `OPEN_APP_CLIENT_MODULES` array, anchored by a `globalThis` assignment so the reference survives dead-code elimination regardless of how the host app consumes the manifest. Disabled entries, idempotency, and stale-block replacement are unchanged.
- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [623dfc5]
- Updated dependencies [54a037f]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [ae992d2]
- Updated dependencies [f749574]
- Updated dependencies [a7dfaf5]
- Updated dependencies [d79dd11]
- Updated dependencies [deb02b4]
- Updated dependencies [918563e]
- Updated dependencies [45d762d]
- Updated dependencies [aa491dc]
- Updated dependencies [0ba33b3]
- Updated dependencies [76c0ffb]
- Updated dependencies [dd04a24]
  - @memberjunction/core@5.50.0
  - @memberjunction/server-bootstrap-lite@5.50.0
  - @memberjunction/codegen-lib@5.50.0
  - @memberjunction/sqlglot-ts@5.50.0
  - @memberjunction/sql-converter@5.50.0
  - @memberjunction/open-app-engine@5.50.0
  - @memberjunction/config@5.50.0
  - @memberjunction/db-auto-doc@5.50.0
  - @memberjunction/metadata-sync@5.50.0
  - @memberjunction/ai-cli@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/query-gen@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/testing-cli@5.50.0
  - @memberjunction/cli-core@5.50.0
  - @memberjunction/installer@5.50.0

## 5.49.0

### Patch Changes

- 70c658c: Add configurable startup mode ('full' | 'task') for fast CLI/script boot. StartupManager.Startup() accepts startup options; 'task' mode skips all @RegisterForStartup engine pre-warm (engines lazy-load on first touch) while 'full' preserves existing behavior. Mode resolves via a shared four-level precedence chain (MJ_STARTUP_MODE env var > programmatic option > mj.config.cjs startup.mode > entry-point default). MJAPI defaults to 'full'; MJCLI, mj-sync, and CodeGen default to 'task'. Measured 14x CPU reduction on mj sync validate.
- Updated dependencies [486b276]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [a7733a9]
- Updated dependencies [3b23275]
- Updated dependencies [505c8b5]
- Updated dependencies [ebe5b88]
- Updated dependencies [6c910ef]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [38c69a6]
- Updated dependencies [7d6e8fb]
- Updated dependencies [b64efd1]
- Updated dependencies [d23aa89]
- Updated dependencies [85575cf]
- Updated dependencies [04cdd67]
- Updated dependencies [38c220c]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [fc1c693]
- Updated dependencies [70c658c]
  - @memberjunction/codegen-lib@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/server-bootstrap-lite@5.49.0
  - @memberjunction/sql-converter@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/testing-cli@5.49.0
  - @memberjunction/metadata-sync@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/ai-cli@5.49.0
  - @memberjunction/db-auto-doc@5.49.0
  - @memberjunction/open-app-engine@5.49.0
  - @memberjunction/query-gen@5.49.0
  - @memberjunction/cli-core@5.49.0
  - @memberjunction/config@5.49.0
  - @memberjunction/installer@5.49.0
  - @memberjunction/sqlglot-ts@5.49.0

## 5.48.0

### Patch Changes

- c798b90: Declare `@memberjunction/cli` as a devDependency of the MJExplorer and MJAPI apps so their `prebuild` invocation of `mj codegen manifest` always runs against a built CLI. Without the edge, turbo's affected-package PR filtering (`--filter=...[origin/next]`) never selected or ordered the CLI build, leaving the workspace `mj` bin an empty oclif shell — `Error: command codegen:manifest not found` — and MJExplorer's build then failed hard (TS2307) because its generated class-registrations manifest is gitignored and has no committed fallback. The apps themselves are unpublished (`mj_*` is changeset-ignored); this entry records the CLI-consumption contract fix in the release notes.
- Updated dependencies [09e1b4b]
- Updated dependencies [a94bd16]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/open-app-engine@5.48.0
  - @memberjunction/codegen-lib@5.48.0
  - @memberjunction/metadata-sync@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-cli@5.48.0
  - @memberjunction/db-auto-doc@5.48.0
  - @memberjunction/query-gen@5.48.0
  - @memberjunction/server-bootstrap-lite@5.48.0
  - @memberjunction/testing-cli@5.48.0
  - @memberjunction/cli-core@5.48.0
  - @memberjunction/config@5.48.0
  - @memberjunction/installer@5.48.0
  - @memberjunction/sql-converter@5.48.0
  - @memberjunction/sqlglot-ts@5.48.0

## 5.47.0

### Patch Changes

- 073842c: Fix `spawn E2BIG` in PostgreSQL migration conversion. The cross-file BIT-column
- Updated dependencies [073842c]
- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [92ecbf8]
- Updated dependencies [f4dce92]
- Updated dependencies [f9f60d7]
- Updated dependencies [936a286]
- Updated dependencies [bfd0de1]
  - @memberjunction/sqlglot-ts@5.47.0
  - @memberjunction/core@5.47.0
  - @memberjunction/open-app-engine@5.47.0
  - @memberjunction/codegen-lib@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/sql-converter@5.47.0
  - @memberjunction/ai-cli@5.47.0
  - @memberjunction/db-auto-doc@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/metadata-sync@5.47.0
  - @memberjunction/query-gen@5.47.0
  - @memberjunction/server-bootstrap-lite@5.47.0
  - @memberjunction/testing-cli@5.47.0
  - @memberjunction/cli-core@5.47.0
  - @memberjunction/config@5.47.0
  - @memberjunction/installer@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
  - @memberjunction/core@5.46.0
  - @memberjunction/open-app-engine@5.46.0
  - @memberjunction/ai-cli@5.46.0
  - @memberjunction/codegen-lib@5.46.0
  - @memberjunction/db-auto-doc@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/metadata-sync@5.46.0
  - @memberjunction/query-gen@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/server-bootstrap-lite@5.46.0
  - @memberjunction/testing-cli@5.46.0
  - @memberjunction/cli-core@5.46.0
  - @memberjunction/config@5.46.0
  - @memberjunction/installer@5.46.0
  - @memberjunction/sql-converter@5.46.0
  - @memberjunction/sqlglot-ts@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ai-cli@5.45.1
- @memberjunction/codegen-lib@5.45.1
- @memberjunction/query-gen@5.45.1
- @memberjunction/server-bootstrap-lite@5.45.1
- @memberjunction/generic-database-provider@5.45.1
- @memberjunction/sqlserver-dataprovider@5.45.1
- @memberjunction/metadata-sync@5.45.1
- @memberjunction/db-auto-doc@5.45.1
- @memberjunction/testing-cli@5.45.1
- @memberjunction/cli-core@5.45.1
- @memberjunction/config@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/installer@5.45.1
- @memberjunction/open-app-engine@5.45.1
- @memberjunction/sql-converter@5.45.1
- @memberjunction/sqlglot-ts@5.45.1

## 5.45.0

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- 037f3af: Fix: honor the configured request timeout on the MetadataSync/OpenApp provider pool. `mj app remove` (and other `mj app …` / `mj sync` commands sharing this provider) built the SQL Server connection without `requestTimeout`, so it silently fell back to mssql's 15s default — dropping a large app schema could time out regardless of `dbRequestTimeout` config. The configured value now flows through `toMJConfig` → `MJConfig.dbRequestTimeout` → the mssql pool's `requestTimeout` (and the PostgreSQL client's `statement_timeout` for parity). When unset, each driver's own default still applies.
- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [e370816]
- Updated dependencies [037f3af]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [b18fcd0]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/server-bootstrap-lite@5.45.0
  - @memberjunction/metadata-sync@5.45.0
  - @memberjunction/open-app-engine@5.45.0
  - @memberjunction/codegen-lib@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/ai-cli@5.45.0
  - @memberjunction/db-auto-doc@5.45.0
  - @memberjunction/query-gen@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/testing-cli@5.45.0
  - @memberjunction/cli-core@5.45.0
  - @memberjunction/config@5.45.0
  - @memberjunction/installer@5.45.0
  - @memberjunction/sql-converter@5.45.0
  - @memberjunction/sqlglot-ts@5.45.0

## 5.44.0

### Patch Changes

- 7119e17: Defer the DB-provider import in the MJCLI `postrun` hook so light commands no longer eagerly load the sqlserver-dataprovider/metadata-sync/core stack (~2.7s warm, far more cold). The import is now gated on `app:*` commands (the only ones that open a connection pool), fixing the deterministic `claude-pack` subprocess test spawn-timeout that was failing the unit-test CI gate on every PR.
- Updated dependencies [5396d90]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6cf6c43]
- Updated dependencies [e315b2f]
- Updated dependencies [6f74b17]
- Updated dependencies [2f9b863]
  - @memberjunction/core@5.44.0
  - @memberjunction/server-bootstrap-lite@5.44.0
  - @memberjunction/codegen-lib@5.44.0
  - @memberjunction/open-app-engine@5.44.0
  - @memberjunction/ai-cli@5.44.0
  - @memberjunction/query-gen@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/metadata-sync@5.44.0
  - @memberjunction/testing-cli@5.44.0
  - @memberjunction/db-auto-doc@5.44.0
  - @memberjunction/cli-core@5.44.0
  - @memberjunction/config@5.44.0
  - @memberjunction/installer@5.44.0
  - @memberjunction/sql-converter@5.44.0
  - @memberjunction/sqlglot-ts@5.44.0

## 5.43.0

### Minor Changes

- 9200b13: feat(open-app): connector-extraction modality — multi-app repos, in-repo subpath, teardown, and `OpenApp.Subpath`

  Adds the Open-App capabilities needed to ship vendor connectors as installable apps from a single multi-app repo (e.g. `MemberJunction/Integrations`):
  - **Multi-app repos via in-repo subpath** — `mj app install <repo>/<subpath>` resolves a per-app manifest under a subdirectory; scoped-tag version resolution (`<subpath>@<version>`) per app.
  - **`OpenApp.Subpath` column** (migration + CodeGen) persists which in-repo directory an app installed from, so upgrade/remove re-fetch the right manifest.
  - **Remove-time teardown** (`migrations.teardownDirectory`) — retires the rows an app's seed migrations wrote into the shared core schema (`__mj` Integration/IO/IOF/Action), which dropping the app's own schema cannot reach. Platform-aware (`-pg` on Postgres) + subpath-aware.
  - **Array-form `dependencies`** accepted in the manifest (normalized to a record), so apps that ship `dependencies` as an array of `{ name, repository, versionRange }` validate and install.

### Patch Changes

- a95ef89: fix(open-app): `mj app` runtime-load + lifecycle correctness, plus installer/Explorer fixes

  The next-applicable subset of the OpenApp lifecycle audit — runtime-load and install/upgrade/remove correctness — across four packages:
  - **`@memberjunction/open-app-engine`.** Makes an installed Open App actually take effect and the lifecycle reversible/repeatable: installed server packages load at boot from `dynamicPackages.server[]` (and their generated GraphQL resolvers enter the live schema), and installed client packages are recorded in `dynamicPackages.client[]`; install status + reinstall correctness (npm-install failure leaves the app `Disabled` not falsely `Active`; an `Error`-state app is reinstallable; rollback drops only a schema we created; migrations baseline so a `V1` migration is never skipped); atomic upgrade dependency rewrite; and remove data-safety (DB-first ordering, co-tenant shared-schema guard, and metadata cleanup committed in one transaction on PostgreSQL). Also removes an app's **own `Application` row on uninstall** — an app's metadata-sync migration registers an `Application` (fixed UUID) grouping its entities; removal previously left it orphaned, so a reinstall's migration re-`INSERT`ed the same UUID and failed on `PK_Application_ID`. Removal now deletes an Application **wholly owned** by the removed schema (best-effort, after the atomic metadata commit; an Application that also groups other apps' entities, or one with user-added dependents, is left intact and reused). +unit tests.
  - **`@memberjunction/cli`.** The Open App client load mechanism now lives in distributed packages instead of bespoke MJExplorer files. `mj codegen manifest` gains `--open-app-client-bootstrap`: after generating the class-registrations manifest, it appends a managed, idempotent block of side-effect imports — one per installed Open App client package recorded in `dynamicPackages.client[]` — so the apps' `@RegisterClass` decorators run when the client bundle loads. The block is rebuilt on every run, so it tracks install/remove/enable/disable (each of which edits `dynamicPackages.client`). This lets MJExplorer drop its hand-written `ensure-open-app-bootstrap.mjs` script, the separate generated bootstrap file, and the extra `app.module.ts` import — keeping the app paper-thin (changes there don't auto-distribute like npm packages). +unit tests for the pure block transform.
  - **`@memberjunction/installer`.** The configure phase wrote a real `.env` (DB credentials, API keys) but emitted no `.gitignore`, so a freshly scaffolded project could commit secrets via `git init && git add .`. It now guarantees a `.gitignore` ignoring `.env`/`.env.*` (keeping `.env.example`); idempotent — appends only missing entries, never rewriting user lines.
  - **`@memberjunction/ng-explorer-app`.** Fixes an MJExplorer login crash where `MJNotificationService.Instance` was read before DI constructed the singleton (surfaced by magic-link's instant, no-redirect login) — the service is now injected into `MJExplorerAppComponent` so it's constructed before `handleLogin` runs.

- Updated dependencies [40eb4e0]
- Updated dependencies [d94275b]
- Updated dependencies [fe89e68]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [a95ef89]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/codegen-lib@5.43.0
  - @memberjunction/open-app-engine@5.43.0
  - @memberjunction/installer@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/ai-cli@5.43.0
  - @memberjunction/db-auto-doc@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/metadata-sync@5.43.0
  - @memberjunction/query-gen@5.43.0
  - @memberjunction/server-bootstrap-lite@5.43.0
  - @memberjunction/testing-cli@5.43.0
  - @memberjunction/cli-core@5.43.0
  - @memberjunction/sql-converter@5.43.0
  - @memberjunction/config@5.43.0
  - @memberjunction/sqlglot-ts@5.43.0

## 5.42.0

### Minor Changes

- d4c12e5: Add MJ Claude Pack: a curated bundle of `CLAUDE.md` guidance, slash commands, and skills that ships with every MemberJunction install for users of Claude Code.

  New CLI commands:
  - `mj install:claude` — installs the pack into the current directory, preserving any user content above and below the managed CLAUDE.md markers. Supports `--from <path>` for offline installs and `--dry-run` to preview.
  - `mj update:claude` — refreshes the pack to the latest version published with the MJ major you're on. Supports `--check`, `--refresh-commands`, and `--refresh-skills` for selective updates.

  `mj doctor` gains a `claude-pack` check group (5 checks: managed-block presence, VERSION file, MANIFEST integrity, managed-file hash drift, SessionStart hook wired). "No pack installed" surfaces as info, not warn — the pack is optional.

  New public API:
  - `@memberjunction/installer` exports `FileSystemAdapter.ReadBytes()` for binary file reads (used by the pack doctor's hash checks).

  The pack is shipped via three paths: (1) auto-included in `mj install` and `mj bundle` via the `DistributionAssembler` sparse-checkout (replaces the legacy bootstrap-ZIP injection retired by PR #2725; opt out with `--no-claude-pack`), (2) installed onto an existing project via `mj install:claude` against a remote fetch from `raw.githubusercontent.com`, (3) refreshed via the SessionStart hook helper that nags when a newer version is available.

  **Two post-M10 follow-ups from end-to-end testing against a real distribution install:**
  - `mj install:claude` / `mj update:claude` now detect the MJ major (and full semver) by walking `apps/*/package.json` and `packages/*/package.json` when the root `package.json` is a workspace shell with no direct `@memberjunction/*` deps. Distribution-style installs put @mj deps under `apps/MJAPI` and `apps/MJExplorer`, so the previous root-only detection required every distribution-install user to pass `--major <N>` manually. Source-style monorepo checkouts and simple consumer projects are unaffected (they hit the root-level path first, exactly as before).
  - The `InstallResult` (and `--json` output, §7.5) now has a `notes: string[]` field alongside `warnings`. "Pack is up to date" and "Update available: v… → v…" report as `notes` (informational); `warnings` is reserved for states the caller may want to act on (no local pack, customized file would be overwritten, malformed managed block). Both arrays are always present, so downstream JSON consumers can iterate without optional-chaining.

### Patch Changes

- 8f7260b: Add inline CodeGen baking for PostgreSQL migrations (`mj migrate convert --bake-codegen` and `mj migrate rebake`) plus a one-time PG CodeGen cutover migration and a repeatable `EntityField.AllowsNull` self-heal, enabling codegen-free PostgreSQL deploys (`mj migrate` + `mj sync push`, no `mj codegen`).
- eea5b15: Split-and-regenerate PostgreSQL migration pipeline: regenerate the machine-generated bulk of each migration and transpile only hand-authored DDL via AST-based SQLGlot dialect transforms, replacing the brittle regex-based pg-migrate path. Adds statement-level classification for unbannered baselines and end-to-end AST transforms covering the remaining DDL edge cases.
- 34152e1: Pluggable mj CLI with AI agent and automation friendly output: new cli-core package (BaseCLIPlugin + runtime host), json formatting for machine readable output and two tier progressive disclosure. with per-command runtime/timeout hints, and a fix for sync/push/pull hanging on DB-pool teardown after emitting results
- Updated dependencies [9b9b484]
- Updated dependencies [a72af01]
- Updated dependencies [d4c12e5]
- Updated dependencies [5ada858]
- Updated dependencies [ded7a20]
- Updated dependencies [6ac8ca4]
- Updated dependencies [63d7610]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [8f7260b]
- Updated dependencies [0fa3cbc]
- Updated dependencies [eea5b15]
- Updated dependencies [34152e1]
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/server-bootstrap-lite@5.42.0
  - @memberjunction/metadata-sync@5.42.0
  - @memberjunction/installer@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/codegen-lib@5.42.0
  - @memberjunction/open-app-engine@5.42.0
  - @memberjunction/db-auto-doc@5.42.0
  - @memberjunction/sql-converter@5.42.0
  - @memberjunction/sqlglot-ts@5.42.0
  - @memberjunction/cli-core@5.42.0
  - @memberjunction/ai-cli@5.42.0
  - @memberjunction/query-gen@5.42.0
  - @memberjunction/testing-cli@5.42.0
  - @memberjunction/config@5.42.0

## 5.41.0

### Minor Changes

- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- a69b0fa: Fix CodeGen SP generation for PK-only entities, fix mj sync push exit code on failure, and use GetSystemUser for API Key scope checks
- efb5381: chore(cli): bump Skyway dependencies (skyway-core, skyway-postgres, skyway-sqlserver) to ^0.6.2
- Updated dependencies [8fd6f59]
- Updated dependencies [a69b0fa]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/codegen-lib@5.41.0
  - @memberjunction/metadata-sync@5.41.0
  - @memberjunction/server-bootstrap-lite@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-cli@5.41.0
  - @memberjunction/db-auto-doc@5.41.0
  - @memberjunction/open-app-engine@5.41.0
  - @memberjunction/query-gen@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/testing-cli@5.41.0
  - @memberjunction/config@5.41.0
  - @memberjunction/installer@5.41.0
  - @memberjunction/sql-converter@5.41.0

## 5.40.2

### Patch Changes

- 3da89ef: Add configurable CORS origins and opt-in rate limiting to MJ Server, add client-side permission evaluation for component artifacts, and fix CI publish failures in light-command and db-auto-doc bootstrap
- Updated dependencies [3da89ef]
  - @memberjunction/db-auto-doc@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/ai-cli@5.40.2
  - @memberjunction/codegen-lib@5.40.2
  - @memberjunction/metadata-sync@5.40.2
  - @memberjunction/server-bootstrap-lite@5.40.2
  - @memberjunction/query-gen@5.40.2
  - @memberjunction/testing-cli@5.40.2
  - @memberjunction/config@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/installer@5.40.2
  - @memberjunction/open-app-engine@5.40.2
  - @memberjunction/sql-converter@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-cli@5.40.1
  - @memberjunction/codegen-lib@5.40.1
  - @memberjunction/db-auto-doc@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/metadata-sync@5.40.1
  - @memberjunction/open-app-engine@5.40.1
  - @memberjunction/query-gen@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/server-bootstrap-lite@5.40.1
  - @memberjunction/testing-cli@5.40.1
  - @memberjunction/config@5.40.1
  - @memberjunction/installer@5.40.1
  - @memberjunction/sql-converter@5.40.1

## 5.40.0

### Patch Changes

- 9233802: Convert and validate the consolidated baseline in the PostgreSQL migration pipeline. GrantRule now skips `GRANT CONNECT` (no PG equivalent) and ProcedureToFunctionRule skips CRUD sprocs whose `RETURNS SETOF` view is a deprecated/orphaned entity view — both emit `-- SKIPPED (INTENTIONAL)` markers instead of apply-failing SQL. Fix the MJCLI baseline roundtrip's PG conversion (it called nonexistent `--input/--output` flags) and correct the migrate-convert baseline JSDoc.
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [9233802]
  - @memberjunction/core@5.40.0
  - @memberjunction/codegen-lib@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/server-bootstrap-lite@5.40.0
  - @memberjunction/sql-converter@5.40.0
  - @memberjunction/ai-cli@5.40.0
  - @memberjunction/db-auto-doc@5.40.0
  - @memberjunction/metadata-sync@5.40.0
  - @memberjunction/open-app-engine@5.40.0
  - @memberjunction/query-gen@5.40.0
  - @memberjunction/testing-cli@5.40.0
  - @memberjunction/config@5.40.0
  - @memberjunction/installer@5.40.0

## 5.39.0

### Patch Changes

- 361eb4c: Azure-safe principal creation in baseline emitter, plus a freshly-generated v5.38.x baseline (`B202605291452__v5.38.x__Baseline.sql`).
  - `emitPrincipals` now wraps cross-database `master.*` lookups inside `sp_executesql N'...'` string literals so Azure SQL's submission-time parser can't reject the batch. The `SERVERPROPERTY('EngineEdition') = 5` check sets `@associate = 1` on Azure, so the `master.dbo.syslogins` path never executes there — but only the dynamic-SQL wrapper prevents the parser from rejecting the batch before the IF can short-circuit it.
  - New emitter test (`keeps cross-DB references inside string literals (Azure-safe)`) strips quoted literals from the emitted SQL and asserts zero `master.*` references survive outside string literals — regressions surface immediately.
  - New v5.38.x baseline ships with the fix: 0 `master.*` refs outside string literals, 4 `sp_executesql` wrappers (one per SQL user), byte-equivalent to a V-stack-built source DB (0 object/row diffs across 46,432 rows). Previously published v5.34.x and v5.37.x baselines are intentionally untouched — Skyway auto-picks the latest baseline for fresh installs.

- cd4f6e7: Remote distribution fetch for `mj install`, plus a new `mj bundle` command.
  - `mj install` (distribution mode) now blobless-sparse-checks-out the source at the resolved tag and assembles the distribution layout on demand, replacing the committed bootstrap zip.
  - New `mj bundle` builds a self-contained distribution zip for offline/air-gapped installs. `--with-migrations` ships both the SQL Server (`migrations/`) and PostgreSQL (`migrations-pg/`) trees by default; `--db-platform sqlserver|postgresql` narrows to one.
  - `mj migrate` fetches only the migration slice it needs. It first reads the database's current version from the Skyway history table and chooses accordingly: a **fresh** database gets `baseline + tail`, while an **existing** database is upgraded with the versioned migrations _after_ its current version (no baseline) — fixing a gap where upgrading a database that sits below a newer baseline silently skipped the intermediate migrations. The detected version is shown in the CLI output.
  - `mj migrate` also runs a TLS-aware connection preflight (also available standalone via `--check-connection`) that surfaces an actionable hint — e.g. set `DB_TRUST_SERVER_CERTIFICATE=1` for a self-signed cert — instead of a cryptic mid-migration error.
  - The installer-generated MJExplorer environment files are emitted `as const` so union fields keep their literal types.

- Updated dependencies [26761b8]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [eaee99f]
- Updated dependencies [2d1b4e1]
- Updated dependencies [3c53858]
- Updated dependencies [db4addf]
- Updated dependencies [ae74fd5]
- Updated dependencies [9bc2916]
- Updated dependencies [cd4f6e7]
- Updated dependencies [a101a34]
  - @memberjunction/metadata-sync@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/server-bootstrap-lite@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/codegen-lib@5.39.0
  - @memberjunction/installer@5.39.0
  - @memberjunction/ai-cli@5.39.0
  - @memberjunction/db-auto-doc@5.39.0
  - @memberjunction/open-app-engine@5.39.0
  - @memberjunction/query-gen@5.39.0
  - @memberjunction/testing-cli@5.39.0
  - @memberjunction/config@5.39.0
  - @memberjunction/sql-converter@5.39.0

## 5.38.0

### Patch Changes

- 67d6562: Add full-stack MJ Explorer regression test suite — Docker-based runner with Computer Use engine, parallel workers via HeadlessBrowserEngine, bacpac mode, standalone compose for external use, and `mj test regression init` templates (remote-mj, generic-web, bring-your-own-app, static-file-server). Includes ephemeral workspace guard for cross-test isolation and stabilizes the suite at 25/25.
- 748b2e7: Add deterministic baseline migration toolchain (`mj baseline build` / `compare` / `roundtrip`): introspects + emits the full MSSQL schema (tables, views, procedures, functions, triggers, UDTs, extended properties, database principals, role memberships, and object/schema/type/database permissions) with proven byte-equivalence via the row-by-row comparator. AUTO within-major rebaseline mode derives `Major.Minor` and a `latestV+1m` timestamp from the source migrations directory. Ships with workbench end-to-end script and a `/create-new-baseline-migration` slash-command driver.
- 48dc77a: Add full-stack regression test suite for MJ Explorer driven by the Computer Use engine. New `Drag` browser action with smooth multi-step mouse motion, parallel browser worker contexts shared across tests with auto-rotation after 20 uses, JSON-on-disk run comparison via `mj test compare --from-json`, and `--dry-run` / `--parallel` / `--flaky-check` flags on the testing CLI.
- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [67d6562]
- Updated dependencies [4ee0b06]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [21d967f]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [48dc77a]
- Updated dependencies [ebb0e3d]
  - @memberjunction/metadata-sync@5.38.0
  - @memberjunction/testing-cli@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/db-auto-doc@5.38.0
  - @memberjunction/codegen-lib@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/open-app-engine@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/query-gen@5.38.0
  - @memberjunction/server-bootstrap-lite@5.38.0
  - @memberjunction/ai-cli@5.38.0
  - @memberjunction/sql-converter@5.38.0
  - @memberjunction/config@5.38.0
  - @memberjunction/installer@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [464f30c]
- Updated dependencies [baf3032]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/server-bootstrap-lite@5.37.0
  - @memberjunction/codegen-lib@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/ai-cli@5.37.0
  - @memberjunction/db-auto-doc@5.37.0
  - @memberjunction/metadata-sync@5.37.0
  - @memberjunction/query-gen@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/open-app-engine@5.37.0
  - @memberjunction/testing-cli@5.37.0
  - @memberjunction/config@5.37.0
  - @memberjunction/installer@5.37.0
  - @memberjunction/sql-converter@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [1c0fce9]
- Updated dependencies [e215af2]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server-bootstrap-lite@5.36.0
  - @memberjunction/codegen-lib@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/metadata-sync@5.36.0
  - @memberjunction/db-auto-doc@5.36.0
  - @memberjunction/ai-cli@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/query-gen@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/testing-cli@5.36.0
  - @memberjunction/open-app-engine@5.36.0
  - @memberjunction/config@5.36.0
  - @memberjunction/installer@5.36.0
  - @memberjunction/sql-converter@5.36.0

## 5.35.0

### Patch Changes

- 32c4a02: Unify artifact and attachment delivery paths for AI agents. Seperate artifact storage from rendering. Every attachement now creates paired Artifact + ArtifactVersion and routing functions exist to replace hardcoded MIME allowlist. Unregistered file types are rejected at upload time unless the agent opts into AcceptUnregisteredFiles. Adds wildecard MIME resolver. `mj artifacts reclassify` for legacy rows
- Updated dependencies [6fa8e13]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [39710b1]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/server-bootstrap-lite@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/open-app-engine@5.35.0
  - @memberjunction/codegen-lib@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/ai-cli@5.35.0
  - @memberjunction/db-auto-doc@5.35.0
  - @memberjunction/metadata-sync@5.35.0
  - @memberjunction/query-gen@5.35.0
  - @memberjunction/testing-cli@5.35.0
  - @memberjunction/config@5.35.0
  - @memberjunction/installer@5.35.0
  - @memberjunction/sql-converter@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [16e799c]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/codegen-lib@5.34.1
  - @memberjunction/ai-cli@5.34.1
  - @memberjunction/db-auto-doc@5.34.1
  - @memberjunction/metadata-sync@5.34.1
  - @memberjunction/open-app-engine@5.34.1
  - @memberjunction/query-gen@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/server-bootstrap-lite@5.34.1
  - @memberjunction/testing-cli@5.34.1
  - @memberjunction/config@5.34.1
  - @memberjunction/installer@5.34.1
  - @memberjunction/sql-converter@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [5d6110f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [1b258e6]
- Updated dependencies [e999e0d]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ai-cli@5.34.0
  - @memberjunction/codegen-lib@5.34.0
  - @memberjunction/config@5.34.0
  - @memberjunction/db-auto-doc@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/installer@5.34.0
  - @memberjunction/metadata-sync@5.34.0
  - @memberjunction/open-app-engine@5.34.0
  - @memberjunction/query-gen@5.34.0
  - @memberjunction/sql-converter@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/server-bootstrap-lite@5.34.0
  - @memberjunction/testing-cli@5.34.0
  - @memberjunction/core@5.34.0

## 5.33.0

### Minor Changes

- 5cc5326: PostgreSQL end-to-end support — first MJ release where a fresh PG database can be migrated, codegen'd against, signed into, and synced from `mj sync push` without manual intervention. Plus a structural cleanup pass over how the stack handles the database-platform vocabulary and dialect-aware SQL.

  ### PG fresh-install path
  - **`@memberjunction/postgresql-dataprovider`** — replaces the `Nested transactions are not yet supported` throw with full SAVEPOINT-based nesting (mirrors SQL Server's depth/savepoint model). Adds the missing `ValidateDeleteResult` override that the Phase-2 Save/Delete refactor introduced for SS but skipped for PG, so `BaseEntity.Delete()` correctly recognizes successful deletes on PG. RDS-compatible startup wrapper (no `pg_catalog` writes, rejected by managed PG). Per-connection transaction mutex prevents interleaved BEGIN on shared connections during `mj sync` fan-out.
  - **`@memberjunction/sql-converter`** — new `ConditionalDDLRule` handlers for SS-only patterns that previously survived into PG output untranslated: `IF NOT EXISTS (sys.schemas …) EXEC('CREATE SCHEMA [X]')` → `CREATE SCHEMA IF NOT EXISTS "X"`, and `sp_addextendedproperty` schema descriptions → `COMMENT ON SCHEMA "X" IS '...'`. Function-output now emits a `DROP FUNCTION IF EXISTS` guard before recreate so re-runs don't trip "function … is not unique." `ADD COLUMN IF NOT EXISTS` for idempotent column-add migrations. `bit`-parameter body coercion + tagged dollar-quoting on `DO` blocks containing nested `$$`.
  - **`@memberjunction/codegen-lib`** — PG `CodeGenProvider` emits `spCreate*` / `spUpdate*` / `spDelete*` matching the SS-ported baseline (was `fn_create_<snake>`). `pgDialect.ParameterRef` produces `p_<flat lowercase>` matching baseline + runtime `buildCRUDParams`. Without these, every `Save()` against PG failed with `function does not exist`. Pre-pass in `spUpdateExistingEntityFieldsFromSchema` reseats stale negative `Sequence` values from prior interrupted runs at the tail of each entity's positive range, eliminating `UQ_EntityField_EntityID_Sequence` collisions on re-runs. PG-output statement termination — `;` after `INSERT`, `ALTER`, etc. so generated `CodeGen_Run_*.pg.sql` replays cleanly.
  - **`@memberjunction/cli`** (`mj migrate`) — fresh-PG-install blockers: now reads `DB_PLATFORM` from env to select dialect (was config-only); auto-defaults `dbPort` to 5432/1433 based on inferred platform; defaults `BaselineVersion` to `'1'` (Skyway sentinel meaning "auto-select highest-versioned `B__` baseline file"). Without these, `mj migrate` against a PG `.env` silently constructed a `SqlServerProvider`.

  ### Single source of truth for database-platform vocabulary

  Addresses code-review feedback that the stack had three parallel definitions of the same concept and a normalizer in the middle "translating" between them.
  - **`@memberjunction/global`** — new canonical `DatabasePlatform` type (`'sqlserver' | 'postgresql'`) and `resolveDbPlatformFromEnv()` helper that reads from `DB_PLATFORM`. STRICT — only the canonical pair is recognized; legacy aliases (`mssql`, `postgres`, `pg`) are no longer honored, and unrecognized non-empty values **throw** rather than silently falling back to `'sqlserver'`. The earlier dev-only `DB_TYPE` env var is no longer consulted.
  - **`@memberjunction/core`** and **`@memberjunction/sql-dialect`** — both packages re-export `DatabasePlatform` from global instead of defining their own copies.
  - **`@memberjunction/codegen-lib`** — config schema drops `dbType` entirely. `dbPlatform` is the only field. The `dbType()` exported helper is renamed to `dbPlatform()`. `normalizeDbPlatformAndType()` and its tests are deleted.
  - **`@memberjunction/cli`** and **`@memberjunction/server`** — drop their local `resolveDbPlatformFromEnv` copies in favor of the global helper. MJServer's `getDbType()` is now a 1-line wrapper.

  ### SQLDialect as the single source of truth for SQL type ↔ category mapping

  Replaces 5+ hand-coded SQL type-name lists scattered across the codebase ("when you see this pattern repeat, alarm bells").
  - **`@memberjunction/sql-dialect`** — each dialect now exposes 11 typed getters listing the SQL type names IT uses for each conceptual category: `BooleanTypeNames`, `StringTypeNames`, `DateTypeNames`, `IntegerTypeNames`, `FloatTypeNames`, `UuidTypeNames`, `BinaryTypeNames`, `JsonTypeNames`, `CurrencyTypeNames`, `IntervalTypeNames`, `NetworkTypeNames`. New `typeClassification.ts` module unions both dialects into cross-platform predicates (`IsBooleanSQLType`, `IsStringSQLType`, …, plus `IsNumericSQLType` aggregate). New `LowerCase(expr)` method on the base dialect (default `LOWER(${expr})`, ANSI-portable) replaces hardcoded `LOWER(...)` strings in callers. New `BooleanParameterType()` returns `'bit'` on SS, `'boolean'` on PG — used by codegen to emit dialect-correct tolerant-SP `_Clear` parameter declarations. Adding a future dialect = implementing the getters; no other site changes.
  - **`@memberjunction/core`** — `DatabaseProviderBase` gains a `Dialect: SQLDialect` getter, lazily resolved from `PlatformKey`. Server-side code can now write `provider.Dialect.BooleanLiteral(true)` etc. without independently importing `GetDialect`. `util.ts` `TypeScriptTypeFromSQLType` and `FormatValueInternal` rewritten over the predicates — ~70 lines of hardcoded switches collapse to ~25 lines of dispatches. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/codegen-lib`** — `getTypeGraphQLFieldString` 50-line switch replaced with predicate dispatch. `createNewUser.ts` boolean filter that previously avoided dialect-specific SQL via client-side `.filter()` post-pass now uses `dialect.BooleanLiteral(true)` and filters server-side.
  - **`@memberjunction/metadata-sync`** — `sync-engine.ts` lookup-filter type detection uses `IsUuidSQLType` / `IsDateSQLType` instead of a hand-maintained `!== 'uuid' && !== 'datetime' && …` chain. `LOWER()` wrapping goes through `dialect.LowerCase()`. `PushService.ts:isTextLikeColumn` is now a one-liner over `IsStringSQLType`. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/server`** — `auth/newUsers.ts` and `resolvers/IntegrationDiscoveryResolver.ts` boolean filters that previously loaded all rows + filtered client-side now run server-side via `provider.Dialect.BooleanLiteral(true)`.
  - **`@memberjunction/core-entities-server`** — `MJApplicationEntityServer.server.ts` IsActive filter on Users moved server-side via `provider.Dialect.BooleanLiteral(true)`. `MJTemplateContentEntityServer.server.ts` AI enrichment now wrapped in a SAVEPOINT so failures don't poison the outer Save tx (PG's whole-tx-aborts-on-stmt-error policy made this fatal where SS treated it as a per-stmt skip).

  ### Cross-dialect runtime fixes
  - **`@memberjunction/sql-dialect`** — `pgDialect.ParameterRef` flat-lowercase contract; PG type → GraphQL `String` mapping for `character`, `varchar`, `citext`. `sqlDialect.ts` runtime SQL emission: `INTEGER`, `DOUBLE`, `PRECISION`, `BYTEA`, `OID`, `REGCLASS`, `REGPROC`, `NAME` added to `autoQuoteIdentifiers` keyword set so casts in hand-written SQL (`CAST(x AS INTEGER)`) stop being quoted as user-defined types. New `coerceBooleanLiteralsInSQL` pass rewrites SS bit literals (`Bool = 1` / `= 0` / `!= 1` / `<> 0`) to `TRUE`/`FALSE` for fields whose `TSType` is Boolean — fixes `operator does not exist: boolean = integer` for `ExtraFilter` clauses across engines, agents, and dashboards.
  - **`@memberjunction/codegen-lib`** — `applyPermissions` inner catch was binding `e` and shadowing the outer `EntityInfo` loop variable, producing `Error executing permissions file ... for entity undefined` log lines. Renamed to `sqlError` with `instanceof Error` typed message extraction.
  - **`@memberjunction/metadata-sync`** — `mj sync push` tolerates UUID case mismatches (PG returns lowercase, SS returns uppercase) on lookup resolution. `@file:` JSON references serialize to `jsonb` correctly on PG (was double-stringifying via the SS path).
  - **`@memberjunction/core`** (`baseEntity.ts`) — string default values now strip PG's typed-literal wrapper (`'Single'::character varying` → `Single`) before assignment so `MaxLength` validation doesn't fail on the wrapper length.
  - **`@memberjunction/core`** (`entityInfo.ts`) — multi-`IsNameField` resolution rule: when more than one field is marked, prefer the one literally named `Name`. Without this rule the pick depended on insertion order (PG returns DisplayName first, SS returns Name first), producing wrong codegen view aliases on PG.

  ### Breaking changes (for direct config consumers)
  - Any user `mj.config.cjs` with `dbType: 'mssql'` or `dbType: 'postgresql'` must rename to `dbPlatform: 'sqlserver'` or `dbPlatform: 'postgresql'`. The `dbType` field is removed.
  - Any user `.env` with `DB_TYPE=...` must rename it to `DB_PLATFORM=...`. The legacy `DB_TYPE` env var is no longer consulted at all (no fallback). `DB_PLATFORM` accepts only `sqlserver` or `postgresql` (case-insensitive); legacy aliases (`mssql`, `postgres`, `pg`) and any other non-empty value throw a clear "Invalid DB_PLATFORM value" error at startup rather than silently routing the wrong provider.
  - Both `dbType`/`DB_TYPE` were dev-only additions during PG support development (Feb 2026, first appeared in v5.30.0). They were never documented as customer-facing and never exposed a stable contract.

  ### Validation
  - 2,536 unit tests passing across the 8 affected packages (`@memberjunction/global` 381, `@memberjunction/core` 1099, `@memberjunction/sql-dialect` 213, `@memberjunction/codegen-lib` 435, `@memberjunction/metadata-sync` 220, `@memberjunction/server` 188), 0 failed.
  - Fresh-DB PostgreSQL replay clean: `DROP SCHEMA __mj CASCADE` → `mj migrate` applies 127/127 migrations, produces 316 `spCreate*` + 319 `spUpdate*` functions, with 0 `EntityField` rows in the staging-band Sequence range.

### Patch Changes

- 80d3814: bump skyway deps to 0.6.1
- Updated dependencies [95eb27e]
- Updated dependencies [8836d2d]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [af7180f]
- Updated dependencies [7e4957d]
- Updated dependencies [f94ebd6]
- Updated dependencies [7add405]
- Updated dependencies [c8039b3]
- Updated dependencies [b0329f6]
- Updated dependencies [fad046c]
  - @memberjunction/core@5.33.0
  - @memberjunction/codegen-lib@5.33.0
  - @memberjunction/db-auto-doc@5.33.0
  - @memberjunction/generic-database-provider@5.33.0
  - @memberjunction/sql-converter@5.33.0
  - @memberjunction/metadata-sync@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-cli@5.33.0
  - @memberjunction/open-app-engine@5.33.0
  - @memberjunction/query-gen@5.33.0
  - @memberjunction/server-bootstrap-lite@5.33.0
  - @memberjunction/testing-cli@5.33.0
  - @memberjunction/config@5.33.0
  - @memberjunction/installer@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
- Updated dependencies [ef8f900]
  - @memberjunction/core@5.32.0
  - @memberjunction/codegen-lib@5.32.0
  - @memberjunction/server-bootstrap-lite@5.32.0
  - @memberjunction/ai-cli@5.32.0
  - @memberjunction/db-auto-doc@5.32.0
  - @memberjunction/metadata-sync@5.32.0
  - @memberjunction/open-app-engine@5.32.0
  - @memberjunction/query-gen@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/testing-cli@5.32.0
  - @memberjunction/config@5.32.0
  - @memberjunction/installer@5.32.0
  - @memberjunction/sql-converter@5.32.0

## 5.31.0

### Minor Changes

- 60e7541: Add --incremental flag for push/pull, lazy embedding loading, indexed batch context lookups, batched pull queries

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- 3c5176f: Bring MJ to a state where it runs end-to-end on PostgreSQL — including managed PG services (RDS, Aurora, Cloud SQL, Azure) — on a developer machine and in self-hosted environments.

  **Runtime (`@memberjunction/postgresql-dataprovider`):** new `autoQuoteIdentifiers` tokenizer in `ExecuteSQL` auto-quotes mixed-case identifiers in raw SQL (PascalCase columns, `vw*` views) so hand-written queries from MJ resolvers, engines, and dashboards work on PG without per-call quoting. Conservative — only quotes PascalCase or lowercase-first identifiers preceded by `.` (object refs). 30 new tokenizer tests covering keywords, dollar-quoted blocks, positional `$N` params, string literals, `[bracketed]` SQL Server identifiers, and the regression cases from Memory Manager and ConversationEngine flows.

  **Converter (`@memberjunction/sql-converter`):** `quoteAsAliases` regex made case-insensitive on the `AS` keyword (caught the `vwEntityPermissions.RoleName` alias case-fold bug). `SequenceDeduplicator` now auto-detects and fixes EntityField sequence collisions as a post-conversion step. Heavy regression tests gated behind `process.env.CI === 'true'` (with `CI_HEAVY_REGRESSION=true` opt-out for nightly) — pg-migrations.yml workflow already does the equivalent gate at the workflow level.

  **CodeGen (`@memberjunction/codegen-lib`):** CodeGen audit SQL output now routes to `migrations-pg/v5/` when `dbPlatform=postgresql` (was always going to `migrations/v5/`).

  **CLI (`@memberjunction/cli`):** consumes published Skyway 0.6.0 multi-dialect packages (`skyway-core`, `skyway-sqlserver`, `skyway-postgres`).

  **Managed-PG support:** historical PG migrations rewritten to drop the `pg_cast` UPDATE that required superuser, with INSERT VALUES tuples / WHERE-comparisons / CHECK constraints rewritten to use BOOLEAN literals (`TRUE`/`FALSE`) directly. 50 files touched in the companion `pg-migration-files` PR; 10,967 INSERT tuples + 3,510 comparisons + 9 CHECK constraints fixed.

  The actual PG migration content — v5.0 baseline + every V\*.pg.sql for v5.0–v5.30 — ships in the companion `pg-migration-files` PR. The two PRs merge together.

  See `migrations-pg/TESTING_GUIDE.md` for the verification strategy used during this PR's development (per-migration audit, schema dump diff, snapshot scripts, autoQuoter coverage).

- Updated dependencies [7ed7a4b]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [e545a51]
- Updated dependencies [132ce24]
- Updated dependencies [b3d88ff]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/ai-cli@5.31.0
  - @memberjunction/codegen-lib@5.31.0
  - @memberjunction/config@5.31.0
  - @memberjunction/db-auto-doc@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/installer@5.31.0
  - @memberjunction/metadata-sync@5.31.0
  - @memberjunction/open-app-engine@5.31.0
  - @memberjunction/query-gen@5.31.0
  - @memberjunction/sql-converter@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/server-bootstrap-lite@5.31.0
  - @memberjunction/testing-cli@5.31.0

## 5.30.1

### Patch Changes

- 1826093: Fix migration V202604260056 failure on existing databases by replacing hardcoded CHECK constraint names with dynamic lookups via sys.check_constraints
  - @memberjunction/ai-cli@5.30.1
  - @memberjunction/codegen-lib@5.30.1
  - @memberjunction/config@5.30.1
  - @memberjunction/db-auto-doc@5.30.1
  - @memberjunction/core@5.30.1
  - @memberjunction/installer@5.30.1
  - @memberjunction/metadata-sync@5.30.1
  - @memberjunction/open-app-engine@5.30.1
  - @memberjunction/query-gen@5.30.1
  - @memberjunction/sql-converter@5.30.1
  - @memberjunction/sqlserver-dataprovider@5.30.1
  - @memberjunction/server-bootstrap-lite@5.30.1
  - @memberjunction/testing-cli@5.30.1

## 5.30.0

### Patch Changes

- 29a1fad: no migration/metadata, just da patch
- 0279a5c: Open App: exact version pins, per-repo tokens, and workspace-wide prefix bumps
  - `--version` flag now pins packages to exact versions (no ^ prefix) and validates the GitHub tag exists before proceeding
  - Per-repo GitHub token map (`openApps.github.tokens`) for multi-private-repo dependency chains
  - `GetLatestVersion` falls back to tags when no GitHub Releases exist
  - Schema reuse when `createIfNotExists: true` and schema already exists (adopts sidestep installs)
  - Don't pass `--registry` for default npm registry (fixes private scoped package auth)
  - Prevent duplicate `dynamicPackages.server` entries on re-install
  - npm install failures demoted to warnings when package.json was updated (auth issues don't abort install)
  - `packages.prefix` manifest field for workspace-wide dependency bumps during install/upgrade

- fe35537: Scope CodeGen Pass 2 entity field management to changed entities. Adds optional `@EntityIDs` (comma-delimited UUID list) parameter to `spDeleteUnneededEntityFields` and `spUpdateExistingEntityFieldsFromSchema`; adds `--forced-advanced-gen` CLI flag for bypassing scoped behavior in regression testing.
- Updated dependencies [366e646]
- Updated dependencies [8980b38]
- Updated dependencies [68bf87f]
- Updated dependencies [29a1fad]
- Updated dependencies [963f2df]
- Updated dependencies [0279a5c]
- Updated dependencies [4729398]
- Updated dependencies [fe35537]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/server-bootstrap-lite@5.30.0
  - @memberjunction/codegen-lib@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/open-app-engine@5.30.0
  - @memberjunction/query-gen@5.30.0
  - @memberjunction/db-auto-doc@5.30.0
  - @memberjunction/metadata-sync@5.30.0
  - @memberjunction/ai-cli@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/testing-cli@5.30.0
  - @memberjunction/config@5.30.0
  - @memberjunction/installer@5.30.0
  - @memberjunction/sql-converter@5.30.0

## 5.29.0

### Patch Changes

- bc0b6b3: feat(codegen): add `--skipfiles` flag for DB-only CodeGen runs

  Adds the inverse of the existing `--skipdb` flag so CodeGen's database and file-generation phases can be driven independently:
  - `mj codegen` → DB writes + file generation (existing default)
  - `mj codegen --skipdb` → file generation only (existing)
  - `mj codegen --skipfiles` → DB writes only (new)
  - `mj codegen --skipdb --skipfiles` → both phases skipped (valid combination)

  Useful for migration-dependent DB touch-ups, CI pipelines that only need SPs/views/permissions refreshed, and reset-and-rebuild scenarios where re-running file generation would conflict with stub files already on disk.

  Also adds `skip_file_generation` (default `false`) to the CodeGen default settings, mirroring the existing `skip_database_generation` config key — so the behavior can be controlled from `mj.config.cjs` as well as the CLI.

  Also fixes a pre-existing CLI bug: the `codegen` command was reading `this.flags.skipDb` (camelCase), which did not match the flag key `skipdb`, so `--skipdb` was always being passed as `undefined` from the CLI layer. Corrected to `this.flags.skipdb`.

  Closes #2440

- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [bc0b6b3]
  - @memberjunction/server-bootstrap-lite@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/codegen-lib@5.29.0
  - @memberjunction/db-auto-doc@5.29.0
  - @memberjunction/metadata-sync@5.29.0
  - @memberjunction/ai-cli@5.29.0
  - @memberjunction/query-gen@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/testing-cli@5.29.0
  - @memberjunction/sql-converter@5.29.0
  - @memberjunction/config@5.29.0
  - @memberjunction/installer@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [0779734]
- Updated dependencies [1d62875]
- Updated dependencies [115e4da]
  - @memberjunction/codegen-lib@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/ai-cli@5.28.0
  - @memberjunction/query-gen@5.28.0
  - @memberjunction/db-auto-doc@5.28.0
  - @memberjunction/metadata-sync@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/server-bootstrap-lite@5.28.0
  - @memberjunction/testing-cli@5.28.0
  - @memberjunction/config@5.28.0
  - @memberjunction/installer@5.28.0
  - @memberjunction/sql-converter@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/codegen-lib@5.27.1
- @memberjunction/db-auto-doc@5.27.1
- @memberjunction/core@5.27.1
- @memberjunction/metadata-sync@5.27.1
- @memberjunction/query-gen@5.27.1
- @memberjunction/sqlserver-dataprovider@5.27.1
- @memberjunction/testing-cli@5.27.1
- @memberjunction/server-bootstrap-lite@5.27.1
- @memberjunction/ai-cli@5.27.1
- @memberjunction/config@5.27.1
- @memberjunction/installer@5.27.1
- @memberjunction/sql-converter@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/server-bootstrap-lite@5.27.0
- @memberjunction/metadata-sync@5.27.0
- @memberjunction/sqlserver-dataprovider@5.27.0
- @memberjunction/ai-cli@5.27.0
- @memberjunction/codegen-lib@5.27.0
- @memberjunction/db-auto-doc@5.27.0
- @memberjunction/query-gen@5.27.0
- @memberjunction/testing-cli@5.27.0
- @memberjunction/config@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/installer@5.27.0
- @memberjunction/sql-converter@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/server-bootstrap-lite@5.26.0
  - @memberjunction/codegen-lib@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-cli@5.26.0
  - @memberjunction/metadata-sync@5.26.0
  - @memberjunction/query-gen@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/testing-cli@5.26.0
  - @memberjunction/db-auto-doc@5.26.0
  - @memberjunction/config@5.26.0
  - @memberjunction/installer@5.26.0
  - @memberjunction/sql-converter@5.26.0

## 5.25.0

### Patch Changes

- f322a53: Add dual-mode installer supporting both distribution and monorepo installation methods.
- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [f322a53]
  - @memberjunction/core@5.25.0
  - @memberjunction/server-bootstrap-lite@5.25.0
  - @memberjunction/codegen-lib@5.25.0
  - @memberjunction/installer@5.25.0
  - @memberjunction/ai-cli@5.25.0
  - @memberjunction/db-auto-doc@5.25.0
  - @memberjunction/metadata-sync@5.25.0
  - @memberjunction/query-gen@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/testing-cli@5.25.0
  - @memberjunction/config@5.25.0
  - @memberjunction/sql-converter@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/codegen-lib@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/server-bootstrap-lite@5.24.0
  - @memberjunction/ai-cli@5.24.0
  - @memberjunction/query-gen@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/metadata-sync@5.24.0
  - @memberjunction/db-auto-doc@5.24.0
  - @memberjunction/testing-cli@5.24.0
  - @memberjunction/config@5.24.0
  - @memberjunction/installer@5.24.0
  - @memberjunction/sql-converter@5.24.0

## 5.23.0

### Patch Changes

- 247df16: Fix server-side RunView cache write asymmetry that caused repeated DB queries during metadata sync, add deterministic Nunjucks template parameter extraction via AST, support comma-delimited multi-value fields in validation, and redesign QueryPagingEngine to append paging directly instead of wrapping in CTEs (fixing ORDER BY on non-projected columns and apostrophe-in-comments bugs).
- b589bef: Switch installer from distribution bootstrap ZIP to full monorepo source download. The installer now downloads the complete MemberJunction repository via GitHub's codeload CDN (not rate-limited) instead of the smaller bootstrap distribution ZIP.
- Updated dependencies [247df16]
- Updated dependencies [37dc301]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [b589bef]
  - @memberjunction/core@5.23.0
  - @memberjunction/metadata-sync@5.23.0
  - @memberjunction/codegen-lib@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/installer@5.23.0
  - @memberjunction/ai-cli@5.23.0
  - @memberjunction/db-auto-doc@5.23.0
  - @memberjunction/query-gen@5.23.0
  - @memberjunction/server-bootstrap-lite@5.23.0
  - @memberjunction/testing-cli@5.23.0
  - @memberjunction/config@5.23.0
  - @memberjunction/sql-converter@5.23.0

## 5.22.0

### Patch Changes

- f2a6bec: Universal lazy loading via ClassFactory async API. Fixes HomeApplication being tree-shaken by moving lazy loading from consumer-specific retry patterns into ClassFactory itself with RegisterLazyLoader, CreateInstanceAsync, and GetRegistrationAsync. Lazy config now uses compound keys (BaseClassName::Key) to support any base class. Adds coverage audit to codegen to detect gaps.
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/server-bootstrap-lite@5.22.0
  - @memberjunction/codegen-lib@5.22.0
  - @memberjunction/ai-cli@5.22.0
  - @memberjunction/query-gen@5.22.0
  - @memberjunction/db-auto-doc@5.22.0
  - @memberjunction/metadata-sync@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/testing-cli@5.22.0
  - @memberjunction/config@5.22.0
  - @memberjunction/installer@5.22.0
  - @memberjunction/sql-converter@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/server-bootstrap-lite@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/query-gen@5.21.0
  - @memberjunction/ai-cli@5.21.0
  - @memberjunction/codegen-lib@5.21.0
  - @memberjunction/db-auto-doc@5.21.0
  - @memberjunction/metadata-sync@5.21.0
  - @memberjunction/testing-cli@5.21.0
  - @memberjunction/config@5.21.0
  - @memberjunction/installer@5.21.0
  - @memberjunction/sql-converter@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/metadata-sync@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-cli@5.20.0
  - @memberjunction/server-bootstrap-lite@5.20.0
  - @memberjunction/codegen-lib@5.20.0
  - @memberjunction/db-auto-doc@5.20.0
  - @memberjunction/query-gen@5.20.0
  - @memberjunction/testing-cli@5.20.0
  - @memberjunction/config@5.20.0
  - @memberjunction/installer@5.20.0
  - @memberjunction/sql-converter@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ai-cli@5.19.0
- @memberjunction/server-bootstrap-lite@5.19.0
- @memberjunction/db-auto-doc@5.19.0
- @memberjunction/codegen-lib@5.19.0
- @memberjunction/metadata-sync@5.19.0
- @memberjunction/testing-cli@5.19.0
- @memberjunction/config@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/installer@5.19.0
- @memberjunction/query-gen@5.19.0
- @memberjunction/sql-converter@5.19.0
- @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ai-cli@5.18.0
- @memberjunction/server-bootstrap-lite@5.18.0
- @memberjunction/codegen-lib@5.18.0
- @memberjunction/query-gen@5.18.0
- @memberjunction/metadata-sync@5.18.0
- @memberjunction/db-auto-doc@5.18.0
- @memberjunction/testing-cli@5.18.0
- @memberjunction/sqlserver-dataprovider@5.18.0
- @memberjunction/config@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/installer@5.18.0
- @memberjunction/sql-converter@5.18.0

## 5.17.0

### Patch Changes

- 5ff5f32: use createRequire for ESM-compatible require in getMJVersion
- Updated dependencies [001fd3e]
- Updated dependencies [9881045]
  - @memberjunction/codegen-lib@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/metadata-sync@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-cli@5.17.0
  - @memberjunction/server-bootstrap-lite@5.17.0
  - @memberjunction/db-auto-doc@5.17.0
  - @memberjunction/query-gen@5.17.0
  - @memberjunction/testing-cli@5.17.0
  - @memberjunction/config@5.17.0
  - @memberjunction/installer@5.17.0
  - @memberjunction/sql-converter@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-cli@5.16.0
  - @memberjunction/codegen-lib@5.16.0
  - @memberjunction/db-auto-doc@5.16.0
  - @memberjunction/metadata-sync@5.16.0
  - @memberjunction/query-gen@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/server-bootstrap-lite@5.16.0
  - @memberjunction/testing-cli@5.16.0
  - @memberjunction/config@5.16.0
  - @memberjunction/installer@5.16.0
  - @memberjunction/sql-converter@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/codegen-lib@5.15.0
  - @memberjunction/ai-cli@5.15.0
  - @memberjunction/db-auto-doc@5.15.0
  - @memberjunction/metadata-sync@5.15.0
  - @memberjunction/query-gen@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/server-bootstrap-lite@5.15.0
  - @memberjunction/testing-cli@5.15.0
  - @memberjunction/config@5.15.0
  - @memberjunction/installer@5.15.0
  - @memberjunction/sql-converter@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/core@5.14.0
  - @memberjunction/server-bootstrap-lite@5.14.0
  - @memberjunction/ai-cli@5.14.0
  - @memberjunction/codegen-lib@5.14.0
  - @memberjunction/db-auto-doc@5.14.0
  - @memberjunction/metadata-sync@5.14.0
  - @memberjunction/query-gen@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/testing-cli@5.14.0
  - @memberjunction/config@5.14.0
  - @memberjunction/installer@5.14.0
  - @memberjunction/sql-converter@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/db-auto-doc@5.13.0
  - @memberjunction/ai-cli@5.13.0
  - @memberjunction/codegen-lib@5.13.0
  - @memberjunction/metadata-sync@5.13.0
  - @memberjunction/query-gen@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/server-bootstrap-lite@5.13.0
  - @memberjunction/testing-cli@5.13.0
  - @memberjunction/config@5.13.0
  - @memberjunction/installer@5.13.0
  - @memberjunction/sql-converter@5.13.0

## 5.12.0

### Patch Changes

- 714e42d: Add diagnostic report generation to `mj doctor` command. `--report` generates a basic diagnostic report (`mj-diagnostic-report.md`) with environment info, install state, and check results. `--report_extended` adds sanitized configuration file snapshots and service startup log capture (`mj-diagnostic-report-extended.md`). Passwords and secrets are automatically redacted. Also fixes process cleanup after service log capture and corrects key file detection for distribution installs.
- 7def002: Fix ExternalChangeDetection unquoted string IDs and log spam, add /healthcheck endpoint before auth middleware, return TechnicalDescription in CreateQuery/UpdateQuery mutations, and improve MJCLI config validation errors with env var hints
- Updated dependencies [217bca4]
- Updated dependencies [21a04c1]
- Updated dependencies [05f19ff]
- Updated dependencies [714e42d]
- Updated dependencies [257512b]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1e5d181]
  - @memberjunction/codegen-lib@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/installer@5.12.0
  - @memberjunction/server-bootstrap-lite@5.12.0
  - @memberjunction/ai-cli@5.12.0
  - @memberjunction/db-auto-doc@5.12.0
  - @memberjunction/metadata-sync@5.12.0
  - @memberjunction/query-gen@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/testing-cli@5.12.0
  - @memberjunction/config@5.12.0
  - @memberjunction/sql-converter@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/sql-converter@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/metadata-sync@5.11.0
  - @memberjunction/ai-cli@5.11.0
  - @memberjunction/codegen-lib@5.11.0
  - @memberjunction/db-auto-doc@5.11.0
  - @memberjunction/query-gen@5.11.0
  - @memberjunction/server-bootstrap-lite@5.11.0
  - @memberjunction/testing-cli@5.11.0
  - @memberjunction/config@5.11.0
  - @memberjunction/installer@5.11.0

## 5.10.1

### Patch Changes

- Updated dependencies [a4ac83d]
  - @memberjunction/codegen-lib@5.10.1
  - @memberjunction/ai-cli@5.10.1
  - @memberjunction/config@5.10.1
  - @memberjunction/db-auto-doc@5.10.1
  - @memberjunction/core@5.10.1
  - @memberjunction/installer@5.10.1
  - @memberjunction/metadata-sync@5.10.1
  - @memberjunction/query-gen@5.10.1
  - @memberjunction/sql-converter@5.10.1
  - @memberjunction/sqlserver-dataprovider@5.10.1
  - @memberjunction/server-bootstrap-lite@5.10.1
  - @memberjunction/testing-cli@5.10.1

## 5.10.0

### Patch Changes

- f2df653: Add ExternalReferenceID column to AIAgentRun for cross-system run correlation and wire it through Skip proxy. Fix CodeGen validator duplicate generation and cleanup existing duplicates.
- Updated dependencies [f2df653]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/codegen-lib@5.10.0
  - @memberjunction/ai-cli@5.10.0
  - @memberjunction/db-auto-doc@5.10.0
  - @memberjunction/metadata-sync@5.10.0
  - @memberjunction/query-gen@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/server-bootstrap-lite@5.10.0
  - @memberjunction/testing-cli@5.10.0
  - @memberjunction/config@5.10.0
  - @memberjunction/installer@5.10.0
  - @memberjunction/sql-converter@5.10.0

## 5.9.0

### Minor Changes

- 6214edf: feat: Provider-agnostic OpenApp Engine with configurable project layouts, package manager auto-detection, Azure SQL support, and MJ version fallback detection

### Patch Changes

- Updated dependencies [f991f6d]
- Updated dependencies [194ddf2]
  - @memberjunction/codegen-lib@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-cli@5.9.0
  - @memberjunction/server-bootstrap-lite@5.9.0
  - @memberjunction/metadata-sync@5.9.0
  - @memberjunction/query-gen@5.9.0
  - @memberjunction/testing-cli@5.9.0
  - @memberjunction/db-auto-doc@5.9.0
  - @memberjunction/config@5.9.0
  - @memberjunction/installer@5.9.0
  - @memberjunction/sql-converter@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [064cf3a]
- Updated dependencies [0753249]
  - @memberjunction/codegen-lib@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/metadata-sync@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/server-bootstrap-lite@5.8.0
  - @memberjunction/ai-cli@5.8.0
  - @memberjunction/db-auto-doc@5.8.0
  - @memberjunction/query-gen@5.8.0
  - @memberjunction/testing-cli@5.8.0
  - @memberjunction/config@5.8.0
  - @memberjunction/installer@5.8.0
  - @memberjunction/sql-converter@5.8.0

## 5.7.0

### Patch Changes

- 178e891: Add configurable migration request timeout via `dbRequestTimeout` in mj.config.cjs and `MJ_MIGRATION_REQUEST_TIMEOUT` environment variable. Passes `RequestTimeout` through to Skyway-Core's database connection options, allowing long-running migrations (e.g., large index builds) to complete without hitting the default 5-minute timeout.
- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-cli@5.7.0
  - @memberjunction/codegen-lib@5.7.0
  - @memberjunction/db-auto-doc@5.7.0
  - @memberjunction/query-gen@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/server-bootstrap-lite@5.7.0
  - @memberjunction/metadata-sync@5.7.0
  - @memberjunction/testing-cli@5.7.0
  - @memberjunction/config@5.7.0
  - @memberjunction/installer@5.7.0
  - @memberjunction/sql-converter@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-cli@5.6.0
  - @memberjunction/codegen-lib@5.6.0
  - @memberjunction/db-auto-doc@5.6.0
  - @memberjunction/metadata-sync@5.6.0
  - @memberjunction/query-gen@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/server-bootstrap-lite@5.6.0
  - @memberjunction/testing-cli@5.6.0
  - @memberjunction/config@5.6.0
  - @memberjunction/installer@5.6.0
  - @memberjunction/sql-converter@5.6.0

## 5.5.0

### Patch Changes

- 7ca2459: Viewing System fixes, CodeGen cleanup, startup performance
- 1d3dec4: Add new headless, event-driven installer engine for MemberJunction. Features 9-phase install pipeline (preflight, scaffold, configure, database, platform compat, dependencies, migrate, codegen, smoke test), checkpoint/resume via state file, non-interactive CI/Docker mode (`--yes` + `--config`), `mj doctor` diagnostics, `--fast` optimistic mode, known-issue patching system, stdout-based service readiness detection, cross-platform Windows compatibility fixes, and 425 unit tests across 20 Vitest test files.
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [bf2c142]
- Updated dependencies [ee9f788]
- Updated dependencies [1d3dec4]
- Updated dependencies [df2457c]
- Updated dependencies [6421543]
  - @memberjunction/core@5.5.0
  - @memberjunction/server-bootstrap-lite@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/codegen-lib@5.5.0
  - @memberjunction/sql-converter@5.5.0
  - @memberjunction/installer@5.5.0
  - @memberjunction/ai-cli@5.5.0
  - @memberjunction/config@5.5.0
  - @memberjunction/db-auto-doc@5.5.0
  - @memberjunction/metadata-sync@5.5.0
  - @memberjunction/query-gen@5.5.0
  - @memberjunction/testing-cli@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-cli@5.4.1
- @memberjunction/codegen-lib@5.4.1
- @memberjunction/config@5.4.1
- @memberjunction/db-auto-doc@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/metadata-sync@5.4.1
- @memberjunction/query-gen@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/server-bootstrap-lite@5.4.1
- @memberjunction/testing-cli@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
  - @memberjunction/codegen-lib@5.4.0
  - @memberjunction/server-bootstrap-lite@5.4.0
  - @memberjunction/metadata-sync@5.4.0
  - @memberjunction/ai-cli@5.4.0
  - @memberjunction/query-gen@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/testing-cli@5.4.0
  - @memberjunction/db-auto-doc@5.4.0
  - @memberjunction/config@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-cli@5.3.1
- @memberjunction/codegen-lib@5.3.1
- @memberjunction/config@5.3.1
- @memberjunction/db-auto-doc@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/metadata-sync@5.3.1
- @memberjunction/query-gen@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/server-bootstrap-lite@5.3.1
- @memberjunction/testing-cli@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [24d54d2]
  - @memberjunction/codegen-lib@5.3.0
  - @memberjunction/metadata-sync@5.3.0
  - @memberjunction/ai-cli@5.3.0
  - @memberjunction/server-bootstrap-lite@5.3.0
  - @memberjunction/query-gen@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/testing-cli@5.3.0
  - @memberjunction/db-auto-doc@5.3.0
  - @memberjunction/config@5.3.0
  - @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
- Updated dependencies [8d26189]
  - @memberjunction/codegen-lib@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server-bootstrap-lite@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/query-gen@5.2.0
  - @memberjunction/ai-cli@5.2.0
  - @memberjunction/metadata-sync@5.2.0
  - @memberjunction/testing-cli@5.2.0
  - @memberjunction/db-auto-doc@5.2.0
  - @memberjunction/config@5.2.0

## 5.1.0

### Minor Changes

- 61079e9: Add Open App system for installing, managing, and removing third-party apps via `mj app` CLI commands. Includes manifest validation, dependency resolution, schema isolation, migration execution, npm package management, and config-manager integration.

### Patch Changes

- Updated dependencies [f426d43]
- Updated dependencies [ae7e9e7]
  - @memberjunction/codegen-lib@5.1.0
  - @memberjunction/server-bootstrap-lite@5.1.0
  - @memberjunction/metadata-sync@5.1.0
  - @memberjunction/db-auto-doc@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/query-gen@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/testing-cli@5.1.0
  - @memberjunction/ai-cli@5.1.0
  - @memberjunction/config@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 93e1367: Replace flyway with skyway
- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/server-bootstrap-lite@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-cli@5.0.0
  - @memberjunction/codegen-lib@5.0.0
  - @memberjunction/config@5.0.0
  - @memberjunction/db-auto-doc@5.0.0
  - @memberjunction/metadata-sync@5.0.0
  - @memberjunction/query-gen@5.0.0
  - @memberjunction/testing-cli@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-cli@4.4.0
  - @memberjunction/codegen-lib@4.4.0
  - @memberjunction/db-auto-doc@4.4.0
  - @memberjunction/metadata-sync@4.4.0
  - @memberjunction/query-gen@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/server-bootstrap-lite@4.4.0
  - @memberjunction/testing-cli@4.4.0
  - @memberjunction/config@4.4.0

## 4.3.1

### Patch Changes

- f1b4a98: Restore singleton packages as regular dependencies in Angular Bootstrap and Explorer packages, and fix false positive error detection in CLI migrate command.
- 690f6e0: no migration
- Updated dependencies [86f6f48]
- Updated dependencies [690f6e0]
  - @memberjunction/codegen-lib@4.3.1
  - @memberjunction/ai-cli@4.3.1
  - @memberjunction/testing-cli@4.3.1
  - @memberjunction/config@4.3.1
  - @memberjunction/db-auto-doc@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/metadata-sync@4.3.1
  - @memberjunction/query-gen@4.3.1
  - @memberjunction/sqlserver-dataprovider@4.3.1
  - @memberjunction/server-bootstrap-lite@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/ai-cli@4.3.0
  - @memberjunction/server-bootstrap-lite@4.3.0
  - @memberjunction/metadata-sync@4.3.0
  - @memberjunction/codegen-lib@4.3.0
  - @memberjunction/db-auto-doc@4.3.0
  - @memberjunction/query-gen@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/testing-cli@4.3.0
  - @memberjunction/config@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [65ac988]
  - @memberjunction/codegen-lib@4.2.0
  - @memberjunction/ai-cli@4.2.0
  - @memberjunction/config@4.2.0
  - @memberjunction/db-auto-doc@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/metadata-sync@4.2.0
  - @memberjunction/query-gen@4.2.0
  - @memberjunction/sqlserver-dataprovider@4.2.0
  - @memberjunction/server-bootstrap-lite@4.2.0
  - @memberjunction/testing-cli@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- 9fab8ca: ESM Compatibility
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/codegen-lib@4.1.0
  - @memberjunction/db-auto-doc@4.1.0
  - @memberjunction/metadata-sync@4.1.0
  - @memberjunction/query-gen@4.1.0
  - @memberjunction/server-bootstrap-lite@4.1.0
  - @memberjunction/ai-cli@4.1.0
  - @memberjunction/testing-cli@4.1.0
  - @memberjunction/config@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- e9659be: Fix build error and eliminate warnings.
- Updated dependencies [e9659be]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/metadata-sync@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai-cli@4.0.0
  - @memberjunction/codegen-lib@4.0.0
  - @memberjunction/config@4.0.0
  - @memberjunction/db-auto-doc@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/query-gen@4.0.0
  - @memberjunction/testing-cli@4.0.0
  - @memberjunction/server-bootstrap-lite@4.0.0

## 3.4.0

### Minor Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values

### Patch Changes

- b0944c9: Add multi-schema support with configurable schema placeholders to MJCLI migrate command, add configurable entity package name to CodeGen, and fix node-flyway diagnostic issues
- e552e5f: no migration
- Updated dependencies [b0944c9]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [e552e5f]
- Updated dependencies [38d9596]
- Updated dependencies [a3961d5]
  - @memberjunction/codegen-lib@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/metadata-sync@3.4.0
  - @memberjunction/db-auto-doc@3.4.0
  - @memberjunction/query-gen@3.4.0
  - @memberjunction/config@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ai-cli@3.4.0
  - @memberjunction/testing-cli@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ai-cli@3.3.0
- @memberjunction/codegen-lib@3.3.0
- @memberjunction/metadata-sync@3.3.0
- @memberjunction/query-gen@3.3.0
- @memberjunction/sqlserver-dataprovider@3.3.0
- @memberjunction/testing-cli@3.3.0
- @memberjunction/db-auto-doc@3.3.0
- @memberjunction/config@3.3.0
- @memberjunction/core@3.3.0

## 3.2.0

### Patch Changes

- 011c820: Improve migration error diagnostics and fix parent agent chat handling to respect sub-agent responses
- Updated dependencies [cbd2714]
- Updated dependencies [454d2dd]
  - @memberjunction/metadata-sync@3.2.0
  - @memberjunction/db-auto-doc@3.2.0
  - @memberjunction/ai-cli@3.2.0
  - @memberjunction/codegen-lib@3.2.0
  - @memberjunction/query-gen@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/testing-cli@3.2.0
  - @memberjunction/config@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/metadata-sync@3.1.1
- @memberjunction/ai-cli@3.1.1
- @memberjunction/codegen-lib@3.1.1
- @memberjunction/config@3.1.1
- @memberjunction/db-auto-doc@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/query-gen@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1
- @memberjunction/testing-cli@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- 736e035: Point to the correct version of the v3 baseline db migration script
- Updated dependencies [f25f757]
  - @memberjunction/metadata-sync@3.0.0
  - @memberjunction/codegen-lib@3.0.0
  - @memberjunction/config@3.0.0
  - @memberjunction/ai-cli@3.0.0
  - @memberjunction/db-auto-doc@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/query-gen@3.0.0
  - @memberjunction/sqlserver-dataprovider@3.0.0
  - @memberjunction/testing-cli@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-cli@2.133.0
  - @memberjunction/codegen-lib@2.133.0
  - @memberjunction/db-auto-doc@2.133.0
  - @memberjunction/metadata-sync@2.133.0
  - @memberjunction/query-gen@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/testing-cli@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-cli@2.132.0
  - @memberjunction/codegen-lib@2.132.0
  - @memberjunction/db-auto-doc@2.132.0
  - @memberjunction/metadata-sync@2.132.0
  - @memberjunction/query-gen@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/testing-cli@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/metadata-sync@2.131.0
  - @memberjunction/ai-cli@2.131.0
  - @memberjunction/codegen-lib@2.131.0
  - @memberjunction/db-auto-doc@2.131.0
  - @memberjunction/query-gen@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/testing-cli@2.131.0

## 2.130.1

### Patch Changes

- Updated dependencies [8884553]
- Updated dependencies [cdea2b7]
  - @memberjunction/db-auto-doc@2.130.1
  - @memberjunction/metadata-sync@2.130.1
  - @memberjunction/ai-cli@2.130.1
  - @memberjunction/codegen-lib@2.130.1
  - @memberjunction/core@2.130.1
  - @memberjunction/query-gen@2.130.1
  - @memberjunction/sqlserver-dataprovider@2.130.1
  - @memberjunction/testing-cli@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/metadata-sync@2.130.0
  - @memberjunction/ai-cli@2.130.0
  - @memberjunction/codegen-lib@2.130.0
  - @memberjunction/db-auto-doc@2.130.0
  - @memberjunction/query-gen@2.130.0
  - @memberjunction/testing-cli@2.130.0

## 2.129.0

### Minor Changes

- 8e2ec79: migration

### Patch Changes

- Updated dependencies [20c360f]
- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [0fb62af]
- Updated dependencies [b684942]
- Updated dependencies [8e2ec79]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/metadata-sync@2.129.0
  - @memberjunction/core@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/codegen-lib@2.129.0
  - @memberjunction/ai-cli@2.129.0
  - @memberjunction/db-auto-doc@2.129.0
  - @memberjunction/query-gen@2.129.0
  - @memberjunction/testing-cli@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-cli@2.128.0
  - @memberjunction/codegen-lib@2.128.0
  - @memberjunction/db-auto-doc@2.128.0
  - @memberjunction/metadata-sync@2.128.0
  - @memberjunction/query-gen@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/testing-cli@2.128.0

## 2.127.0

### Patch Changes

- b748848: Add Gemini 3 Flash and GPT-5.2 AI models, enhance QueryGen with graph-based entity targeting, AI-powered semantic query naming, and optional external SQL file generation
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/core@2.127.0
  - @memberjunction/query-gen@2.127.0
  - @memberjunction/ai-cli@2.127.0
  - @memberjunction/codegen-lib@2.127.0
  - @memberjunction/db-auto-doc@2.127.0
  - @memberjunction/metadata-sync@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/testing-cli@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/metadata-sync@2.126.1
- @memberjunction/ai-cli@2.126.1
- @memberjunction/codegen-lib@2.126.1
- @memberjunction/db-auto-doc@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/query-gen@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1
- @memberjunction/testing-cli@2.126.1

## 2.126.0

### Patch Changes

- 142c950: Add new QueryGen package for AI-powered SQL query generation with retry mechanisms, vector similarity search, entity grouping, query validation and refinement, hierarchical category management, and configurable metadata export
- Updated dependencies [eae1a1f]
- Updated dependencies [142c950]
- Updated dependencies [703221e]
  - @memberjunction/db-auto-doc@2.126.0
  - @memberjunction/query-gen@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-cli@2.126.0
  - @memberjunction/codegen-lib@2.126.0
  - @memberjunction/metadata-sync@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/testing-cli@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/ai-cli@2.125.0
  - @memberjunction/codegen-lib@2.125.0
  - @memberjunction/db-auto-doc@2.125.0
  - @memberjunction/metadata-sync@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/testing-cli@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4be0ffa]
  - @memberjunction/core@2.124.0
  - @memberjunction/metadata-sync@2.124.0
  - @memberjunction/ai-cli@2.124.0
  - @memberjunction/codegen-lib@2.124.0
  - @memberjunction/db-auto-doc@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/testing-cli@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-cli@2.123.1
- @memberjunction/codegen-lib@2.123.1
- @memberjunction/db-auto-doc@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/metadata-sync@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1
- @memberjunction/testing-cli@2.123.1

## 2.123.0

### Patch Changes

- @memberjunction/ai-cli@2.123.0
- @memberjunction/codegen-lib@2.123.0
- @memberjunction/testing-cli@2.123.0
- @memberjunction/sqlserver-dataprovider@2.123.0
- @memberjunction/metadata-sync@2.123.0
- @memberjunction/db-auto-doc@2.123.0
- @memberjunction/core@2.123.0

## 2.122.2

### Patch Changes

- Updated dependencies [81f0c44]
  - @memberjunction/ai-cli@2.122.2
  - @memberjunction/codegen-lib@2.122.2
  - @memberjunction/db-auto-doc@2.122.2
  - @memberjunction/metadata-sync@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/testing-cli@2.122.2
  - @memberjunction/core@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-cli@2.122.1
- @memberjunction/codegen-lib@2.122.1
- @memberjunction/db-auto-doc@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/metadata-sync@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1
- @memberjunction/testing-cli@2.122.1

## 2.122.0

### Patch Changes

- 6de83ec: Add component linter enhancements with type inference and control flow analysis, DBAutoDoc query generation features, MCP server diagnostic tools, metadata sync improvements, and enhanced JWKS client with HTTP keep-alive connections and connection pooling to prevent socket hangups
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
- Updated dependencies [390070c]
  - @memberjunction/core@2.122.0
  - @memberjunction/db-auto-doc@2.122.0
  - @memberjunction/metadata-sync@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/codegen-lib@2.122.0
  - @memberjunction/ai-cli@2.122.0
  - @memberjunction/testing-cli@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/db-auto-doc@2.121.0
  - @memberjunction/ai-cli@2.121.0
  - @memberjunction/codegen-lib@2.121.0
  - @memberjunction/metadata-sync@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/testing-cli@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-cli@2.120.0
  - @memberjunction/codegen-lib@2.120.0
  - @memberjunction/metadata-sync@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/testing-cli@2.120.0
  - @memberjunction/db-auto-doc@2.120.0

## 2.119.0

### Patch Changes

- ed2394c: Add sample query generation feature with configurable maxTokens and maxTables options, fix config validation errors for commands that don't need database connection, and update DBAutoDoc documentation
- Updated dependencies [7dd7cca]
- Updated dependencies [ed2394c]
- Updated dependencies [139fd77]
- Updated dependencies [0a133df]
  - @memberjunction/core@2.119.0
  - @memberjunction/codegen-lib@2.119.0
  - @memberjunction/db-auto-doc@2.119.0
  - @memberjunction/ai-cli@2.119.0
  - @memberjunction/metadata-sync@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/testing-cli@2.119.0

## 2.118.0

### Minor Changes

- a49a7a8: migration

### Patch Changes

- Updated dependencies [a2901ff]
- Updated dependencies [a49a7a8]
- Updated dependencies [41c5b8d]
- Updated dependencies [78721d8]
- Updated dependencies [1bb5c29]
  - @memberjunction/db-auto-doc@2.118.0
  - @memberjunction/testing-cli@2.118.0
  - @memberjunction/metadata-sync@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/ai-cli@2.118.0
  - @memberjunction/codegen-lib@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [8c092ec]
- Updated dependencies [24b0734]
  - @memberjunction/core@2.117.0
  - @memberjunction/codegen-lib@2.117.0
  - @memberjunction/ai-cli@2.117.0
  - @memberjunction/metadata-sync@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/db-auto-doc@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [723a32d]
- Updated dependencies [81bb7a4]
- Updated dependencies [a860a7d]
- Updated dependencies [85542e4]
  - @memberjunction/codegen-lib@2.116.0
  - @memberjunction/core@2.116.0
  - @memberjunction/ai-cli@2.116.0
  - @memberjunction/metadata-sync@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/db-auto-doc@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [c29e21b]
  - @memberjunction/codegen-lib@2.115.0
  - @memberjunction/ai-cli@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/metadata-sync@2.115.0
  - @memberjunction/db-auto-doc@2.115.0
  - @memberjunction/core@2.115.0

## 2.114.0

### Patch Changes

- Updated dependencies [8f91cbe]
  - @memberjunction/codegen-lib@2.114.0
  - @memberjunction/ai-cli@2.114.0
  - @memberjunction/db-auto-doc@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/metadata-sync@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- @memberjunction/ai-cli@2.113.2
- @memberjunction/codegen-lib@2.113.2
- @memberjunction/metadata-sync@2.113.2
- @memberjunction/sqlserver-dataprovider@2.113.2
- @memberjunction/db-auto-doc@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [e237ca9]
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/ai-cli@2.112.0
  - @memberjunction/codegen-lib@2.112.0
  - @memberjunction/metadata-sync@2.112.0
  - @memberjunction/db-auto-doc@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai-cli@2.110.1
- @memberjunction/codegen-lib@2.110.1
- @memberjunction/db-auto-doc@2.110.1
- @memberjunction/metadata-sync@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Patch Changes

- Updated dependencies [02d72ff]
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/codegen-lib@2.110.0
  - @memberjunction/ai-cli@2.110.0
  - @memberjunction/metadata-sync@2.110.0
  - @memberjunction/db-auto-doc@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [1c155fb]
  - @memberjunction/metadata-sync@2.109.0
  - @memberjunction/ai-cli@2.109.0
  - @memberjunction/codegen-lib@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/db-auto-doc@2.109.0

## 2.108.0

### Patch Changes

- 1fa712a: Add improved logging for individual record errors.
- Updated dependencies [1fa712a]
- Updated dependencies [8a53629]
  - @memberjunction/metadata-sync@2.108.0
  - @memberjunction/ai-cli@2.108.0
  - @memberjunction/codegen-lib@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai-cli@2.107.0
- @memberjunction/codegen-lib@2.107.0
- @memberjunction/metadata-sync@2.107.0
- @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Patch Changes

- Updated dependencies [3ca1b36]
  - @memberjunction/codegen-lib@2.106.0
  - @memberjunction/metadata-sync@2.106.0
  - @memberjunction/ai-cli@2.106.0
  - @memberjunction/sqlserver-dataprovider@2.106.0

## 2.105.0

### Patch Changes

- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [dc50349]
- Updated dependencies [9b67e0c]
- Updated dependencies [f215288]
  - @memberjunction/codegen-lib@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/ai-cli@2.105.0
  - @memberjunction/metadata-sync@2.105.0

## 2.104.0

### Patch Changes

- 3f71ef4: Add new storage actions and external API integrations
  - Add 13 individual file storage actions
  - Add Gamma API integration for AI-powered presentation generation
  - Add Perplexity Search action for AI-powered web search with
    citations
  - Add centralized configuration system for MJStorage drivers and
    Core Actions
  - Complete Box SDK v10 migration for BoxFileStorage driver
  - Fix Box storage driver API endpoint errors (405 Method Not
    Allowed)
  - Fix CLI action parameter passing bug

- Updated dependencies [883933e]
- Updated dependencies [6e7f14a]
  - @memberjunction/codegen-lib@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/ai-cli@2.104.0
  - @memberjunction/metadata-sync@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- fcdc151: Modified bump command to skip core and global when bumping versions. Core and Global will be pinned at v2.100.3.
- Updated dependencies [addf572]
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/metadata-sync@2.103.0
  - @memberjunction/codegen-lib@2.103.0
  - @memberjunction/ai-cli@2.103.0

## 2.100.3

### Patch Changes

- Updated dependencies [30afb26]
  - @memberjunction/metadata-sync@2.100.3
  - @memberjunction/ai-cli@2.100.3
  - @memberjunction/codegen-lib@2.100.3
  - @memberjunction/sqlserver-dataprovider@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-cli@2.100.2
- @memberjunction/codegen-lib@2.100.2
- @memberjunction/metadata-sync@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-cli@2.100.1
- @memberjunction/codegen-lib@2.100.1
- @memberjunction/metadata-sync@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1

## 2.100.0

### Patch Changes

- @memberjunction/ai-cli@2.100.0
- @memberjunction/codegen-lib@2.100.0
- @memberjunction/metadata-sync@2.100.0
- @memberjunction/sqlserver-dataprovider@2.100.0

## 2.99.0

### Patch Changes

- @memberjunction/ai-cli@2.99.0
- @memberjunction/codegen-lib@2.99.0
- @memberjunction/metadata-sync@2.99.0
- @memberjunction/sqlserver-dataprovider@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-cli@2.98.0
- @memberjunction/codegen-lib@2.98.0
- @memberjunction/metadata-sync@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/ai-cli@2.97.0
- @memberjunction/codegen-lib@2.97.0
- @memberjunction/metadata-sync@2.97.0
- @memberjunction/sqlserver-dataprovider@2.97.0

## 2.96.0

### Patch Changes

- d7b5647: feat(metadata-sync): add deleteRecord feature for removing records via sync
  - Added deleteRecord directive to mark records for deletion in JSON files
  - Records with deleteRecord.delete=true are deleted during push operations
  - After successful deletion, adds deletedAt timestamp to track when deleted

- Updated dependencies [d7b5647]
- Updated dependencies [8e1c946]
  - @memberjunction/metadata-sync@2.96.0
  - @memberjunction/ai-cli@2.96.0
  - @memberjunction/codegen-lib@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0

## 2.95.0

### Patch Changes

- @memberjunction/ai-cli@2.95.0
- @memberjunction/codegen-lib@2.95.0
- @memberjunction/metadata-sync@2.95.0
- @memberjunction/sqlserver-dataprovider@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/ai-cli@2.94.0
- @memberjunction/codegen-lib@2.94.0
- @memberjunction/metadata-sync@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/metadata-sync@2.93.0
  - @memberjunction/codegen-lib@2.93.0
  - @memberjunction/ai-cli@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/ai-cli@2.92.0
  - @memberjunction/codegen-lib@2.92.0
  - @memberjunction/metadata-sync@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [70bf265]
  - @memberjunction/codegen-lib@2.91.0
  - @memberjunction/ai-cli@2.91.0
  - @memberjunction/metadata-sync@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0

## 2.90.0

### Patch Changes

- @memberjunction/codegen-lib@2.90.0
- @memberjunction/sqlserver-dataprovider@2.90.0
- @memberjunction/ai-cli@2.90.0
- @memberjunction/metadata-sync@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [34d456e]
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/ai-cli@2.89.0
  - @memberjunction/codegen-lib@2.89.0
  - @memberjunction/metadata-sync@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/ai-cli@2.88.0
  - @memberjunction/codegen-lib@2.88.0
  - @memberjunction/metadata-sync@2.88.0

## 2.87.0

### Patch Changes

- @memberjunction/ai-cli@2.87.0
- @memberjunction/codegen-lib@2.87.0
- @memberjunction/metadata-sync@2.87.0
- @memberjunction/sqlserver-dataprovider@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7675555]
  - @memberjunction/metadata-sync@2.86.0
  - @memberjunction/ai-cli@2.86.0
  - @memberjunction/codegen-lib@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [9b74582]
  - @memberjunction/metadata-sync@2.85.0
  - @memberjunction/ai-cli@2.85.0
  - @memberjunction/codegen-lib@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/ai-cli@2.84.0
  - @memberjunction/codegen-lib@2.84.0
  - @memberjunction/metadata-sync@2.84.0

## 2.83.0

### Patch Changes

- @memberjunction/ai-cli@2.83.0
- @memberjunction/codegen-lib@2.83.0
- @memberjunction/metadata-sync@2.83.0
- @memberjunction/sqlserver-dataprovider@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2ebf9c7]
  - @memberjunction/codegen-lib@2.82.0
  - @memberjunction/metadata-sync@2.82.0
  - @memberjunction/ai-cli@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0

## 2.81.0

### Patch Changes

- Updated dependencies [6d2d478]
- Updated dependencies [76cf3e3]
- Updated dependencies [971c5d4]
  - @memberjunction/codegen-lib@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/ai-cli@2.81.0
  - @memberjunction/metadata-sync@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-cli@2.80.1
- @memberjunction/codegen-lib@2.80.1
- @memberjunction/metadata-sync@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [7c5f844]
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/ai-cli@2.80.0
  - @memberjunction/codegen-lib@2.80.0
  - @memberjunction/metadata-sync@2.80.0

## 2.79.0

### Patch Changes

- @memberjunction/ai-cli@2.79.0
- @memberjunction/codegen-lib@2.79.0
- @memberjunction/metadata-sync@2.79.0
- @memberjunction/sqlserver-dataprovider@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [ef7c014]
- Updated dependencies [d9abd67]
- Updated dependencies [4652675]
  - @memberjunction/ai-cli@2.78.0
  - @memberjunction/codegen-lib@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/metadata-sync@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/codegen-lib@2.77.0
  - @memberjunction/metadata-sync@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [7dabb22]
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/metadata-sync@2.76.0
  - @memberjunction/codegen-lib@2.76.0

## 2.75.0

### Patch Changes

- Updated dependencies [9ccd145]
- Updated dependencies [4ee29f2]
  - @memberjunction/codegen-lib@2.75.0
  - @memberjunction/metadata-sync@2.75.0
  - @memberjunction/sqlserver-dataprovider@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
  - @memberjunction/codegen-lib@2.74.0
  - @memberjunction/metadata-sync@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0

## 2.73.0

### Patch Changes

- @memberjunction/codegen-lib@2.73.0
- @memberjunction/sqlserver-dataprovider@2.73.0
- @memberjunction/metadata-sync@2.73.0

## 2.72.0

### Patch Changes

- @memberjunction/codegen-lib@2.72.0
- @memberjunction/metadata-sync@2.72.0
- @memberjunction/sqlserver-dataprovider@2.72.0

## 2.71.0

### Patch Changes

- e75f0a4: Major AI Agent and AI Prompt Management Enhancements
  - **AI Agent Forms**: Complete redesign with comprehensive sub-agent creation, advanced settings management, and transaction-based persistence
  - **AI Prompt Forms**: Implemented atomic "Create New Prompt" feature with template linking and proper MemberJunction navigation
  - **User Permissions**: Added comprehensive user permission reflection across AI forms and dashboards
  - **UX Improvements**: Enhanced prompt selector with visual indicators for already linked prompts, proper cancel/revert functionality
  - **Template Management**: Resolved template management issues with improved template editor and selector dialogs
  - **Sub-Agent System**: Full implementation of sub-agent selector with deferred transactions and database constraint compliance
  - **Advanced Settings**: New dialogs for AI Agent prompts, sub-agents, and actions with modern UI components
  - **CLI**: Fixed AUTH0 environment variable casing in install command

  This release significantly improves the AI management experience with better transaction handling, user permissions, and modern UI components.

- 5a127bb: Remove status badge dots
- Updated dependencies [5a127bb]
  - @memberjunction/codegen-lib@2.71.0
  - @memberjunction/metadata-sync@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0

## 2.70.0

### Patch Changes

- @memberjunction/codegen-lib@2.70.0
- @memberjunction/metadata-sync@2.70.0
- @memberjunction/sqlserver-dataprovider@2.70.0

## 2.69.1

### Patch Changes

- @memberjunction/codegen-lib@2.69.1
- @memberjunction/metadata-sync@2.69.1
- @memberjunction/sqlserver-dataprovider@2.69.1

## 2.69.0

### Patch Changes

- @memberjunction/codegen-lib@2.69.0
- @memberjunction/metadata-sync@2.69.0
- @memberjunction/sqlserver-dataprovider@2.69.0

## 2.68.0

### Patch Changes

- 035690c: MetadataSync pull operations major improvements
  - **JSON Property Ordering**: Fixed inconsistent JSON property ordering
    across metadata files by implementing JsonWriteHelper with
    deterministic serialization
  - **File Write Batching**: Replaced individual file writes with
    batching system for 90% performance improvement and eliminated write
    conflicts
  - **RelatedEntities Support**: Added complete support for pulling
    related entities as embedded collections with foreign key references
    (@parent:ID syntax)
  - **Field Configuration Options**:
    - Added `ignoreNullFields` option to exclude null values during pull
      operations
    - Added `ignoreVirtualFields` option to exclude virtual fields from
      pulled data
  - **ExternalizeFields Implementation**: Complete field externalization
    functionality with:
    - Configurable file patterns with placeholders ({Name}, {ID}, etc.)
    - Smart merge strategy support preserving existing @file: references
    - Enhanced checksum calculation including external file content
    - Automatic JSON formatting and filename sanitization

  - **Change Detection**: Fixed checksum calculation for related entities
    to prevent unnecessary timestamp updates
  - **Bug Fixes**: Resolved critical issue where new record operations
    overwrote existing record updates in batch system

  These improvements provide robust, performant, and feature-complete
  metadata synchronization with proper change tracking and file
  organization.

- Updated dependencies [035690c]
- Updated dependencies [a6b43d0]
- Updated dependencies [23250f1]
- Updated dependencies [732c04a]
  - @memberjunction/metadata-sync@2.68.0
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/codegen-lib@2.68.0

## 2.67.0

### Patch Changes

- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/codegen-lib@2.67.0
  - @memberjunction/metadata-sync@2.67.0

## 2.66.0

### Patch Changes

- Updated dependencies [7e22e3e]
  - @memberjunction/codegen-lib@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/metadata-sync@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/metadata-sync@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/codegen-lib@2.65.0

## 2.64.0

### Patch Changes

- @memberjunction/codegen-lib@2.64.0
- @memberjunction/metadata-sync@2.64.0
- @memberjunction/sqlserver-dataprovider@2.64.0

## 2.63.1

### Patch Changes

- @memberjunction/codegen-lib@2.63.1
- @memberjunction/metadata-sync@2.63.1
- @memberjunction/sqlserver-dataprovider@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [00e19b4]
  - @memberjunction/metadata-sync@2.63.0
  - @memberjunction/codegen-lib@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0

## 2.62.0

### Patch Changes

- @memberjunction/codegen-lib@2.62.0
- @memberjunction/sqlserver-dataprovider@2.62.0
- @memberjunction/metadata-sync@2.62.0

## 2.61.0

### Patch Changes

- @memberjunction/codegen-lib@2.61.0
- @memberjunction/sqlserver-dataprovider@2.61.0
- @memberjunction/metadata-sync@2.61.0

## 2.60.0

### Patch Changes

- Updated dependencies [6eabd10]
  - @memberjunction/codegen-lib@2.60.0
  - @memberjunction/metadata-sync@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/codegen-lib@2.59.0
- @memberjunction/metadata-sync@2.59.0
- @memberjunction/sqlserver-dataprovider@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [a5f0905]
- Updated dependencies [264bdc9]
  - @memberjunction/metadata-sync@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/codegen-lib@2.58.0

## 2.57.0

### Minor Changes

- 0ba485f: various bug fixes

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/metadata-sync@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/codegen-lib@2.57.0

## 2.56.0

### Patch Changes

- 17c7634: Integrate MetadataSync commands into MJCLI
  - Refactored MetadataSync from standalone CLI to reusable library
  - Moved all sync commands under `mj sync` namespace in MJCLI
  - Added service-based architecture for better modularity
  - Removed oclif dependencies from MetadataSync package

- Updated dependencies [17c7634]
  - @memberjunction/metadata-sync@2.56.0
  - @memberjunction/codegen-lib@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0

## 2.55.0

### Patch Changes

- Updated dependencies [9232ce9]
  - @memberjunction/codegen-lib@2.55.0

## 2.54.0

### Patch Changes

- @memberjunction/codegen-lib@2.54.0

## 2.53.0

### Patch Changes

- @memberjunction/codegen-lib@2.53.0

## 2.52.0

### Patch Changes

- @memberjunction/codegen-lib@2.52.0

## 2.51.0

### Patch Changes

- @memberjunction/codegen-lib@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/codegen-lib@2.50.0

## 2.49.0

### Minor Changes

- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [72cbb2c]
- Updated dependencies [62cf1b6]
  - @memberjunction/codegen-lib@2.49.0

## 2.48.0

### Patch Changes

- @memberjunction/codegen-lib@2.48.0

## 2.47.0

### Patch Changes

- Updated dependencies [31afe2a]
- Updated dependencies [6e60efe]
  - @memberjunction/codegen-lib@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/codegen-lib@2.46.0

## 2.45.0

### Patch Changes

- @memberjunction/codegen-lib@2.45.0

## 2.44.0

### Patch Changes

- @memberjunction/codegen-lib@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/codegen-lib@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/codegen-lib@2.42.1

## 2.42.0

### Patch Changes

- @memberjunction/codegen-lib@2.42.0

## 2.41.0

### Patch Changes

- @memberjunction/codegen-lib@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/codegen-lib@2.40.0

## 2.39.0

### Patch Changes

- @memberjunction/codegen-lib@2.39.0

## 2.38.0

### Patch Changes

- @memberjunction/codegen-lib@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/codegen-lib@2.37.1

## 2.37.0

### Patch Changes

- @memberjunction/codegen-lib@2.37.0

## 2.36.1

### Patch Changes

- @memberjunction/codegen-lib@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
  - @memberjunction/codegen-lib@2.36.0

## 2.35.1

### Patch Changes

- @memberjunction/codegen-lib@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/codegen-lib@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/codegen-lib@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/codegen-lib@2.34.1

## 2.34.0

### Patch Changes

- @memberjunction/codegen-lib@2.34.0

## 2.33.0

### Patch Changes

- @memberjunction/codegen-lib@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/codegen-lib@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/codegen-lib@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/codegen-lib@2.32.0

## 2.31.0

### Patch Changes

- Updated dependencies [946b64e]
- Updated dependencies [45a552e]
  - @memberjunction/codegen-lib@2.31.0

## 2.30.0

### Patch Changes

- Updated dependencies [90dd865]
- Updated dependencies [a3ab749]
  - @memberjunction/codegen-lib@2.30.0

## 2.29.2

### Patch Changes

- 7a9ee63: Adjust exports to avoid loading config during build
- Updated dependencies [07bde92]
- Updated dependencies [598b9b5]
  - @memberjunction/codegen-lib@2.29.2

## 2.28.0

### Patch Changes

- @memberjunction/codegen-lib@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/codegen-lib@2.27.1

## 2.27.0

### Patch Changes

- @memberjunction/codegen-lib@2.27.0

## 2.26.1

### Patch Changes

- Updated dependencies [896ada0]
- Updated dependencies [a8ff81f]
  - @memberjunction/codegen-lib@2.26.1

## 2.26.0

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/codegen-lib@2.26.0

## 2.25.0

### Patch Changes

- Updated dependencies [fd07dcd]
  - @memberjunction/codegen-lib@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/codegen-lib@2.24.1

## 2.24.0

### Patch Changes

- Updated dependencies [b5d480c]
- Updated dependencies [871fa69]
- Updated dependencies [93d3ee2]
  - @memberjunction/codegen-lib@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/codegen-lib@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/codegen-lib@2.23.1

## 2.23.0

### Minor Changes

- cae74af: Added some better handling of the tag argument for `mj migrate` so semver strings like `2.22.2` work as well as properly formatted tags like `v2.22.2`.

  #### Unrelated tweak that triggers a minor version

  Also added a flyway variable to the repeatable metadata maintenance migration to ensure it runs every time (not just every time its checksum changes).

### Patch Changes

- Updated dependencies [38b7507]
  - @memberjunction/codegen-lib@2.23.0

## 2.22.2

### Patch Changes

- @memberjunction/codegen-lib@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/codegen-lib@2.22.1

## 2.22.0

### Patch Changes

- Updated dependencies [9660275]
  - @memberjunction/codegen-lib@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/codegen-lib to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.20.0

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.19.0

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Bump @memberjunction/codegen-lib to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Bump @memberjunction/codegen-lib to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:28 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/codegen-lib to v2.16.0

## 2.15.2

Mon, 13 Jan 2025 18:14:29 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/codegen-lib to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/codegen-lib to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/codegen-lib to v2.13.3

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)

## 2.6.0

Sat, 28 Sep 2024 00:19:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

## 2.5.2

Sat, 28 Sep 2024 00:06:03 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

## 2.5.0

Fri, 20 Sep 2024 16:17:07 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.7.0

Wed, 12 Jun 2024 18:53:38 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.5.3

Tue, 11 Jun 2024 04:01:38 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)

## 1.4.0

Sat, 25 May 2024 15:30:17 GMT

### Minor changes

- Updates to SQL scripts (craig.adam@bluecypress.io)

## 1.1.3

Fri, 26 Apr 2024 23:48:54 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.1.2

Fri, 26 Apr 2024 21:11:21 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Add more validation in install script (craig.adam@bluecypress.io)

## 1.1.1

Fri, 26 Apr 2024 17:57:09 GMT

### Patches

- Check node version in install (closes #161) (craig.adam@bluecypress.io)

## 1.1.0

Fri, 26 Apr 2024 15:23:26 GMT

### Minor changes

- Add CLI package (craig.adam@bluecypress.io)
