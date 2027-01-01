# @memberjunction/generic-database-provider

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

- 489bca4: Add native per-page password protection for MJ Pages, including reusable salted `scrypt` password hashing and memorable passcode generation in `@memberjunction/encryption`, additive SQL Server and PostgreSQL migrations for `MJ: Pages` (`IsPasswordProtected`, `PasswordHash`, `PasswordHint`, `PasswordUpdatedAt`), server-only field registration and snapshot omission across `@memberjunction/core` and the SQL Server / PostgreSQL data providers, strict server-side `PasswordHash` redaction and write guards in `MJPageEntityServer`, the `Pages: Set Page Password` server action, BrandKit-styled zero-leak SSR unlock gate with signed HttpOnly cookies and brute-force rate limiting in `PagesEdgeRouter`, and the Password Protection authoring panel in `@memberjunction/ng-pages` and the Pages Explorer dashboard.
- b1ad22f: Close three row-level security gaps:
  - The `UI` role now reads and changes only its own `MJ: User Favorites` and `MJ: Workspace Items` (items in workspaces the user owns), through the existing `UI: Own Personal Rows by UserID` filter and a new `UI: Own Workspace Items` filter. Before, any signed-in user could list every colleague's favorites and workspace items. The `System` role keeps full access.
  - A server-side saved-query `RunQuery` with no user (no `contextUser` and no ambient session user) is now refused with "User not found in metadata and no contextUser provided to RunQuery()", as `RunView` already refused. It used to run with no query permission or field-level security check. Server code running on its own behalf must pass the system user.
  - Anonymous magic-link visitors, who all sign in as one shared Anonymous user, no longer share one saved workspace. Explorer keeps an anonymous session's workspace in the browser tab only (never reading or saving a `MJ: Workspaces` row), and the Magic Link Baseline and Widget Guest roles now give the shared Anonymous user no `MJ: Workspaces` rows (Widget Guest: no `MJ: User Favorites` rows either). Named magic-link users keep their saved workspace.
  - The same applies to the shared Anonymous user's other per-user rows: Magic Link Baseline and Widget Guest now give it no `MJ: User Settings`, `MJ: User Record Logs`, `MJ: User Applications` or `MJ: User Notification Preferences` rows (Widget Guest: no `MJ: User Notifications` either). In the browser, such a session keeps its settings in memory for the visit (`UserInfoEngine.SetSetting`, kept across cache reloads), keys its workspace journal by the tab's magic-link session (`GetMagicLinkSessionScope` in `@memberjunction/ng-auth-services/preload`) and writes no record-access log. `IsSharedAnonymousUserID` in `@memberjunction/core` identifies the shared Anonymous user, including in a browser, where `UserInfo` does not carry `IsMagicLinkAnonymous`.

### Patch Changes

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

- 14c53f6: Share `RunQuery` cache slots across callers whose effective row-level security posture matches, using a lazy-loaded live-catalog view dependency and policy graph on SQL Server and PostgreSQL, fail-closed posture verification, live cache-leak fixes (Record Changes, Enrichment, audit on hit, pre-cache `ServerParameters`/`TimeZone`, fail-closed column filter, narrowed-caller guards), and server-side wiring of `Query.CacheEnabled` / `Query.CacheTTLMinutes`.

  **Behavior note:** Saved queries with `CacheEnabled = 1` (and no `CacheValidationSQL`) now automatically cache results on server-side `RunQuery` calls for `CacheTTLMinutes` (defaulting to 5 minutes when blank), unless the caller passes `CacheLocal: false`. Cache hits return the full `RunQueryResult` shape with mutable cloned rows; write-then-read freshness within the TTL window follows standard TTL semantics (invalidated on query definition edits).

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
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
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [98723d6]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/ai-vectors-memory@6.3.0-edge.9
  - @memberjunction/sql-parser@6.3.0-edge.9
  - @memberjunction/encryption@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/query-processor@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/aiengine@6.3.0-edge.9
  - @memberjunction/queue@6.3.0-edge.9
  - @memberjunction/geo-core@6.3.0-edge.9
  - @memberjunction/sql-dialect@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 0e177fd: Enforce an unbypassable Entity-Layer Agent Inbox Binding Guard alongside the 2-Layer Inbox Action Binding Gate: add browser-safe ambient `AgentExecutionContext` (`@memberjunction/core`) backed by Node `AsyncLocalStorage` (`NodeAsyncAgentExecutionContextTracker` in `@memberjunction/generic-database-provider`) and wired into `BaseAgent.Execute` / `ExecuteSingleAction` / `StartBridgeRealtimeSession` / `AgentPreExecutionRAG.Execute` (`@memberjunction/ai-agents`), partition `ProviderBase.ComputeRunViewDedupContextScope` by active `AgentID`, and guard all 5 personal Inbox entities (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) across `BaseEntity.Load`/`InnerLoad`/`Save`/`Delete`, `PreRunView`/`PostRunView`, `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity` so unbound agents (e.g. `Sage` via `Scoped Search`, `Get Record`, `Get Records`, saved views, or `MJ: Record Changes`) fail closed with `AgentInboxBindingError` while human UI callers, background sync, and bound agents continue unaffected. Remove `IsEnabledForOrg` and `AllowMultiplePerUser` from `metadata/user-connected-account-types/.user-connected-account-types.json` so `mj sync push` never overwrites live org connector toggles, add Microsoft 365 delegated Graph scopes (`User.ReadBasic.All` default + `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Chat.ReadWrite`, `ChannelMessage.Send`, `ChatMessage.Send` optional) across metadata, catalogs, allowlists, and `guides/USER_CONNECTED_ACCOUNTS_GUIDE.md`, and restrict the external-recipient confirmation error suffix in `inbox-core` composers so it never appears on permission or provider dispatch errors.
- 43a2a7c: Block zero-relation synthetic SQL across all agents and enforce database query execution grounding on `QueryBuilderAgent` (including `Query Strategist`) and shared agent prompts/skills so agents cannot run fabricated `VALUES` / literal-only SQL or emit ungrounded Data Artifact rows when database queries fail or return zero rows:
  - Add `ClientClauseScreen.IsZeroRelationSyntheticSelect` to block zero-relation read-only `SELECT` / `VALUES` statements across SQL Server and PostgreSQL — including literals, standalone `VALUES`, `AS [NOT] MATERIALIZED` CTE `VALUES`, zero-`FROM` scalar/function queries (`SELECT GETDATE()`, `SELECT now()`, date arithmetic), and standalone built-in row generators (`OPENJSON`, `generate_series`, `unnest`, etc.) — while permitting legitimate `VALUES` / generator joins against real views, user table-valued functions, scalar `FROM` expressions (`EXTRACT`/`TRIM`/`SUBSTRING`), and real `{{query:"..."}}` composition macros in relation slots.
  - Enforce `IsZeroRelationSyntheticSelect` inside `CheckAdhocSQL` (`@memberjunction/core-actions`) so `Run Ad-hoc Query` and `Create List From Query` block zero-relation synthetic SQL for every agent (including Sage, Research Agent, and skill-based callers).
  - Add declarative `BaseAgentNextStep.discardHeldCompletionChange` (`@memberjunction/ai-core-plus`) so step validators can instruct the loop runtime to discard pending/held completion payload changes and report native payload tool calls as rejected (`isError: true`), including when paired with `ask_user` or replaced by execution guardrails.
  - Validate in `QueryBuilderAgent.validateChatNextStep` and `validateSuccessNextStep` that any turn introducing or modifying non-empty `rows`/`tables[].rows`, `computations`, or positive `metadata.rowCount` has at least one succeeded, non-synthetic query execution (`Run Ad-hoc Query`, `Run Stored Query`, or subclass overrides via `QueryBuilderAgent.GetQueryExecutionActionNames()`, directly or inside `Sub-Agent` / `Pipeline` steps) with non-empty results and no failed/synthetic payload SQL; roll back ungrounded payload mutations on retry/failure, forward `chatHandlingOption`, and populate `stepEntity.SubAgentRun` uniformly across child/related/parallel sub-agent paths (so related and parallel sub-agent token and cost totals now roll up into the parent agent run's totals).
  - Configure `Query Strategist` to run under `DriverClass: "QueryBuilderAgent"` and add explicit data-integrity and honest-failure rules to Query Builder, Query Strategist, Database Research Agent, Sage, and the shared Data Analysis & Queries skill.

### Patch Changes

- 3aa674d: Improve state-management, resource-lifecycle, and concurrency consistency across lease, cache, OAuth/MCP session, auth provider, realtime, and database transaction modules:
  - Advance lease generation counters on policy adjustments, denials, and lease replacements in `ControlLeaseManager`, reject duplicate or overlapping pending lease requests, end a lease request that nobody answers within 2 minutes, and preserve persisted checkpoint metadata in `ValidateRunawayCheckpoint`.
  - Serialize OAuth token refreshes and revocations with per-connection state epochs in `TokenManager`, let its read and refresh methods take the same optional `provider` as its write methods, coordinate discovery cache writes against concurrent invalidations in `AuthServerDiscovery`, isolate per-request MCP session contexts via `AsyncLocalStorage` in `SessionAccess`/`Server`, and register streamable HTTP sessions during initialization in `StreamableHttpHandler`.
  - Coordinate concurrent credential refreshes with monotonic session epochs and sequence numbers in `BaseRealtimeClient`, serialize frame captures with post-await lifecycle checks in `VisualPerceptionPump`, and make claim redemption, revocation and expiry in `IdentityClaimEngineServer` change the status at most once (`RevokeClaim` returns whether it revoked the claim) and let users with only the UI role redeem claims.
  - Guard memoized permission writes against concurrent invalidations in `ArtifactPermissionDelegate`, ensure in-flight read and probe caches recover cleanly on errors and maintain caller-scope isolation in `GraphEngine` and `SearchEngineBase`, and order full reloads against newer per-user removal tombstones in `UserCache`.
  - Coalesce concurrent initialization and token refresh flows with proper teardown cleanup across `MJAuth0Provider`, `MJMSALProvider`, and `MJOktaProvider`, and ensure `PostgreSQLDataProvider` rejects ambient queries on doomed transactions, releases failed-rollback clients with error flags, and preserves statement timeouts under own-connection execution.

- 077e75d: Fix concurrency, ordering, transaction lifecycle, cache invalidation, and state-management bugs across core, global, network, database provider, Redis, and schema engine packages:
  - `@memberjunction/core`: serialize RunView cache invalidations with `ApplyRowChanges`, keep slots stored during a clear or an eviction reachable by invalidation, skip slots that are being rewritten when evicting, hold entity-event batch `pendingEntities` until async cache apply/invalidation finishes, route full `reloadStaleCachedMetadata` reloads through `ReloadMetadata` single-flight locking, and track per-property mutation generations in `BaseEngine` so older external row deltas cannot regress newer rows.
  - `@memberjunction/core-entities`: await any in-flight flush promise before returning in `ApplicationSettingEngine.FlushPendingSettings` and `UserInfoEngine.FlushPendingSettings`.
  - `@memberjunction/core-entities-server`: serialize system-user field-security guard check-and-write paths across concurrent `UserRole` and `EntityFieldPermission` mutations using a transaction-scoped database advisory lock combined with an in-process queue per provider, and roll back a guarded write that reports failure.
  - `@memberjunction/generic-database-provider`: close the `LocalCacheManager` entity-event batch inside `WithTransactionLock` while waiting for the cache store after the lock is released, and promote parent-scope post-commit tasks when nested savepoint creation fails.
  - `@memberjunction/global`: protect `KeyedSerialTaskQueue` callbacks and epoch-scoped flush counters, coalesce concurrent `ShutdownRegistry.ShutdownAll` calls and drain mid-shutdown registrations, record replayable events before live dispatch in `MJGlobal.RaiseEvent`, and isolate `null`/`undefined` vs string cache keys in `ClassFactory.GetRegistration`.
  - `@memberjunction/network-utils`: clamp `RateLimiter` burst capacity to at least `1`, keep throttle freeze windows monotonic in `ReportThrottle`, and move `HttpClient` `OnResponse` callbacks outside the retry loop.
  - `@memberjunction/postgresql-dataprovider`: verify new pools before publishing and guard concurrent `Initialize`/`Close` calls with a lifecycle generation counter in `PGConnectionManager` (a replaced `Initialize` settles with the result of the newer call), and destroy dirty standalone clients or throw on `COMMIT` returning `ROLLBACK` in `PostgreSQLTransactionGroup`.
  - `@memberjunction/redis-provider`: handle failed `WithKeyLock` renewals instead of advancing `confirmedAt`, and retry `SubscribeToChannel` if a concurrent unsubscribe detaches the handler set.
  - `@memberjunction/schema-engine`: fix migration mutex lock stealing, stop post-migration pipeline fallthrough when `RunCodeGen` fails, serialize concurrent `RunPipelineBatch` calls (a waiting batch is validated at once, reported as `run.queued`, and refused with an `RSUError` when the API restarts or after `RSU_PIPELINE_WAIT_TIMEOUT_MS`, default 20 minutes), and prevent `RunPipelineBatchWithRetry` from replaying committed DDL migrations.
  - `@memberjunction/sqlserver-dataprovider`: always mark ended or abandoned physical transaction handles in `_endedHandles`, prevent stale in-flight scans/probes from overwriting invalidated view-column-order and MSTVF capability caches, avoid releasing pinned pool connections while a TDS query is still in-flight after SQL logging rejects, and cancel a request that is still running when its transaction is rolled back.

- 89b1eeb: Add PostgreSQL support (including SSL and token auth) and clean pool teardown to `@memberjunction/ai-cli`, await action execution log persistence before provider shutdown, and allow runtime CLI commands (`mj queue *` and `mj ai *`) to authenticate with `DB_USERNAME`/`DB_PASSWORD` (`DB_USER` is accepted as an alias) without requiring `CODEGEN_DB_*` credentials. These commands send the user identity that row-level security policies check, keep running when PostgreSQL drops an idle connection, and refuse to mix the runtime and CodeGen logins. `mj ai` follows `dbEncrypt` and `dbTrustServerCertificate` on SQL Server, where it used to always trust the server certificate. The `mj.config.cjs` in the MJ repo turns an unset `DB_TRUST_SERVER_CERTIFICATE` into `false`, as `mj migrate` does, so a server with a self-signed certificate now needs `DB_TRUST_SERVER_CERTIFICATE=1`; the error says so.
- f6f497a: Fix nine PostgreSQL runtime, migration-converter, CodeGen, workspace, and durable-execution bugs while maintaining full SQL Server parity:
  - **PG-BUG-01 (`SqlLogger` & `PostgreSQLDialect`)**: Use dialect-aware `sql-formatter` (`postgresql` vs `tsql`), comment/string-aware T-SQL `BEGIN`/`END` post-processing, collision-free placeholder masking, and lexically sound `EscapeFlywayStringInterpolation` for dollar-quoted scalar strings and `DO`/`AS` bodies.
  - **PG-BUG-02 & PG-BUG-09 (`SQLConverter`, `SQLGlotTS`, `MJCLI`)**: Emit quoted schema creation headers when converting `--split --schema <app>`, preserve `${flyway:defaultSchema}`, add scope- and schema-aware `BOOLEAN` `1`/`0` literal coercion across `INSERT ... SELECT`, `UNION`/`EXCEPT`/`INTERSECT`, `UPDATE`/`DELETE` joins, `ISNULL`/`COALESCE`, CTEs, correlated subqueries, and incremental cross-file DDL delta tracking without future-migration leakage.
  - **PG-BUG-03, PG-BUG-04 & PG-BUG-08 (`CodeGenLib`)**: Preserve `AllowsNull = false` on virtual entity primary keys and soft PKs, recognize materialized views (`relkind IN ('v','m')`), harden case-insensitive/escaped `excludeTables`/`excludeSchemas` matching, detect base views missing newly-added physical table columns on PostgreSQL (`relkind = 'r'`), honor `baseViewExcludedFields` with `extraBaseTableColumns`, and keep `EntityField` sequence aligned after `ALTER TABLE ADD COLUMN`.
  - **PG-BUG-05 (`MJCLI` `dev-workspace`)**: Respect `0.x` semver compatibility lines, prune excluded-importer and family-shadowed transitive subgraphs in both pnpm and npm lockfiles, and lift same-line resolutions within voting members so direct overrides never downgrade required transitive exports.
  - **PG-BUG-06 (`SplitTests`, `MJCore`)**: Persist `SplitTestEngine.RecordExposure` events when `MJ: Engagement Events` sets `AllowCreateAPI = false` through full `BaseEntity.Save()` via a database-provider-only `AllowServerInternalCreate` / `AllowServerInternalUpdate` gate (keeping external GraphQL `AllowCreateAPI = false` closed), preserving Deny-wins role `CanCreate` + API-key scope, Create FLS suppression, Create RLS, validation, hooks, least-privilege stored procedures (`spUpdateSplitTestAssignment` + `spCreateEngagementEvent`), `RecordChange` audit history, transaction-scoped advisory/applock serialization, and post-commit privacy scrubbing.
  - **PG-BUG-07 (`MJExplorer`)**: Declare direct `decimal.js` and `react-aria` dependencies in `packages/MJExplorer/package.json` for strict pnpm workspaces.
  - **PG-PARITY-01 (`MJCore`, `TaskGraph`, `MJServer`)**: Enable `TaskGraphDispatcher` and `MJServerWorkQueueProviderSource` on PostgreSQL via `CreateIndependentInstance` / `ReleaseIndependentInstance`, drain nested transactions on release, serialize/drain task heartbeats, release failed execution providers before acquiring failure providers, guard `Stop()` during startup/recovery, and duck-type `mssql.ConnectionPool`.

- e47b858: Ensure `RunViewsWithCacheCheck` verifies freshness against the database for reads scoped by row-level security instead of trusting unverified server cache slots, preventing stale empty results after access is granted via a related table (#6060).
- 2da739a: When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck), the REST view endpoints, the MCP server's view tools, the A2A server's entity query and the entity communication recipient view now return a fixed message, whether the provider returns the failure or throws it. The provider's message is written to the server log. A field-level security refusal and an entity read-permission refusal keep their own message: the provider now marks them (`MarkClientSafeRefusal` / `IsClientSafeRefusal` in `@memberjunction/core`) so the fixed message does not replace them.
- a0a744f: Add bounded iterative agent payload guardrails (`PayloadSizeGuard` + `WorkflowBudget` `PayloadBytes` ceiling), reader-first versioned encryption envelopes (`$ENC$<keyId>:<keyVersion>$...`) with atomic single-transaction key rotation (`PreserveAllCiphertext` + `RegisterEncryptedStore`), and the shared `AIConfidenceSignal` contract with `<mj-ai-confidence-badge>` and `<mj-ai-explanation-panel>` L1 Angular components.

  By default (`legacy` write mode), all readers parse both versioned and unversioned envelopes while writers continue emitting rolling-upgrade-compatible envelopes for all existing key versions until operators opt in via `MJ_ENCRYPTION_VERSIONED_ENVELOPES=always` once all readers are upgraded. For AEAD ciphers (such as `AES-256-GCM`), unversioned legacy envelopes remain decryptable after rotation via authenticated historical fallback; key rotation executes inside a single outer database transaction with preflight validation of target version, field writability, historical key material identity, and store transaction/rollback participation.

- b7002ac: Harden `PipelineProgressResolver` with server-internal `OwnerUserID` propagation across all publishers (`PipelineProgressResolver`, `AutotagPipelineResolver`, `VectorizeEntityResolver`, `MJDuplicateRunEntityServer`), fail-closed `PipelineProgressFilter`, and per-run owner enforcement on `PublishPipelineProgress`. Add a single-source-of-truth schema-driven GraphQL resolver coverage ratchet (`.github/scripts/lib/graphql-resolver-coverage-core.mjs`, `resolver-coverage-manifest.json`, and thin CLI wrapper `check:resolver-coverage`) covering all 84 `*Resolver.ts` files (382 operations, 12 subscriptions) with explicit `COVERAGE_MANIFEST_CLAIMS` verification, honest uncovered reasons, and shrink-only git merge-base comparison, plus hardened adversarial GraphQL pen-IT check bundles (`IT-MJ-0351`..`IT-MJ-0353`).
- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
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
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [e1a822c]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [8315c81]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [161144b]
- Updated dependencies [3cbc00a]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/ai-vectors-memory@6.3.0-edge.8
  - @memberjunction/sql-dialect@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/encryption@6.3.0-edge.8
  - @memberjunction/sql-parser@6.3.0-edge.8
  - @memberjunction/queue@6.3.0-edge.8
  - @memberjunction/query-processor@6.3.0-edge.8
  - @memberjunction/geo-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- e6e8007: Add multi-tenant Canon extension seams:
  - Add `ReplacesAppLayerRoleFilter` on `ServerSecurityPredicateOptions` (`@memberjunction/core`) and support it in `GenericDatabaseProvider.shouldSkipAppLayerRoleRLS()` (`@memberjunction/generic-database-provider`) so trusted `PreRunView` security hooks enforcing a non-trivial SQL predicate can replace allow-listed stock app-layer `ReadRLSFilter`s when native DB RLS is off on the entity (failing closed on trivial predicates, non-allowlisted custom role filters, active native DB RLS, materialized targets, and always keeping API-key row filters).
  - Export `GRAPH_PERMISSION_PROVIDER_KEY`, `GetGraphPermissionProvider()` (with runtime `instanceof GraphPermissionProvider` guard), and `HasCustomGraphPermissionProvider()` in `@memberjunction/core-entities`, route all 16 `GraphPermissionProvider` instantiations across `MJCoreEntities`, `MJCoreEntitiesServer`, `CoreActions`, and `ContentPipeline` through `ClassFactory`, and bypass the 3 stock RLS-equivalence fast-paths in `GraphEngine` and `CanonGraphEngine` whenever a custom `GraphPermissionProvider` is registered so host `PreRunView` security hooks always run.
  - Export all 5 stock Graph Read-RLS filter ID constants (`UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID`, `UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID`) and frozen `GRAPH_SUBSUMED_READ_RLS_FILTER_IDS` in `@memberjunction/core-entities`.
  - Support opt-in dynamic multi-tenant graph narrowing on non-global scopes (`ScopeConfig.graphIdDimension` requiring `trust: 'ServerDerived'` / `restricts: true` in `SearchContextConfig`, `ScopeConfig.tenantScopedGraphs` / `includeGlobalGraphs`, and `ScopeConfig.graphEntityNames`) in `SearchEngine` and `GraphSearchProvider` with fail-closed defaults, `ExplainScope` diagnostics, and strict intersection against governed `MJ: Search Scope Graphs` rows.
  - Pass graph IDs (instead of non-unique graph names) from `CanonContextResolver` to `ResolveConceptsSemantic`, support optional `ExplicitCitedConceptIDs` in `RecordCitedCanonConcepts` (strictly intersected with `InjectedConcepts`), and scope `RunCanonRetrospectiveProposals` (with `SkippedContextItemBatchCount`) and `CanonScorecard` (`LoadGraphContextItemMetrics`) context-item queries in SQL using deduplicated 200-ID batched `[GraphConceptID] IN (...)` `RunViews` calls.

- 931edf2: Record credential usage for callers who may not edit credentials (#7920). `LastUsedAt`, `LastValidatedAt`, the credential access audit row, MCP tool execution logs and feature cache hit counts are now saved as the MJ system user instead of the caller, and a failed credential stamp is attempted at most once per interval instead of on every read. Adds `StampRecordAsSystem` and `WellKnownUserSource.GetSystemUserOr` to `@memberjunction/core`. The system user is now also found when the caller passes `new Metadata()` as the provider.
- e75317f: Fix `EntityField.Dirty` for boolean/`bit` fields so transitions between `null`/`undefined` and `false` (in either direction) are reported as dirty instead of normalizing nullish values to `false`. This ensures `BaseEntity.Save()` persists clearing or setting a nullable boolean field while keeping `null`/`undefined` equivalent and existing truthy/falsy representations (`true`/`1`, `false`/`0`) clean.

  Also restrict null-to-false boolean normalization in `ClientOldValueToFieldValue` and `StoredValueForComparison` (`@memberjunction/generic-database-provider`) to non-nullable boolean fields (`!field.AllowsNull`) so optimistic concurrency checks preserve all three states (`null`, `false`, `true`) for nullable booleans and detect concurrent clears as conflicts.

- f3daadc: Remove the duplicate `PropagateRecordChangesToSiblings` call from `GenericDatabaseProvider.OnSaveCompleted` so overlapping-subtype record changes are propagated once via `DatabaseProviderBase.OnSaveCompleted` while preserving parallel non-ambient geocoding and ambient-transaction `RunAfterCommit` deferral.
- f1a0831: Add three opt-in multi-tenant options to User Impersonation ("View As User...") while keeping all defaults unchanged:
  1. **Server-side actor-to-target eligibility policy (`BaseImpersonationTargetPolicy`)**: ClassFactory-registered hook consulted strictly after Layer 3 checks across `MJListImpersonatableUsers`, `MJStartUserImpersonation`, and per-request validation in `context.ts`. Can only narrow, never widen; fails closed with `Denied` audit logging.
  2. **Operator RLS ceiling intersection (`scopeMode: 'target' | 'targetWithinActor'`)**: Default `'target'`. When `'targetWithinActor'` (configured globally or tightened per operator via `ResolveScopeMode`), `EntityInfo.GetEffectiveRowFilterWhereClause` intersects target RLS with the operator's own RLS clause (`(<target>) AND (<actor>)`), disables target-only native RLS skips, and isolates cache fingerprints by `(actor, target, scopeMode)`.
  3. **Additive blocked entities & private conversation blocking**: `additionalBlockedEntities` unions additively with MJ's built-in forbidden entity list and API-key deny patterns, and `blockUnanchoredConversations` (default `false`) blocks even the target's own unanchored 1:1 `MJ: Conversations` and `MJ: Conversation Details`.

- 3668d44: On PostgreSQL, a composed query (`{{query:"Category/Name"}}`) now writes each dependency's CTE as `AS NOT MATERIALIZED (`. PostgreSQL computes a CTE read more than once in full and stores it without indexes, so a saved query referenced twice (for example in a `LATERAL` join and an `EXISTS` filter) used to scan its whole table and ignore the outer query's filters. It now plans like a subquery and uses the table's indexes. A dependency that caps its rows anywhere (`LIMIT`, `OFFSET`, `FETCH`) and is read more than once, counting reads through the dependencies that wrap it, is written `AS MATERIALIZED` instead, so every read sees the same rows when its `ORDER BY` has ties; read once, it stays inline. A dependency's own CTEs and the outer query's CTEs are unchanged, and SQL Server output is byte-for-byte the same. The new `DialectGrammar.InlineCTEKeyword` and `DialectGrammar.MaterializeCTEKeyword` facets hold the keywords (`'NOT MATERIALIZED'` and `'MATERIALIZED'` on PostgreSQL, `null` elsewhere).
- 29987c6: Handle four PostgreSQL constructs in `StrictFragmentValidator.ValidateReadOnlyStatement` and report clearer refusal reasons (#7602):
  - Quote bare `dual`-prefixed identifiers in PostgreSQL table positions so `node-sql-parser` does not read them as Oracle `DUAL`.
  - Rewrite SQL-standard `SUBSTRING(x FROM ... [FOR ...])` forms to comma arguments so columns and subqueries are still walked.
  - Parenthesize unparenthesized nested `JOIN ... JOIN ... ON ... ON` clauses and walk `type: 'tables'` FROM groups in `CollectReads`.
  - Exclude only `AS`-introduced aliases/types (when `AS` is not dot-qualified) and dot-qualified identifier parts from PostgreSQL CTE quoting-ambiguity checks so quoted column aliases (e.g. `AS "A"`) no longer shadow CTE names while ambiguous table references still fail closed.
  - Prefix strict validator refusal reasons with their refusal kind and include line/column (and unexpected token when reported) on `Unparseable` failures.
  - Propagate `StrictValidationResult.Reason` in `ClientClauseScreen.safeReadsOf` and `ResolverBase.strictReadOnlyStatementReads` while keeping the nested-write refusal and generic fallback when `Reason` is absent or empty.

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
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
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [29987c6]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/aiengine@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/sql-dialect@6.3.0-edge.7
  - @memberjunction/sql-parser@6.3.0-edge.7
  - @memberjunction/encryption@6.3.0-edge.7
  - @memberjunction/ai-vectors-memory@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/queue@6.3.0-edge.7
  - @memberjunction/query-processor@6.3.0-edge.7
  - @memberjunction/geo-core@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 303c70b: Add instant Meet Now rooms, unauthenticated standalone `/meet/:code` and Magic Link external guest routes backed by `GuestMeetingResolver` with fail-closed pre-JWT Waiting Room admission, dual-key passcode rate limiting, Host/Co-Host moderation controls, blocking Recording Consent modal and chime, and native SQL Server + PostgreSQL Row-Level Security filters across Meeting, MeetingParticipant, and MeetingWaitingRoomEntry.
- 7335284: Add MJ Meet Slice 9 (P4-A, P4-B, P4-C): multi-segment cloud recording (`__mj.MeetingRecordingSegment` across SQL Server and PostgreSQL with Native RLS), Pause/Resume and `AudioOnly` LiveKit egress with E2EE refusal (`E2EE_RECORDING_UNSUPPORTED`), storage account config check, idempotent `egress_ended` segment registration, synchronized `<mj-meeting-replay>` post-meeting replay workspace (multi-segment playlist, clickable transcript seek, WebVTT captions, Chat Archive, Saved Whiteboards), and unified **Meet Home** hub with nav disambiguation, zero-compile-dep runtime BizApps Meetings merge/deduplication, and mobile `< 768px` 44px touch targets.

### Patch Changes

- b4d5e33: Scale fixes for MJAPI deployments with hundreds of thousands of users (MJ-125, MJ-126, MJ-127, MJ-128, MJ-130, MJ-132, MJ-133).
  - **MJ-133:** `UserCache.FindUser` finds an uncached e-mail through `UQ_User_Email`. It sends the address both as given and lower-cased, and runs a `LOWER()` read only when neither matches. This works on SQL Server and PostgreSQL. It accepts a row only when its trimmed, lower-cased e-mail (or its ID) equals the one asked for, so a collation that matches other forms of an address cannot return another user. New option: `FindUserOptions.ReportReadErrors` rejects when the database read fails instead of answering "not found".
  - **MJ-125:** `UserCache`'s email/ID index is now kept up to date at every mutation instead of being rebuilt after each change, and a lookup that misses an up-to-date index is answered without scanning every user (a stale slot still falls back to a scan). `FindUser` reading the database stays the authority for sign-in. New: `NoteUsersChanged` and `NoteUserReplaced` for callers that edit `Users` in place. `UsersByEmail`, `UserByEmail`, `UserByID` and `BlankEmailUserIDs` keep their contracts.
  - **MJ-126:** a save or delete of `MJ: Users` or `MJ: User Roles` reloads only the users it names (`RefreshUsers`), after its transaction commits (a rolled-back write reads nothing), and their IDs go to other servers over Redis on `mj-user-cache-users-changed`. A change that cannot be named, or more than 200 users, still reloads everyone. `TwoTierCacheStorageProvider` now passes `IsPubSubEnabled`, `PublishMessageAndWait` and `SubscribeToChannel` through to Redis.
    - A full reload keeps any user added or changed while it was reading.
    - A change that needs every user read (an unnamed change, more than 200 users, a role rename), arriving while a full read is already under way, gets one more full read after it instead of joining a snapshot taken before the change. This applies to events and to direct `RefreshUsers` calls; a host's `reloadAll` is called once the older read settles.
    - The periodic staleness check reloads only the rows changed since its last check.
    - An unknown sign-in reads that one user (`FindUser(..., { IgnoreRecentMiss: true })`) instead of reloading every user.
    - Overlapping reads are ordered per user: an older read never overwrites what a newer one applied.
    - A rename or delete of an `MJ: Roles` row reloads every user; the staleness check also compares role definitions.
    - A write through a provider without a commit hook whose transaction outlasts the wait is read again once that transaction settles, with or without Redis.
    - The staleness check also runs when `MJ: Roles` declares `TrustServerCacheCompletely = false`.
    - New setting `cacheSettings.userCacheReconcileIntervalSeconds` (default 21600, `0` disables): on the staleness check, reload every user at most this often, so a change no check can name does not stay cached. Each server starts it at its own offset. `StartStalenessChecks` takes it as an optional second argument; `cacheSettings.userCacheCheckIntervalSeconds: 0` turns it off too. `SetReconcileInterval` sets it for a host that checks on demand.
    - MCP server: new setting `mcpServerSettings.userCacheReconcileIntervalSeconds` (default 21600, `0` disables), applied by the check it already runs before authenticating, so an idle server still sends no queries.
  - **MJ-127:** on a browser, a cached per-user read is served only to the provider that loaded it. Server processes no longer load every user's workspaces, applications and favorites into `UserInfoEngine`; `LoadWorkspacesForUser`, `LoadUserApplicationsForUser` and `LoadUserFavoritesForUser` read one user's rows on demand. On a `Database` provider, the synchronous getters and derived accessors now return empty (`[]`, `null`, `undefined`, `false`, or `'not_installed'`):
    - `Workspaces`, `CurrentWorkspace` → use `LoadWorkspacesForUser`
    - `UserApplications`, `ActiveUserApplications`, `AllUserApplications`, `GetUserApplicationsForUser`, `GetUserApplicationByAppId`, `HasApplication`, `HasActiveApplication`, `CheckUserApplicationAccess` → use `LoadUserApplicationsForUser` (and `UserHasApplicationAccess` for role checks)
    - `UserFavorites`, `GetFavoritesForEntity`, `IsRecordFavorite` → use `LoadUserFavoritesForUser`
      On a server, the application install, enable, disable, uninstall and default-creation methods read that user's rows from the database and write nothing when the read fails.
  - **MJ-128:** each server keeps one serialized copy of `MJ_Metadata` per database connection, request shape (unfiltered, or the client's canonical `1=0` filter set) and wire format (JSON and columnar). It rechecks the dataset status every 5 s and rebuilds only when that changed. A local save of a member entity, a peer's metadata-change notice, or a newer status read drops the copy. The copy is read as the System user, and kept per database and core schema. It is rechecked at most as often as the provider's `ServerCacheVerificationTTL` allows (`0` verifies every request). New GraphQL argument `GetDatasetByName(BypassCache: true)` skips the copy and the provider's caches for `MJ_Metadata`; `GraphQLDataProvider` sends it when a metadata refresh is forced (the client's retry after a stale status), and retries without it against a server that does not know it. After a forced read finishes, bypasses of that copy within the next 2 s are not forced: each checks the dataset status and reuses the copy only while that is unchanged (a bypass during a forced read joins it), so a client calling it in a loop cannot keep the database re-reading the whole set, and a real change still reaches the retry. New setting `cacheSettings.metadataDatasetMemoMB` (default 256, `0` keeps nothing but still shares concurrent builds).
  - **MJ-130:** tests pin that RunView cache fills from other servers are not sent to browsers as invalidations.
  - **MJ-132:** magic-link redemption finds an existing user in the database, not only in this process's cache. It spends the invite's use only when the account was provisioned, because provisioning and the use commit in one transaction. The invitee lookup runs before the transaction, a failed lookup returns `server_error`, and a double submit that loses the race to create the user (a unique e-mail violation, or on SQL Server the losing insert chosen as a deadlock victim) is retried once as the existing user. The same retry covers a double submit for an existing user who lacks the role or application. MJAPI now loads the entity-action engine at startup, so the first save after a restart does not load it through the shared pool while a redemption holds a connection. `DatabaseProviderBase.ReleaseIndependentInstance` now abandons the instance's entity-event batch even when its reset throws.

  **Rolling upgrades.** A new setting, `cacheSettings.userCacheLegacyStampNotice`, defaults to `true`. With it on, every user change is also announced with the old reload notice, so servers on an earlier release keep reloading during a rolling upgrade. Servers on this release answer that notice by reloading only the users that changed. Once every MJAPI instance runs this release, set it to `false`, so that a user change no longer triggers a check on every server. An instance on an earlier release does not hear the per-user messages: until every server runs this release, it relies on the reload notice, or on its staleness check (`cacheSettings.userCacheCheckIntervalSeconds`) if that notice is off.

- 7764e64: SQL Server reuses permission-check plans across message lengths for unbounded Unicode fields. Semantic search can prepare its permission-scoped index while embedding the query, and cancelled agent discovery stops before starting a search. Chat combines delayed completion notices for the same reply while preserving distinct replies.
- b7aacb7: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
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
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/aiengine@6.3.0-edge.6
  - @memberjunction/ai-vectors-memory@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/queue@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/encryption@6.3.0-edge.6
  - @memberjunction/query-processor@6.3.0-edge.6
  - @memberjunction/geo-core@6.3.0-edge.6
  - @memberjunction/sql-dialect@6.3.0-edge.6
  - @memberjunction/sql-parser@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8032d59: Keep secret values out of stored logs and out of reads by regular users. Record Changes write the encrypted-value sentinel in place of any field marked for encryption, in the change JSON and the change description; create and update record snapshots carry the sentinel for encrypted fields, while delete snapshots carry their stored ciphertext. Reads of Record Changes mask unencrypted values of all encrypted fields, and preserve stored ciphertext only for encrypted fields whose live API read allows ciphertext or decryption (`SendEncryptedValue` or `AllowDecryptInAPI`); encrypted fields with both flags off are masked to the sentinel in history reads as well, and the restore preview marks masked encrypted fields as non-restorable and skips them. Enable Field Encryption scrubs pre-existing plaintext values from Record Changes for the field. A save never stores the sentinel: an update keeps the stored value and a create stores null. The API read paths across GraphQL, REST, MCP, and A2A send a value of an encrypted field that is not yet in the encrypted format only when the field allows decryption in the API; otherwise they send its ciphertext (when configured) or the sentinel. Action Execution Logs no longer store the values of parameters named as secrets (passwords, passphrases, client secrets, access and refresh tokens, API keys, authentication objects, webhook URLs, cookies) or of secret-named keys inside object parameters. A message can be marked `ContainsSecrets`, and its Communication Log then keeps the addresses and subject but not the body; magic-link invites, identity-claim emails and delivered realtime verification emails set it. Agent harness runs get granted credentials and the user's own delegated GitHub token through the credential engine. Metadata encrypts the MCP server OAuth client secret, the OAuth client registration secret, access token and registration response, and MCP connection environment variables, and the API no longer sends them. The UI role no longer reads Credentials or O Auth Client Registrations, stays governed by `UI: Own Communication Logs` RLS on Communication Logs, and reads only its own Action Execution Logs.
- d445f8c: Native RLS follow-ups (#7528):
  - MJAPI no longer starts with only a warning when RLS is off (`mode: 'off'`) and its login cannot read the policy catalog. In that state it cannot confirm that no policies remain, and if any do, ordinary queries silently return 0 rows. It now refuses unless `rlsEnforcement.strictStartupCheck: false` is set explicitly. With stamping off the check inspects every schema that holds entities, not only the enforced ones, so a leftover policy in a custom schema is not missed.
  - `mj sync push` refuses, instead of warning and continuing, when it cannot run the RLS login check because the MetadataSync configuration fails to load or lacks `dbHost`, `dbDatabase` or `dbUsername`.
  - The SQL Server provider registers the RLS-aware `pool.query()` executor for `ExtendConnectionPoolWithQuery()` when its module loads, not only in `Config()`, so `pool.query()` no longer throws when it is called before any provider has been configured.
  - On PostgreSQL, a login is reported as an elevated (table-owner) login only when it owns a table that row security protects (RLS enabled or an MJ `pol_rls_*` policy) or an MJ view-layer RLS wrapper view. Owning an unrelated table or view no longer makes MJAPI refuse to start.
  - The Magic Link Baseline role's permissions on `MJ: Workspaces`, `MJ: User Favorites` and `MJ: Workspace Items` are now limited to the visitor's own rows. Before, an anonymous visitor could list every workspace. Anonymous visitors all share one Anonymous user, so Workspace Items (new filter `Magic Link: Own Workspace Items`) and User Favorites (new filter `Magic Link: Own Non-Anonymous Rows by UserID`) give them no rows; named magic-link users keep their own. `AllowCaching` is off for Workspace Items and User Favorites, as it already was for Workspaces.
  - The startup-check unit tests moved from MJServer, where they ran against the built provider, into GenericDatabaseProvider and SQLServerDataProvider.
  - IT02 (`runquery-cache`): the ambient-user permission check moves out of Q22 into its own check, Q23. Q23 reports a skip, instead of passing silently, when the role-less fixture user is missing, and it asserts the actual permission-refusal message rather than treating any thrown error as a denial.

- c72a3e3: Approved saved queries that read a reporting view or a table function no longer fail for non-Owner users (#7624). The saved-query relation gate added in 6.3 refused every FROM/JOIN object that is not a registered entity, so `vwAIUsageFacts` (all AI Analytics queries), the System-category `flyway_schema_history` and `sys.columns` queries, and BizApps queries over `fnBusinessToday()` returned "does not exist or you do not have permission to run it".

  A package that ships such a view or function now declares it, schema-qualified, with `RegisterDeclaredQueryRelation({ SchemaName, ObjectName, ReadsEntities })` from `@memberjunction/core`. The gate admits a declared object and treats it as reading the entities it lists: the user must be able to read each of them, and a user denied any field on one of them is refused, because the object can return that field under another name. It still refuses an object that is not declared, an unqualified reference, a declaration that names an unknown entity, and a declaration that reads an entity filtered by a server read hook (such as `MJ: Record Changes`). Declarations apply to saved queries only; caller-written SQL, such as an agent's ad-hoc query, is checked exactly as before.

  A declaration that reads an entity whose base table row-level security protects is admitted only when the database catalog shows the object reads nothing but base views of the entities it declares. At startup the server reads each declared object's direct references (`sys.sql_expression_dependencies` on SQL Server, `pg_depend` on PostgreSQL). An object that reads a protected base table, another view or a function, or whose references the server cannot read, stays refused; so does one whose catalog reading does not show each declared protected entity read through its base view. On PostgreSQL the view must also be created `WITH (security_invoker = true, security_barrier = true)`. On SQL Server the server login needs database `VIEW DEFINITION` and `SELECT` on `sys.sql_expression_dependencies` for this. When the catalog was read, every declared object is checked against it, so an object later edited to read an entity its declaration does not list, or a protected base table, is refused. A failed catalog refresh forgets the earlier reading. The agent data-policy guard resolves stored queries over declared objects the same way `RunQuery` does. When the calling agent's policy denies a field, the guard refuses a stored query that reads a declared object, because output masking matches column names and the object can rename a column.

  The new migration rewrites `vwAIUsageFacts` to read `vwAIPromptRuns`, `vwAIAgentRunSteps` and `vwAIAgentRuns` instead of their base tables, so AI Analytics works for non-Owner users under the default `sensitive` RLS rollout, with those entities' row-level security applied. Its columns are unchanged. On PostgreSQL the view is created with `security_invoker` and `security_barrier`. Column-level `DENY`s on the base views do not reach through it (SQL Server ownership chaining), so field-level security for these queries is the server check above.

  The AI Analytics dashboard now shows an error banner that names each query that failed and the server's message, instead of showing zeros; a section's errors clear when the user moves to another section, and a failed execution drill-down no longer adds to the banner. The agent data-policy guard now logs why a stored query's entity references could not be resolved instead of dropping the error.

- 5623123: Conversation queries (GetConversationComplete, GetConversationArtifactsMap, GetConversationArtifactsForAgent) now load conversations shared with the caller through Resource Permissions or inherited folder access, matching the server's conversation read rule.
- 57852d7: Validate key values before they go into server-built SQL. A record load refuses a value for a UUID key that is not a well-formed UUID. List member reads, Template.Run, skill export and the List Detail duplicate check build their filters from the loaded record's ID or from validated, escaped values, and do not return database error text. Record comparison and record clone Plan and Describe accept only the entity's primary key fields in a key, and build the clause from those field names. `CompositeKey.ToWhereClause` accepts only field names in identifier form (plain, `[bracketed]` or `"quoted"` parts joined by `.`) and only string, number, bigint, boolean, Date or empty values, and throws for any other key before it builds text.

### Patch Changes

- fb118b7: Move large response compression misses to a bounded asynchronous queue, share identical work and preserve negotiated encodings under load. Read each columnar cell once. Avoid scanning entity permissions when they cannot change which base tables require row-level security.
- 7ef1ce4: Reduce repeated work on cached view reads and reuse eligible immutable results on Redis peers. Keep delayed Redis reads from repopulating invalidated entries. Streamline telemetry analysis, narrow dataset status reads and remove duplicate current-user console messages. The Create Agent dialog and slide-in now load just the fields used to select prompts and actions.

  Avoid retaining encoded row strings alongside decoded results in the browser. Coalesce duplicate shared-tab reads without blocking their owner, and preserve Redis expiry on promoted results. Reuse normalized and encoded rows on eligible columnar and legacy reads while retaining per-request filtering. Preserve custom resolver hooks and charge normalized copies and encoded responses to the same budget.

  SQL Server deployments can opt into `databaseSettings.connectionPool.readOnlyValidation: 'socket'` on the dedicated read-only pool. The default remains a validation query.

  Build the application and entity metadata graphs once on cold start. Keep fields lazy through snapshot writes while preserving search and inactive-field flags, provider ownership and field permission isolation.

  Avoid per-row Date allocations when computing dataset freshness. Reuse JSON for eligible, protected dataset rows within the existing wire-format memory budget. Each response still carries its own item metadata and success state.

  Skip repeated date and number conversion checks on already native, frozen views after the server has encoded them. Recheck the requested field names, aliases and types on each read.

  Transfer dense batch views between tabs as compact columnar tuples, decoding once per caller. Keep sparse rows and legacy results on the decoded path and separate old tabs by cache key.

  Preserve milliseconds on native dataset dates and status checks. This keeps SQL and Redis reads consistent and makes a newer update within the same second visible to dataset clients.

  Recheck item timestamps before accepting cached rows and dataset deltas. Store native SQL precision alongside the whole-second timestamps older servers expect during a rolling upgrade.

  Index application settings and entity links once during metadata assembly and remove three nested UUID scans from the guard baseline.

  Reduce live dataset status traffic by applying the definition timestamp floor after the aggregate returns and omitting exact no-row aggregates after all scope checks. Require a complete response before treating status as current.

  Use the native message snapshot for warm browser storage reads. Retain separate copies for custom senders and check for decorated port methods. Prefer decoded rows when text expansion can overwhelm the savings from compact tuples.

  Batch eligible dataset cache lookups through the existing cache API. Retain the single-slot path and fetch only missing items from SQL.

  Use native snapshots for outbound tab messages and share one isolated storage read among waiters. Limit duplicate-write checks to confirmed resident values. Preserve binary edits, retry failed writes and keep delayed reads from replacing newer data.

  Batch distinct server cache lookups separately before and after SQL verification. Keep per-view eligibility, duplicate-key isolation, invalidation order, caller field projections and totals.

  Send the Redis slot script once per standalone pipeline and use its digest for subsequent keys. Overlap decoding with later replies, retry script misses by source and recheck expiry after freezing large results.

  Apply batched row updates to warm Redis peers in a single ordered pass. Preserve the single-change path, expiration and eviction when a normalized key is ambiguous.

  Keep dense rows compact on checked view refreshes between tabs, honor local cache opt-outs and reject incomplete checked batches. Reduce the size of batch view requests while keeping the ordinary result metadata intact.

  Retain only the bytes of a compressed HTTP response in the middleware cache. Avoid keeping a full codec allocation alive for each small response while preserving the original encoding, validators and shared cache hits.

  Limit conversation search results to the fields used in the panel. Resolve conversation visibility once per search, keep task ownership separate, and skip unused database totals.

  Defer construction of generated Zod fields until a schema is first used. Keep regular object schemas and eager construction on hosts without the deferred object factory. Let browser bundlers omit unreferenced schema factories without affecting class registration.

  During MJAPI startup, install built-in directive resolvers on the freshly merged GraphQL schema. Keep metadata, subscriptions, argument defaults and the public transformer’s copy behavior intact.

  Skip unneeded conversation window counts and recover only the newest agent run after a stalled stream. Read the previous payload only when needed and project just the link field on older runs while validating a chain.

  Reuse the original immutable rows on read-only columnar cache hits when the caller requests every column. Check each row’s shape, retain per-request field checks and hooks, and keep ordinary field projections mutable.

  Refresh the chat window once for a successful loaded completion and merge delegated replies from the current snapshot. Use the already loaded detail to validate conversation membership. Keep retry, reconciliation and stale-view checks. Reduce redundant artifact refreshes when a continuation appears.

  Share one verified narrow projection per immutable source on repeated read-only requests within the existing server memory budget.

  Index TypeGraphQL input definitions per schema build. Retire cached conversion trees after changes, isolate resolver selection by schema and honor the first matching registration in both module formats.

  Check only the fields present in verified compact projections during type normalization. Map reserved GraphQL column names once per uniform frozen recordset and preserve per-row handling when the mapping is ambiguous.

  Reduce the memory used by wide dense GraphQL results in Explorer by creating records with a common field layout. Keep omitted fields absent on every row.

  Load only the metadata used by chat attachment tiles and preserve the identifiers for opening the viewer. Build independent Explorer grid rows with a shared field layout on wide pages, and index selected and edited rows once per page. Skip per-row event snapshots when the output has no subscribers, and keep selection changes in grid order.
  Avoid recalculating the grid footer twice per check and gathering selected rows for a closed bulk editor. Preserve display order when copying multiple selected records.

  Reuse a serialized GraphQL view only when its row text and every selected response field match. On eligible compressed POSTs, use the current encoding and validator while avoiding a second large buffer allocation. Keep both caches within their existing budgets. Compare ordered column names against the mapped result so direct and batched replies can share those names without storing extra copies.

  Avoid throwing for an absent optional read-only pool. Compare canonical provider settings directly during setup. Preserve the full validation digest and rolling cache compatibility while skipping timestamp scans when schema hashes already match.

  Reduce pivot aggregation work by reserving distinct-value sets for distinct counts. Match a drilldown once per cell across its metrics while keeping the existing tab IDs and labels. Resolve date grouping once per predicate while filtering a drilldown.

  Reuse number formatters across cells of the same pivot metric or custom grid column, checking the current style, decimals, grouping and currency on each call.
  Resolve map latitude and longitude fields once per health, bounds, polygon or unmapped scan and honor entity and setting changes on the next pass.
  Resolve Kanban display fields and date and number formats within each board build, so the next build picks up provider, permission and configuration changes.

  Speed up the built-in pixel clustering on maps with many distinct markers. Heatmaps now look up the earliest matching seed and preserve membership and input order. Keep moving centers, inclusive distances and zoom behavior unchanged.

  Group visible Kanban swimlane cells once per checked render and look up multiple selected cards by UUID. Build range order only for Shift selection with an anchor.

  Resolve Explorer’s Kanban read-only state once per checked render. Reuse currency and number formatters for column and lane summaries within a single rebuild.

  Reuse repeated protected cache-check responses and exact frozen field subsets within the existing worker budget. Keep ordinary serialization when the shape, data or remaining allowance differs.

  Send dense, protected metadata with one shared column list when both ends support it. Restore ordinary records on the client, fall back on older servers and cancel retries when the provider context changes.

  Reduce preparation time for wide metadata fields when saving to structured-clone storage. Preserve independent field rows, nested values and lazy field loading.

  Index pending reads within a bounded view batch. Recheck live matches before joining an active query and preserve scheduling hooks for custom providers.

  Skip unused cache fingerprints and storage metadata on uncached view batches. Preserve callback registration, cache eligibility and post-processing for every result.

  Determine scatter plot dimensionality once per drawing pass and sort projected points by precomputed depth. Keep stable ties, custom point styling and in-place edits.

  Look up graph edge endpoints once per drawing pass, with a direct path for single edges and fresh coordinates after layout changes.

  Allow repeated date and number conversions on frozen Redis rows even when the cache check encoded the raw rows first. Keep the existing encoding when a converted copy would exceed the shared budget.

  Release each dynamic renderer’s output subscriptions when Explorer discards it on a context change. Keep subscriptions active while a cached renderer is hidden.

  Use the bound provider’s entity index when loading saved views. Read the ordered notification list once per Angular check to update the counts, filters and groups together.

  Bound memory for repeated checked view selections and legacy JSON within the existing worker allowance. Preserve per-request keys, caller-specific projections and date changes. Distinguish field names that contain commas from multiple names.

  Fit a second hot response into spare space with private lossless UTF-8 storage when possible. Recheck ordered metadata and final response text on every reuse. Wide selections can require more frequent encoding at small memory limits.

  Reduce repeated buffer allocation for wide compressed GraphQL responses on native HTTP. Keep the existing cache size limit and preserve public buffer ownership, custom transports and conditional responses.

  Return space for collected GraphQL replies to the worker allowance when cached source rows change. Keep new replies charged even when cleanup from an older generation is delayed.

  Reuse compressed bytes on repeated native GraphQL POSTs even when the view memo is disabled. Keep the existing size and memory limits, public cache behavior and wrapped response handling.

  Share a frozen mapped result between direct and one-item batch reads when encoding the second response alone lets both fit. Preserve the first response and shared rows under memory pressure.

  Reuse calendar, timestamp, number and currency formatters for the duration of an Explorer card rebuild. Keep every display value and refresh locale settings on the next pass.

- 7ba0ca6: Harden Native Row-Level Security (RLS) runtime isolation, startup checks, installer roles, and SQL Server pool hygiene (#7528, #7509):

  > **Breaking Upgrade Note for Existing Installations:** MJAPI now **refuses startup** under strict RLS startup checks (`strictStartupCheck`, enabled by default whenever RLS session stamping is active) when its runtime database login holds SQL Server `db_owner` / `sysadmin` or PostgreSQL `SUPERUSER` / non-system table ownership (`HasElevatedDDLPrivilege`), or when SQL Server `VIEW DEFINITION` is missing on `__mj` or custom schemas hosting RLS-enforced entities (`CatalogWarning`). MJAPI **always refuses startup** (even with `strictStartupCheck: false`) when visible `sp_rls_*` / `pol_rls_*` policies exist while session identity stamping is disabled. Existing installations configured under legacy `DEPLOYMENT.md` instructions that granted `db_owner` to `MJ_Connect` MUST transition `MJ_Connect` to least-privilege grants (`db_datareader` + `db_datawriter` + `cdp_UI` + `GRANT EXECUTE` + `GRANT VIEW DEFINITION ON SCHEMA::[__mj]` plus any custom RLS schema, never `db_owner` or `mj_rls_bypass`) or explicitly run `mj rls reconcile --mode off` with a bypass login before booting with `rlsEnforcement.mode: 'off'`.
  - **Caller-scoped `RunQuery` caching & ambient permissions (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/integration-test-suite`):** Unify caller identity resolution (`RLSSessionContext.ResolveExecutionUser`, never falling back to privileged `CurrentUser`) across SQL stamping, cache keying, permission checks (`ValidateQueryForExecution`, `ValidateRenderedQueryForExecution`), and `{{User*}}` templates; always isolate MJ-database `CacheLocal` slots per caller when session stamping is active (preserving shared slots only for external data sources); and close the unstamped TTL cache bypass so no slot is served without permission verification.
  - **`ArtifactMetadataEngine` server cache isolation (`@memberjunction/core-entities`):** Bypass process-global `_artifactCache`, `_versionCache`, and `_versionsByArtifact` memoization on server `Database` providers while preserving client `Network` caching (including explicit `Network` provider overrides).
  - **Startup fail-closed RLS guards (`@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/codegen-lib`, `@memberjunction/server`):** Gate the unconditional `"stamping off with active policies"` startup check on `!EnableRLSSessionStamping` (supporting `mode: 'off'` with per-entity `entityOverrides`), flag PostgreSQL non-superuser table owners alongside `rolsuper`, inspect `VIEW DEFINITION` per target schema (`UnreadableSchemas` / `CatalogWarning`) so unreadable custom schemas are never misreported as missing policies, and refuse startup on `CatalogWarning` under strict checks.
  - **SQL Server pool cleanliness & raw pool guard (`@memberjunction/sqlserver-dataprovider`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/global`):** Pin physical connections on non-transactional batches when hygiene pinning applies, evict any timed-out/cancelled held connection (`wasStamped` or not), clear all 11 `mj.*` `SESSION_CONTEXT` keys on stamped batch failure before returning to the pool, inherit RLS stamping in `ExecuteSQLBatchStatic`, consolidate `RegisterPoolQueryExecutor` with a typed fallback to `SQLServerDataProvider.ExecuteSQLWithPool` for non-`serve()` hosts, annotate `MetadataOverrideAdvisoryLock`'s dedicated lock pool, and run `RawSqlPoolCompliance.test.ts` across files without requiring an explicit `mssql` import.
  - **`RunView` / Native RLS parity & fail-closed token hygiene (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Align anonymous magic-link/widget-guest resolution (`ResolveRLSScopeResourceID`) without breaking unfiltered lookup entities, collapse unresolved inline/unquoted `{{User*}}` tokens for fail-closed users to `(1=0)`, and verify parity across standard, `Deny`+`Exempt`, lookup, and anonymous callers.
  - **CLI & installer hardening (`@memberjunction/cli`, `@memberjunction/metadata-sync`, `@memberjunction/installer`):** Fail closed on `CatalogWarning` in `mj sync push` and `mj migrate`, warn when `MetadataSync` config omits `dbUsername`, direct `mj sync push` operators to override `DB_USERNAME`/`DB_PASSWORD` with the CodeGen bypass login (never adding the runtime login to `mj_rls_bypass`), reuse `IsAzureSqlHostName` cleanly, reset PostgreSQL `row_security` session state between migrations on pooled managed-host connections, grant `mj_rls_bypass` to `MJ_CodeGen` and least-privilege grants including `VIEW DEFINITION ON SCHEMA::[__mj]` (never `db_owner`) to `MJ_Connect` in `DatabaseProvisionPhase`, and align SQL Server `SESSION_CONTEXT`/RLS documentation.

- 8ac2001: Preserve each HTTP request’s timing context during shared compression. Share one input reservation per distinct response, stream oversized responses when a worker is free, and reduce compression effort when both budgets fill. Discard late responses for disconnected clients before hashing or compressing them. Starting or stopping diagnostics no longer cancels dataset loads.

  Reuse columnar JSON for repeated reads of the same protected, frozen result. Check date values on reuse and charge retained payloads against a per-process allowance. Set `cacheSettings.columnarMemoMB` to zero to disable reuse.

  Avoid initializing the Gantt chart after its view has been destroyed.

  Limit list membership reads to the current user’s lists for the selected entity. Batch large selections, reuse list counts, and allow retry after a failed lookup. Detect the Add All limit in one read.

  Skip the changed-row and deleted-ID queries when a stale page or aggregate needs a full refresh. Keep the existing cache check for current clients and incremental refresh for unbounded results.

  Order background scans consistently from the first page, skip unnecessary counts, and preserve the first count for record set progress. Skip the protected-table scan when enforcement is off with empty overrides.

- ed2e38b: Eliminate SQL Server query compilation spikes, RLS scalar UDF cascades, and redundant client/engine waterfalls when loading conversations and data artifacts:
  - Parameterize SQL Server small UUID `IN`/`NOT IN` filters using scalar `=`/`<>` (1 UUID) and power-of-2 padded scalar parameter buckets (`2, 4, 8, 16, 32`) instead of `OPENJSON`, preserving `OPENJSON` only above 32 distinct UUIDs, plus reversed comparisons (`'<uuid>' = col`) and `CAST`/`CONVERT` UUID literals.
  - Gate MSTVF role branches (`fn_mj_rls_user_effective_principals`) behind `RoleMatchExpr` and lazy `CASE WHEN` barrier UDFs so non-member roles short-circuit with zero `#temp` scans, unify Strategy 1 parent wrappers into a single `EXISTS`, promote compact `< 6 SELECT` disjuncts inline within per-entity budgets, and bump `RLS_RULE_HASH_FORMAT_VERSION` to `v9-ss-inline-compact-rolematch`.
  - Narrow `ConversationEngine` window peripheral reads (`MJ: AI Agent Runs`, `MJ: Conversation Detail Ratings`, `MJ: Conversation Detail Artifacts`, `MJ: Artifact Versions`, `MJ: Artifacts`) to explicit `Fields` with `ResultType: 'simple'`, parallelize independent window/chat/artifact-viewer fetches, and skip redundant full-Content version preloads when scoped `VisibleVersionNumbers` are already supplied.

- Updated dependencies [d1ee189]
- Updated dependencies [b27d08b]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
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
- Updated dependencies [ed2e38b]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/sql-parser@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/encryption@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/aiengine@6.3.0-edge.5
  - @memberjunction/ai-vectors-memory@6.3.0-edge.5
  - @memberjunction/queue@6.3.0-edge.5
  - @memberjunction/query-processor@6.3.0-edge.5
  - @memberjunction/geo-core@6.3.0-edge.5
  - @memberjunction/sql-dialect@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 44c3aa4: Canon Follow-Up Slice 2 (Wave 6 learning — reachable, costed, and through the prompt runner):
  - Added first-class MJ Actions (`Build Canon Concept Profiles`, `Propose Canon Usage Measures`, `Run Canon Dreaming Cycle`, `Run Canon Harness Refiner`) with active action metadata and four disabled scheduled jobs.
  - Migrated `CanonConceptProfileBuilder`, `CanonDreamingCycleService`, and `CanonHarnessRefinerService` off caller-supplied model callbacks onto managed prompts executed via `AIPromptRunner`, deriving cost and model IDs from `MJ: AI Prompt Runs` and recording `PromptRunIDs` on ledger proposals (`GeneratorMetadata` / `ProposedPayload`).
  - Added `canon.learning.maxHarnessRefinerCostUSD` setting and pre-call cost-cap enforcement (with Q6 one-call overshoot semantics and stop reporting) plus D33 same-model refusal when falsifier/judge equals proposer.
  - Enforced per-graph `Use` (`Execute`) permission on `CanonConceptProfileBuilder` and `CanonUsageMeasuresProposer` writes, replaced whole-graph `IgnoreMaxRows: true` scans with keyset-paged reads (`AfterKey`), checked `.Success` on every read across all four Wave 6 services and `MemoryToolManager`, and updated `IT225` + added `IT232` live-model verification.
  - Fixed `ExecuteActionWithMiddlewareHooks` to construct a real `RunActionParams` on block and inject governing-policy messages once per action per run.

- 432accc: Canon Post-Merge Follow-Ups Slice 6 (#7254): add `MJ: Graph Contradiction Sweep Verdicts` (`GraphContradictionSweepVerdict`) keyed by graph, pair, and both judge-visible SHA-256 fingerprints with unchanged-pair zero-call skipping, `$2.00` default Strong-tier spend cap + coverage reporting, and disabled scheduled job; record `StoppingDiagnostic` across early sweep exits and document unkeyed-failover fail-closed cost policy; add extracted-vs-persisted drop reconciliation, check-before-call disclosure, and readable `PreSweepContradictsEdges` labels; preserve A69 caller-copy redaction during proposal settlement; extend C15 `MJ: Record Changes` graph-scoped visibility, allow-list redaction, and `RunQuery`/SQL oracle hardening across proposals, proposal sources, and contradiction verdicts; and commit a fresh Strong-tier Gemini live measurement report.
- e75d0be: Add CodeGen-managed optional system user-audit columns (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`) with full SQL Server and PostgreSQL parity:
  - **Configuration & Tri-State Nullability:** Add global `trackUserAuditColumns` (default `false`) and `userAuditColumnsNullable` (default `true`) in `mj.config.cjs` / `DEFAULT_CODEGEN_CONFIG`, plus per-entity tri-state overrides `TrackUserAuditColumns` and `UserAuditColumnsNullable` in `Entity.Configuration` (`IEntityConfiguration`). Global `userAuditColumnsNullable: false` is automatically ignored on the core `__mj` schema (so CodeGen and release migrations are never broken); per-entity `UserAuditColumnsNullable: false` still works when explicitly set. On populated tables, `NOT NULL` adoption fails fast with two-step instructions (enable nullable -> backfill `NULL` rows -> tighten to `NOT NULL`) without running half-applied DDL.
  - **Core Entity / Field Metadata & Field-Level Security:** Add `ResolveTrackUserAuditColumns`, `ResolveUserAuditColumnsNullable`, `EntityInfo.HasUserAuditFields` (respects explicit `TrackUserAuditColumns: false`), `EntityFieldInfo` helpers (`IsCreatedByUserIDField`, `IsUpdatedByUserIDField`, `IsSpecialUserAuditField`), and `IsLikelySQLWriteStatement`. Extend `DatestampReturnFields`, `GraphQLDataProvider` `datestamps_only` selection, `ReadOnly`, `IsSPParameter`, `SkipValidation`, and `EntityLifecyclePolicy`. Exclude `__mj_CreatedByUserID`, `__mj_UpdatedByUserID`, `__mj_CreatedByUser`, and `__mj_UpdatedByUser` from `IsUnrestrictableField` so field-level security can restrict actor visibility.
  - **CodeGen DDL, Triggers, SPs, Opt-Out & Overhead Reduction:** Generate `__mj_CreatedByUserID` / `__mj_UpdatedByUserID` with session-user `DEFAULT` on both `NULL` and `NOT NULL` columns and `ON DELETE NO ACTION` FKs to `User(ID)` (note: deleting a `User` referenced by audited rows is blocked by the DB and never cascades). Opting in adds two `LEFT JOIN`s to `User` in the base view; automatic FK indexes and reverse `MJ: Users` `EntityRelationship` rows are skipped for user-audit columns. SQL Server `trgUpdate*` preserves explicit `__mj_UpdatedAt`, skips redundant row writes when `spUpdate*` already stamped the matching session user, and still overwrites mismatched/spoofed `__mj_UpdatedByUserID`. Opting out (`true -> false`) drops the session-user `DEFAULT`, relaxes `NOT NULL` to `NULL`, and stops SP/trigger/runtime attribution while preserving existing columns and historical data (note: turning off only the global `trackUserAuditColumns` flag while leaving per-entity `TrackUserAuditColumns` unset drops the `DEFAULT` and relaxes `NOT NULL` at CodeGen time, while runtime `HasUserAuditFields` remains `true` for remaining physical columns unless `Entity.Configuration.TrackUserAuditColumns: false` is set explicitly).
  - **Per-Entity Write-Path & Raw SQL Session Stamping When RLS Is Off:** Stamp `mj.user_id` on write paths with connection-pool-safe cleanup (`BEGIN TRY ... END TRY BEGIN CATCH ... sp_set_session_context NULL; THROW; END CATCH;` + transaction commit/rollback/abandon cleanup on SQL Server; transaction-local `set_config` on PostgreSQL). Non-audited entity `Save`/`Delete` operations pass `stampUserAudit: false` for zero overhead — except `Delete` on a parent with `CascadeDeletes === true`, which sets `stampUserAudit: true` so cascading child `spUpdate*` FK-nulling calls receive `mj.user_id`. Raw `ExecuteSQL` write batches (including multi-statement `SET NOCOUNT ON; UPDATE ...`, `IF EXISTS (...) UPDATE ...`, `SELECT ...; INSERT ...`) are automatically stamped even when `isMutation` is omitted, while pure reads (`SELECT`, `DECLARE @x ...; SELECT ...`) pay zero overhead.

- 05b3c73: Add the unified `MJ: Meeting Providers` registry (Zoom, Microsoft Teams, Google Meet), nullable `MeetingProviderID` and server-set `ExternalTranscriptKey` columns with filtered unique index on `MJ: Transcripts`, and the per-user connected-account model (`MJ: User Connected Accounts` and server-only encrypted `MJ: User Connected Account Tokens` vault) with Native DB RLS, DB-layer immutability triggers, impersonation guards, and server-side security subclasses.
- 67d5c39: Add MJ Core normalized transcript substrate (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and pluggable notetaker substrate (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) with full CodeGen, PostgreSQL migration, native `sensitive` RLS metadata/reconciliation enrollment, non-destructive re-transcription segment reference resolution, server-side disclosure-before-recording shard enforcement, and PostgreSQL base-view `security_invoker`/`security_barrier` preservation plus live RLS catalog integrity inspection across CodeGen and startup health checks.
- eb9ec88: Implement Section 8A Wave 9 (first work surfaces & work activity): add `WorkSurfaceType`, owner-only `UserWorkSurfacePreference`, and owner-only observed-reference `WorkActivity` tables with Native DB RLS (`sensitive`) and SQL Server + PostgreSQL migrations, `BaseWorkSurfaceSource` with `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, and `GoogleCalendarSurface`, the disabled-by-default `WorkActivityAttentionPassDriver` scheduled job, disconnect/switch-off purge hooks, and the Chief of Staff "What Is Followed" dashboard page.
- 41f9a49: Fix four P0 RLS, security, and integration defects:
  - Read minimal authorization routing metadata (`ID`, `UserID`, `DelegateEntityID`, `DelegateRecordID`) and direct artifact permission grants via `SystemUser` on database providers in `ArtifactPermissionEngine` so active native RLS on `MJ: Artifacts` and `MJ: Artifact Permissions` does not blind delegate denial reasons or shared-artifact resolution (`IT170.DSL3`, `IT185.DSG4/DSG5`), and use an active `UI`-role peer in `docs-semantic-graph` tests.
  - Mark the intentional startup unstamped RLS health probe in `VerifyRLSEnforcementRuntimeHealth` as `'clear-only'` and scope intentional negative unstamped probes in `IT217`/`IT220` via `RunIntentionalUnstampedProbe` so `rls-stamping-census` does not report false positives while still firing on genuine unstamped paths (`IT217`, `IT218`, `IT220`).
  - Add `LinkOperation` to `PolymorphicAttachmentFilterSpec` and set `LinkOperation: 'Read'` on `CONVERSATION_ALIAS_WRITE` (regenerating `.sensitive-entity-rls-filters.json` and `conversation-rls-targets.mjs`) so writable anchored comments/conversations require `CanUpdate` on direct conversation shares while permitting replies on `CanRead`-accessible anchored targets such as `MJ: Users` (`IT216.CRH10`).
  - Add `OnlyEntities` scoping to `ReconcileRLSEnforcement`, scope `PrepareWave3ArtifactRlsReconcile` to the three artifact entities with `ReconcileDeclarativeTriggers: false`, and set `MaxExecutionTimeMS: 300000` on `IT211` so `canon-wave3-access-control.W3A6` does not exhaust the test timeout on 4-core CI runners.
- 1b9337e: Harden conversation read and write authorization across conversation-family entities, child records, single-record resolvers, saved queries, mention notifications, and PostgreSQL caller SQL screening. Add `Feedback Reviewer` and audited `Support & Compliance` roles, scope feedback queries to the caller unless holding `Feedback Reviewer`, and remove default `Developer`/`Integration` grants on conversation-family entities.
- 29f39b5: Wave 7 unified platform performance optimizations across database, wire protocol, server CPU/memory, and MJ Explorer bundles:
  - **Composite & filtered database indexes** (`V202612090600__v6.3.x__Performance_Wave7_Composite_Indexes`, SQL Server + PostgreSQL via `pg-migrate-v2`) on `UserNotification`, `ConversationDetail`, `AIAgentRunStep`, and active `AIAgentRun` rows.
  - **Columnar `RunViews` / `RunViewsWithCacheCheck` wire format** (`WireFormat: 'columnar'` → `Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`) cutting live multi-row wire payloads by ~66% while preserving full backward compatibility and field-level security key omission.
  - **Negotiated Brotli (`br`) compression, bounded pre-compressed `Buffer` LRU cache, HTTP `ETag`/`304`, and `GetDatasetItemsByCode` warm-stale item delta sync** in `MJServer`, `MJCore`, `GenericDatabaseProvider`, and `GraphQLDataProvider`.
  - **`SaveReturnMode: 'datestamps_only_on_update'`** keeping full base-view virtual field hydration on `Create` while skipping multi-JOIN/recursive-CTE base-view re-reads on `Update` for `MJ: Conversations`, `MJ: Conversation Details`, and `MJ: User Notifications` (SQL Server + PostgreSQL parity).
  - **Azure OpenAI `PrefixPromptCache: true`** enabled in vendor `ModelDefaults` metadata.
  - **Default telemetry `broadcast.excludedEntities`** (`DEFAULT_BROADCAST_EXCLUDED_ENTITIES`) with `broadcast.additionalExcludedEntities` config union and `RegisterBroadcastExcludedEntities()` programmatic registration for downstream Open Apps.
  - **Server CPU hotspots & `Server-Timing`**: WeakMap entity-relation lookup cache + `FieldByName` in `uuidFilterParameterizer`, deduplicated `GetEffectiveRowFilterWhereClause`, precomputed SHA-256 token digest `Map` in `GetDataResolver`, shared `FieldMapper` and batched `ResolvePermissionsBatch` in `ResolverBase`, strictly user-keyed request-scoped `ArtifactPermissionEngine` memoization, and `Server-Timing` response headers (`auth`, `rls`, `sql`, `serialize`, `total`).
  - **SharedWorker diet** (`@memberjunction/graphql-dataprovider/worker` subpath) reducing Explorer's `SharedTabKernel` worker from 5.74 MB to 275 KB (-95.3%).
  - **Explorer lazy loading + idle background prefetch**: severed eager `ConversationsModule` and `CoreGeneratedFormsModule` from `AppModule` and `BootstrapLite`, added wildcard `LazyModuleRegistry` + `requestIdleCallback` background prefetch in `ShellComponent`, cutting initial `AppModule` JS closure from 29.67 MB to 21.08 MB (-29.0%).
  - **Removed legacy per-entity GraphQL read operations & scoped directives to root fields**: stopped emitting unused `All<E>s`, `Find<E>ByID`, and `Run<E>View*` queries (cutting `__mj.ts` from 130,623 → 102,374 LOC and 3,730 → 1,558 operations; reads route through generic `RunView*` / `RunViews` / `GetEntityRecord`), and scoped `ApplyBuiltInDirectivesTransformer` to `MapperKind.ROOT_FIELD` plus `@RequireSystemUser`-annotated object fields.

- 569a39a: Deliver Phase 1b database-level Row-Level Security enforcement across the 14 sensitive conversation, comment, field-suggestion, agent-channel, and AI-run entities on both SQL Server and PostgreSQL:
  - **Reconciliation-driven policy lifecycle & rollout defaults (W1):** Migration `V202612031300` ships only the `mj_rls_bypass` role, `mj_rls_trigger_exec` (SQL Server), `System` role + `System` user assignment, sequence trigger RLS updates, and composite predicate indexes; policies are reconciled by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode`. Existing upgrades default to `mode: 'off'` (opt-in by setting `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs` and running `mj rls reconcile`), while fresh installs scaffolded by `MJInstaller` configure `mode: 'sensitive'`. `mj codegen` refuses to drop live policies as a side effect when `mode: 'off'` (only explicit `mj rls reconcile --mode off` removes protection), and `mj rls reconcile --mode <sensitive|all>` refuses to diverge from `mj.config.cjs`.
  - **Login & runtime health verification (W2, W5):** Consolidated live catalog & login-exemption introspection into one canonical provider method per dialect (`SQLServerDataProvider` / `PostgreSQLDataProvider`), called by `mj migrate`, `mj codegen`, `mj sync push`, `mj rls reconcile` (including first-enable refusal before creating any policies with a non-exempt login), and MJAPI startup. `strictStartupCheck` defaults to `true` whenever `rlsEnforcement.mode !== 'off'` (opt-out via `strictStartupCheck: false`), empty-table probes report `'inconclusive'` instead of `'passed'`, and runtime saves/deletes to `MJ: Entity Permissions` or `MJ: Row Level Security Filters` on enforced entities log drift warnings and surface on `/healthcheck`.
  - **Formatted, commented generated RLS SQL & rule-hash idempotency:** Generated `fn_rls_*`, `pol_rls_*`, and view-wrapper SQL uses multi-line indentation with sanitized inline `/* Role: ... | Filter: ... */` comments and deterministic SHA-256 rule hashes (`-- @mj-rls-rule-hash:` / `COMMENT ON POLICY`) so repeated CodeGen runs skip unchanged entities.
  - **Dedicated Support & Compliance session keys (W3):** Added `UserInfo.SupportAccessScope` and stamped UUID session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`), replacing `MagicLinkScope` / `APIKeyActingContext` reuse so ordinary magic links or API keys cannot satisfy Support & Compliance filters.
  - **Behavioral change — unresolved `{{Acting*}}` tokens fail closed (W8):** Row-level security filters referencing unresolved `{{ActingOrganizationID}}`, `{{ActingPersonID}}`, `{{ActingScopeID}}`, or `{{ActingCompanyIDs}}` tokens now evaluate fail-closed to `(1=0)` rather than substituting empty strings (alongside empty-identity `{{ScopeResourceID}}` / `{{UserEmail}}` returning SQL `NULL` for native RLS parity).
  - **Single-source conversation filter generator & parity verification (W6, W7):** Consolidated all 8 conversation-readable/writable/support filter variants into `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` with UUID-typed `ResourcePermission` share joins, documented anchored-thread DB-superset / server-exact semantics, and expanded dual-DB integration parity tests (`IT218`).
  - **Conversation read query-plan trade-off:** When database enforcement is verified (healthy startup health report, non-exempt login, passed unstamped probe, no missing/drifted/needs-reconciliation entities, exact conversation hook predicate, and only built-in conversation role filters active on the caller), the app-layer role filter is not applied to conversation reads (API-key row filters, custom role filters, unverified/degraded/drifted states, and all non-conversation hooks always keep the app-layer role filter).

- 35eb436: Implement Slice 1 of the MJ Core Cross-Entity Record Access & Hierarchy RLS Framework:
  - Add the dual-DB core security substrate (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`), `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with active-filter fail-closed promotion triggers, `Entity.HasContainmentClosure`, `vwUserEffectivePrincipals` (8 branches excluding `SHARED_ANONYMOUS_USER_ID` across all branches), least-privilege database role grants, and `spDeleteEntityWithCoreDependencies` updates on both SQL Server and PostgreSQL.
  - Register `vwUserEffectivePrincipals` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` / `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, enforce `EnforceRecordAccessModelInvariant`, exclude `RLS_HELPER_VIEW_SOURCE_ENTITIES` from user-row DB RLS across all rollout modes (`off` / `sensitive` / `all`), add typed `EntityRecordAccessModel` / `RecordAccessModel` / `HasContainmentClosure` metadata properties, and support `IEntityFieldHierarchyConfig` and `IEntityAccessPolicyConditionRule` JSON types.
  - Extend `BuildEntityTeardownPlan` and `entity-delete-fk-policy.json` to purge `PrincipalGroupMember.SourceEntityID`, `RecordAccessGrant.SourceEntityID`, and `EntityAccessPolicy.SourceEntityID` before nullable reference unlinks on app removal or entity deletion.

- 9d8af7d: Implement Slice 3 declarative record access compilers, validation, and template verification:
  - Add fail-closed `recordAccessPolicyValidation` + `MJEntityAccessPolicyEntityServer` validation (`ConditionRulesJSON` scalar AST, `VisibilityTierMapJSON` 0..3 validation, `MaintainClosure` hierarchy metadata validation) and register in `ServerBootstrap` / `ServerBootstrapLite` manifests.
  - Implement dual-dialect `MaintainClosure` (`ClosureInheritanceColumn` and structured subtree-cutting `ClosureInheritanceCondition`) and consolidated Tier-1 `EntityAccessPolicy` (`Owner`, `Company`, `Organization`, `TeamJoin`) trigger compilation, hash-based warm-twice drift checking, and `HasContainmentClosure` syncing in `@memberjunction/codegen-lib` (`ReconcileDeclarativeRecordAccess` wired into `ReconcileRLSEnforcement`).
  - Add canonical `GeneratePolymorphicAttachmentFilter` / `CompileRecordGrantAccessPredicate` compilers and `--check-rls-templates` verification flag to `mj rls reconcile` with query-time `Containment` and cross-entity `ParentInherit` predicates classified `Native / Native` on SQL Server and PostgreSQL.
- 0cea10e: Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
  - Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
  - Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
  - Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
- d2c20d6: Add relationship-aware structured filters (`RelatedFilterDescriptor`), rolling relative date values (`RelativeDateValue`), and fail-closed list membership filters (`ListFilterDescriptor`) to MemberJunction's shared `CompositeFilterDescriptor` model, dual-dialect SQL compiler (`CompositeFilterSQLCompiler`), in-memory evaluator (`CompositeFilter`), runtime-compiled `MJ: User Views` path, and Angular filter builder UI:
  - **Related-entity hops (`RelatedFilterDescriptor`):** Supports `reverse` (with parent key constrained to declared metadata), `forward` (including soft foreign keys), and `polymorphic` (`EntityField.EntityIDFieldName`) traversals with `any` / `none` quantifiers, nested multi-hop composition (default depth cap 4, hard cap 8), `AlternateBaseView` outer-relation correlation, and fail-closed per-hop `CanRead`, protected-entity, field-level security, and row-level security enforcement on SQL Server and PostgreSQL.
  - **Rolling relative dates (`RelativeDateValue`):** Resolves `{ relative: 'last' | 'next', amount, unit: 'days' }` (`1..3650`) in TypeScript via `ResolveContextToken('Context.Today', ...)` from one clock instant and IANA time zone (`RunViewParams.TimeZone`; UTC when unset) per query/evaluation and binds ordinary `Date` parameters on both SQL Server and PostgreSQL.
  - **Fail-closed list membership (`ListFilterDescriptor`):** Compiles `any` / `none` membership against `MJ: List Details` joined to `MJ: Lists` on `EntityID`, matching both bare and `ID|<uuid>` encodings, with mandatory pre-compile list validation and per-hop security for both quantifiers so deleted, unreadable, or wrong-entity lists fail closed.
  - **Runtime-compiled User Views & cache safety:** Views whose `FilterState` requires runtime compilation store `'1 = 0'` in `WhereClause`, compile parameterized SQL at execution time (including inside `{%UserView%}` template references with aliased `_mj_uvN` subqueries and per-call cryptographic nonce isolation), conditionally hash `FilterState` in `ComputeUserViewFingerprintAsync`, bypass SmartCache/`BaseEngine` immediate mutation, invalidate `LocalCacheManager` slots when batched maintenance throws, and route through `ViewID`/`ViewEntity` in `EntityViewerComponent` and `EntityDataGridComponent`. Existing legacy views and filters preserve exact backward-compatible behavior.
  - **Filter builder input stability & Phase 2 UI authoring:** Memoizes `FilterBuilderComponent.EffectiveFields`, stabilizes `ResolvedSources`, fixes canonical PascalCase `ngOnChanges` handling in `FilterBuilderComponent` and `FilterRuleComponent`, adds related-entity group authoring (`Has any` / `Has no`), Fixed vs. Relative rolling-date boundary authoring (`N days ago` / `N days from now` on ordering operators `gt`/`gte`/`lt`/`lte`), and entity-scoped List membership authoring (`In list` / `Not in list`) in `@memberjunction/ng-filter-builder`, and wires metadata-driven relationship & list discovery in `ViewConfigPanelComponent`.

- f58e880: Enable native database Row-Level Security by default (`rlsEnforcement.mode = 'sensitive'`) and expand Phase 1 sensitive entity coverage from 27 to 57 core entities across SQL Server and PostgreSQL:
  - Refactor `UserInfoEngine` (`MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`) and `UserRoutineEngine` (`MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients`) off shared process-global server caches into per-user server queries while preserving client-side reactive caching and public APIs; update `NotificationEngine` cross-user delivery and `DefaultAgentResolver` server lookups.
  - Expand `SENSITIVE_RLS_ENTITY_NAMES` to 57 entities with `AllowCaching = false`, dual-DB `Native` RLS filters, role permissions, database role grant alignment (`REVOKE`/`GRANT` across SQL Server and PostgreSQL), composite `IDX_RLS_*` indexes, and 17 new immutable ownership triggers (`trg*_ImmutableOwnership`).
  - Flip the global `rlsEnforcement.mode` default from `'off'` to `'sensitive'` across `CodeGenLib`, `MJServer`, `GenericDatabaseProvider`, `PostgreSQLDataProvider`, and `MJCLI` (retaining `mode: 'off'` as an explicit opt-out), align PostgreSQL MJServer startup ordering with SQL Server, and exit non-zero in `MJAPI` on fatal startup errors.
  - Optimize SQL Server RLS catalog introspection (eliminating startup timeouts at 57+ policies) and fix TVF integrity digest prefix collisions (`LIKE 'fn_rls_<table>_%'` wildcard overlap); close the PostgreSQL CodeGen pool cleanly in `mj rls reconcile`.
  - Update shipped catalog queries (`RubricDriftPeriodMeans` and `Predictive Studio: Lock Agent Session`) to query `vwAIAgentRuns` instead of the RLS-protected `AIAgentRun` base table, update `DiscoverRlsFixture` to prefer cache-eligible entities, and refresh `SQLParser` shipped query goldens.
  - Ship dual-DB migration `V202612071610__v6.3.x__Default_Sensitive_RLS_Policies` (SQL Server + PostgreSQL) and update CI/Docker/workbench workflows to run MJAPI under a non-exempt service login (`mj_api_svc`) and CodeGen/migrations under an exempt bypass login (`mj_rls_codegen`).

- 87c7784: Add the database-level Row-Level Security enforcement layer (shipped switched off by default):
  - Adds `EnforcementAnalysis`, `EnforcementLayer` (`Native` / `View` / `Application`), and `EnforcementAnalyzedAt` columns to `__mj.RowLevelSecurityFilter` on SQL Server and PostgreSQL, and schema-binds `__mj.vwUserHeldAuthorizations` (`WITH SCHEMABINDING` on SQL Server; `security_invoker = true, security_barrier = true` on PostgreSQL).
  - Consolidates provider session-identity stamping into the generic `GenericDatabaseProvider` template (`PrepareSameBatchRLSStampForProvider` / `ExecuteWithTransactionLocalRLSStampForProvider`) with explicit-user precedence, fail-closed guards, and rollback/discard hardening.
  - Adds the deterministic `@memberjunction/sql-parser` RLS classifier (`ClassifyRowLevelSecurityFilter`, `RewriteFilterForNativeEnforcement`, `FindForbiddenRLSObjectReferences`), `IRowLevelSecurityEnforcementDriver`, generic `BuildRLSAllowedExpression` + Deny-row subtraction, per-operation native policy retention, PG dependent joining-view `security_invoker` propagation, rollout orchestrator (`off` / `sensitive` / `all` + bootstrap-entity lockout guard + startup Application-layer warnings), and SQL-only `SQLServerRLSEnforcementDriver` / `PostgreSQLRLSEnforcementDriver`.
  - Integrates filter re-classification and rollout-gated DDL emission into CodeGenLib and `MJRowLevelSecurityFilterEntityServer`, and unifies empty-identity `NULL` semantics across application-layer `RowLevelSecurityFilterInfo` and native policies.
    - **Behavioral note (applies even with `rlsEnforcement.mode = 'off'`):** `RowLevelSecurityFilterInfo.MarkupFilterText` and `MarkupFilterParameterized` now substitute SQL `NULL` (instead of `''`) for empty/absent whole-literal identity tokens (`'{{UserEmail}}'`, `'{{ScopeResourceID}}'`, `'{{ScopeResourceType}}'`), failing closed on negation predicates (`Email <> '{{UserEmail}}'`). Zero shipped MJ/Open App filters are affected; custom filters written as `'{{ScopeResourceID}}' = '' OR ...` should be updated to `'{{ScopeResourceID}}' IS NULL OR ...`.
  - Adds dual-DB live driver DDL parity verification (`NRP11`, including Deny subtraction, per-operation writes, PG dependent joining views, PG `SECURITY DEFINER` non-bypass owner, cross-table enforced policy composition, and IS-A parent-join inheritance), the `MJ_RLS_STAMPING_CENSUS=1` CI unstamped-caller census gate (including OpenApp engine stamping), sensitive-entity `BaseEngine` audit test, Angular enforcement-layer badges (`RLSEnforcementBadgePanel` & `EntityPermissionsGridComponent`), and updated `guides/NATIVE_RLS_GUIDE.md`.
- b9cb4a1: Fix four post-merge RLS polish items and driver cleanups:
  - Decompose top-level `AND` conjunctions in `rlsCompileBarrier.ts` (hoisting `0-SELECT` scalar guards into caller `CASE WHEN` prechecks and recursively decomposing heavy `EXISTS`/`IN` conjuncts into `_b`/`_l`/`_s` helpers).
  - Gate `CheckUpdateRLSPostImage` with `shouldSkipAppLayerRoleRLSForVerifiedNativeOp(..., 'Update', false)` so verified native `AFTER UPDATE` / `WITH CHECK` policies avoid redundant app-layer Role RLS evaluation while keeping Step 2b pre-hook checks fail-closed.
  - Add paired `V202612082200` migration casting `STRING_AGG` inputs to `NVARCHAR(MAX)` in all 5 SQL Server `UserEffectivePrincipal` sync triggers to prevent `Msg 9829` 8,000-byte overflow when `>= 103` users change in one statement.
  - Enable `AutoParameterizeLiteralUUIDs` and `rlsBinder` coexistence in `RunViewCore` and `buildWhereClauseForCacheCheck` via `CreateRowFilterParameterBinder(startIndex)` with zero parameter collisions on SQL Server and PostgreSQL.
  - Harden SQL Server dynamic barrier helper drops (`o.type IN ('FN', 'IF', 'TF')`, dependency-safe `WHILE` loop, `GenerateViewWrapper` cleanup), handle `CROSS APPLY`/`OUTER APPLY` aliases in `sqlClauseStructure.ts`, and remove duplicate `WHEN` check in `uuidFilterParameterizer.ts`.
- b3f7d63: Implement the 4-pillar RLS & Record Access performance architecture for SQL Server and PostgreSQL:
  1. Graduate 15 simple owner/broadcast Core entities from `LegacyRowFilter` to declarative `RecordGrant` (`MJ: Entity Access Policies` + compiled projection triggers + idempotent backfill), eliminate 2x-3x `LegacyRowFilterTargets` nesting in `File` and `RecordArtifact`, merge correlated principal/broadcast grant subqueries, and compact generated polymorphic RLS predicates (cutting `fn_rls_File_read` from ~249 KB to ~44 KB and `fn_rls_Conversation_*` / `fn_rls_Artifact_*` from ~77-83 KB to ~16-19 KB).
  2. Materialize `__mj.UserEffectivePrincipal` (with synchronous triggers on `User`, `UserRole`, `Employee`, `PrincipalGroupMember`, and `RecordHierarchyClosure` plus runtime `ExpiresAt` enforcement) on both SQL Server and PostgreSQL, replacing per-predicate `vwUserEffectivePrincipals` / MSTVF evaluation.
  3. Push scalar startup short-circuit guards (`IS_MEMBER(N'mj_rls_bypass') = 0` + `NOT (ExemptRoleMatch)` and self-anchor `IS NOT NULL` preconditions) into SQL Server filtered-role subqueries so bypass/exempt callers and unanchored rows perform 0 ACL reads.
  4. Order `SQLParser` and `CompileRLSEntityEnforcementRules` `RequiredIndexes` columns by selectivity instead of alphabetically, add filtered covering indexes on `AIAgentRunStep`, `FileEntityRecordLink`, and `Conversation`, upgrade SQL Server `spCreate*` codegen and hot-path procedures (`spCreateAIPromptRun`, `spCreateConversationDetail`, `spCreateConversation`) to materialize `@__mj_InsertedID` as a scalar before returning, and expand `IT219` (`RP5` & `RP6`) with hot-path SP, seeded `AIAgentRunStep`, predicate-size ceiling, and `UserEffectivePrincipal` parity gates.
  5. Add lexer-backed `AutoParameterizeLiteralUUIDs` (`OPENJSON(@mj_pN)` / `ANY($N::uuid[])` + typed UUID equality parameters) in `GenericDatabaseProvider`, propagate verified native RLS runtime health proof (`_lastRLSEnforcementHealthReport`, `_verifiedNativeReadEntities`, `_verifiedNativeOpsByEntity`, `_rlsDriftEntities`) across per-request child providers in `CopyRLSSessionStampingConfigFrom`, and introduce SQL Server `WITH SCHEMABINDING` non-inlineable compile-barrier scalar UDFs (`rlsCompileBarrier.ts`, `fn_rls_h_*`) keeping 1-hop owner fast paths SARGable and inline while isolating cold polymorphic/nested branches.
- 5119df4: Harden Row-Level Security enforcement across SQL Server and PostgreSQL:
  - Enforce database-layer ownership and parent-key immutability triggers across sensitive entities and tighten `UI: Own Conversation Details` update predicate.
  - Clear SQL Server `SESSION_CONTEXT` keys on physical transaction commit/rollback before pooled connections return to the pool.
  - Harden SQL comment and dollar-quote sanitization across RLS DDL generators and revoke `PUBLIC` `EXECUTE` privilege on PostgreSQL `fn_rls_*_check` helpers.
  - Fix `VerifyRLSEnforcementRuntimeHealth` unstamped probe targeting for View-layer entities and add live-catalog view-body fallback in `ReconcileRLSEnforcement` when on-disk `.view.generated.sql` is absent.
  - Expand live dual-database RLS integration, performance, and security regression suites (`IT218`, `IT219`, `IT220`).
- 93c92f6: Add metadata-driven `MJ: User Connected Account Types`, migrate `MJ: User Connected Accounts` to mandatory `TypeID` + `Label`, introduce owner-only polymorphic `MJ: User Connected Account Bindings` with fail-closed enforcement across resolvers, and add the top-level "My Connected Accounts" Explorer app plus mirrored agent Connected Accounts tab.

### Patch Changes

- 24fdcd5: Canon Wave 4 (scope, ledger, retrieval, and instance precedence) plus Wave 3 access-control release notes:
  - **Wave 3 access-control behavior note (Finding 399)**: After Wave 3, a Developer who is not an Owner cannot rename, edit, or delete an existing `MJ: Graphs` record until granted `Approve` on that graph. Shipped graphs keep `Read` for the `UI` role and `Use` for `Developer` and `Integration`; newly created graphs grant `Approve` to their creator and nothing to other users or roles until granted.
  - **Slice 4.1 (U4 / D8) — Behavior Change & Migration Note (Finding 410)**: `GraphSearchProvider` now declares `ConsumesLaneKinds = ['Graph']` (previously it consumed `Entity` and `ExternalIndex` lanes and fell back to `defaultGraphNames`). An existing non-global search scope that listed `GraphSearchProvider` with no `MJ: Search Scope Graphs` rows and no `ScopeConfig.graphNames` now reaches **no graph** until rows are added. **How to migrate**: add one `MJ: Search Scope Graphs` row per target graph (setting `Priority` and optional per-graph `MaxResults`); creating the first governed row automatically removes any legacy `ScopeConfig.graphNames` entry in the same transaction so deleting the last governed row later never resurrects legacy names.
  - **Slice 4.1 security & enforcement tightenings (Findings 400–411)**:
    - Removed the `Graph: Approve Edges` shortcut in `GraphRecordChangesReadSecurityHook`, added live-edge endpoint lookup (failing closed if missing), and stripped `ParentID` alongside `Parent` on hidden-parent concept change rows.
    - Refused `RunQuery` execution (for non-Owner, non-system callers) on any saved query whose declared entities or rendered SQL reference a `PostRunView`-protected entity (`MJ: Graph Concepts`, `MJ: Record Changes`, `MJ: Search Scope Graphs`, etc.).
    - Switched `CoreVisibilityRules` paging to keyset `AfterKey` on `ID` and propagated the 100k row-limit reason onto `VisibilityDecision` (`D38`).
    - Added `MJSearchScopeGraphEntityServer` read security (visible only to readers of the bound graph or `Manage` administrators of the scope) and transactional legacy `ScopeConfig.graphNames` cleanup; filtered `ExplainScope` / `ScopeDecisionJSON` Graph lanes by `CanUserReadGraph`; passed graph IDs (not names) to expansion; loaded `MJ: Search Scope Graphs` cache as the system user with fail-closed `SearchResult.Notices` diagnostics; and enforced per-graph `MaxResults` with cap notices.
  - **Slice 4.2 (Proposal Ledger, Materializer, D43 Source-Retraction Review, Frozen Test #8)**: Unified `CanonProposalLedger` and `LearningCycleProposalMaterializer`, non-waking `MJ: AI Agent Requests` settlement in `MJAIAgentRequestEntityServer`, ledger-backed `EntityGraphOverlayStore` & `DomainProposalWriter` (refusing direct `Approved`/`Provisional` proposer writes), transactional D43 source-retraction review requests in `GraphEvidenceRetractor`, and entity-layer Frozen Test #8 enforcement (`MJAIAgentLearningCycleProposalEntityServer`).
  - **Slice 4.2 Behavior Note — Content Pipeline Graph Stage Permission Requirement (Finding 420 / A36)**: Content Pipeline runs writing to a target graph now require `Use` permission on that target graph for the pipeline run user with no bypass (a user lacking `Use` receives a plain refusal message). `Developer` and `Integration` roles already hold `Use` on shipped graphs (A27); custom pipeline service principals targeting non-shipped graphs must be granted `Use` in `MJ: Graph Permissions`.
  - **Findings 427 & 439–441 (`RunView` Server Security Predicate Channel)**: Added unforgeable server-only `AttachServerSecurityPredicate` / `GetServerSecurityPredicates` Symbol channel in `@memberjunction/core`, disabled `runViewCacheEligible` / `shouldAutoCache` when server security predicates are attached, quoted bare column names in `BuildUuidInScopeClause` per platform, and removed `docs-slides-sheets-library-client.DSLC14` from `.github/integration-known-failures/postgresql.json`.
  - **Wave 3 carry-over hardenings**: Closed findings 382, 385–388, 395–398, and Wave 3 Review 3 non-blocking items (allow-list edge record-change endpoint visibility, dropping redacted concept hits from vector/external-index lanes, audience `IsRedacted` propagation, keyset-paged visibility provenance reads past 5,000 rows, batched admin graph permission checks, hidden parent `ParentID` scrubbing, and fail-closed system-user and write-check handling).
  - **Canon Governance Request Creation & Withdrawal Behavior Note (Findings 541 & 561)**: All Canon governance request types (`Canon Proposal Review`, `Canon Source Retraction Review`, `Canon Judged Precision Audit`, `Canon Instance Constraint Conflict`, `Canon Constraint Dispute Review`) and requests targeting `Canon Reviewer` now require server-authorized workflow creation, which stamps authoritative `serverCreated: true` and `raisedByUserId` metadata into `ResponseSchema`. Pre-existing `D69` `Canon Judged Precision Audit` requests created before this release lack that stamp, so their original raiser can no longer withdraw them directly; graph `Approve` holders, Owners, and the system user can still withdraw them.

- e384333: Fix PostgreSQL `MJ: Artifact Versions` `count_only` security predicate validation (`DSLC14` / Finding 427):
  - Added an unforgeable server-only Symbol predicate channel (`AttachServerSecurityPredicate` / `GetServerSecurityPredicates` in `@memberjunction/core`, included in `RunViewParams.Equals` and `LocalCacheManager.GenerateRunViewFingerprint` `sec:` segment) so `PreRunView` security hooks never inject trusted server SQL into caller-supplied `ExtraFilter`.
  - Updated `GenericDatabaseProvider` to AND server security predicates beside Row-Level Security while keeping `ValidateUserProvidedSQLClause` strictly enforced on caller-supplied `ExtraFilter`.
  - Updated `ArtifactSecurityHookHelpers.PrepareScopedPreRunView` to attach its predicates via `AttachServerSecurityPredicate`, allowing PostgreSQL's bounded `WITH RECURSIVE` delegation walk to run cleanly through `RunView`.
  - Removed `docs-slides-sheets-library-client.DSLC14` from `.github/integration-known-failures/postgresql.json`.

- e82070d: Eliminate the PostgreSQL RLS startup/metadata-refresh O(N²) stall (`rlsEnforcementDriver`), batch temporary `EntityPermission` fixture inserts/deletes in `GrantTemporaryEntityPermissions` (`canon-wave2-security.fixtures` / `canon-wave3-access-control`), and boot the ephemeral `DSLC13` MJAPI in API-only mode with a 120s healthcheck ceiling.
- 1aa7a89: Fix RLS view-qualifier binding against `BaseView`, IS-A ancestor persisted computed `*RecordUUID` synthetic-row projections, and local-daemon `ECONNREFUSED` handling in `ai-vendor-effort.AVE2`:
  - **`@memberjunction/core`**: Stop duplicating raw `GetEffectiveRowFilterWhereClause` inside `ResolveVisibility`'s `ExtraFilter` (where base-table qualifiers such as `[Artifact].[DelegateRecordUUID]` failed to bind against `vwArtifacts` while `RunViews(..., principal)` already enforces the rewritten Read RLS predicate), and add `DatabaseProviderBase.RewriteRowFilterForTargetRelation` used by `BuildEntityRecordNameSQL`.
  - **`@memberjunction/generic-database-provider`**: Implement `RewriteRowFilterForTargetRelation` on `GenericDatabaseProvider`, and include IS-A ancestor persisted computed columns (such as `Conversation.LinkedRecordUUID` on `MJ: Field Suggestions` -> `MJ: Comments` -> `MJ: Conversations`) in `BuildRLSSyntheticRowProjectionsParameterized`, `BuildRLSSyntheticRowProjections`, and `EvaluateSyntheticRowWhereClause` even when `EntityInfo.ParentEntityFieldNames` omits virtual/computed parent fields.
  - **`@memberjunction/search-engine`**, **`@memberjunction/server`**, **`@memberjunction/core-entities-server`**: Route embedded Read/Delete RLS clauses targeting `BaseView` through `RewriteRowFilterForTargetRelation` for SQL Server and PostgreSQL parity.
  - **`@memberjunction/integration-test-suite`**: Treat local-daemon (`LMStudioLLM` / `OllamaLLM`) and loopback `ECONNREFUSED` failures in `ai-vendor-effort` (`IT114`) as unavailable/skipped rather than driver failures.

- 14efaa9: Exclude `ApplicationEntityInfo.EntityInfo` back-references from serialized metadata snapshots (resolving `.EntityInfo` lazily via `MetadataProviderFor`), cutting cached metadata payload size in half, and skip redundant synchronous RLS rollout validation and process-wide protected-query SQL scans across unchanged `GenericDatabaseProvider.Config()` refreshes and secondary provider instances.
- 312ea76: Fix geocoding writing `RecordGeoCode.RecordID` in two letter cases for GUID keys, and the scheduler re-running a crashed job every lease period (MJ#7316). Save-time geocoding wrote the lower-case in-memory ID while the Scheduled Geocoding job read upper-case IDs from SQL Server and compared them case-sensitively, so every save-time row looked "missing", the INSERT hit `UQ_RecordGeoCode_EntityRecordLocation` on every run, an already-settled row was geocoded again, and the run still counted it as a success.
  - `GeoCodeSyncService.BuildRecordID` is now the only RecordID builder (save path, scheduled job, delete cleanup). UUID key values are lower-cased — the form PostgreSQL's view join (`uuid::text`) needs — and other keys keep their exact case.
  - `GeoCodeSyncService.IndexExistingGeoCodes` / `HasExistingGeoCode` build and query the job's lookup map with canonical keys, so legacy upper-case rows still match. No data migration is needed.
  - New `GeoCodeSyncService.Sync` returns a `GeoSyncOutcome` (`geocoded` / `skipped` / `not_geocodable` / `failed`). The scheduled job counts `failed` as a failure. `SyncIfChanged` keeps its signature.
  - A settled row found by the duplicate-key fallback is no longer geocoded again.
  - The scheduled job stops processing an entity, with a logged error, when its existing RecordGeoCode rows cannot be loaded, instead of treating every record as missing.
  - The job's orphan-cleanup step no longer loads every RecordGeoCode row to find which entities have geocode rows. That read was cacheable, so the server widened it to every column (about 330k full rows), which ran MJAPI out of heap and blocked the event loop for about 24 s. It now reads one distinct `EntityID` per query (an index seek, `BypassCache`), and a failed read is logged instead of silently skipping cleanup.
  - Scheduler: when a process wins a job's lock and the job still has a run marked `Running`, the previous holder died mid-run. That run is closed as `Failed`, counted as a failed run, the job moves to its next occurrence and is not started again now. Before, a run that killed its process was started again every time its lease ran out, with no limit. The failure is counted before the run is closed, so a failed count leaves the run for the next tick to retry instead of re-opening the loop. The same recovery runs when a `MissedRunPolicy='Skip'` job skips missed occurrences, and before an on-demand `ExecuteScheduledJob` run (which then still runs). A job whose swept run is still being closed is not dispatched until that finishes. Only a run of the job's current occurrence (started at or after `NextRunAt`) counts as that crash. A `Running` record from an earlier occurrence (for example, one left by a crash before this release) is closed as stale, not counted as a failure, and the job runs as scheduled. Concurrent-mode jobs are not affected.
  - A save that fails on a duplicate key is logged as one line naming the entity and constraint, not with the whole save batch. New protected `DatabaseProviderBase.UniqueKeyViolationConstraint` hook, implemented by the SQL Server (error 2627/2601) and PostgreSQL (SQLSTATE 23505) providers. Every other save failure is still logged in full.

- f208eb1: Conversation read authorization follow-up: push the readable-set predicate into SQL before paging and `COUNT(*)`, scope and batch `Support & Compliance` read auditing, add positive controls and pagination/count tests, and surface operator upgrade notices at startup.

  ### Behaviour Changes & Upgrade Notes
  - **Approved queries with no role list reading protected entities:** Approved stored queries without an explicit `MJ: Query Permissions` role list that read a `PostRunView`-protected entity (such as `MJ: Conversations` or `MJ: Conversation Details`) are refused for non-Owner/non-System callers. On upgrade, `GenericDatabaseProvider.LogUnscopedProtectedEntityQueriesAtStartup()` now logs a `[Security Startup Notice]` at server startup listing every affected host query name and protected entity so operators can assign roles before users hit runtime refusals.
  - **Conversation-family grants for `Developer` and `Integration` roles:** Principals holding only `Developer` or `Integration` (without `UI` or `Owner`) no longer hold default CRUD permissions on `MJ: Conversations` and its child/IS-A entities. Grant `UI` to any human developer or API-key, MCP, Slack, or Teams service user that needs to create or read its own conversations.
  - **`Support & Compliance` read access is explicitly scoped and batch-audited:** Ambient unscoped list/grid reads and `count_only` queries no longer activate cross-user `Support & Compliance` access or emit per-row audit spam. Callers must supply an explicit conversation ID or owner `UserID` scope (and optional stated reason via `AttachSupportComplianceAccessContext`), and each scoped read writes one batched `MJ: Audit Logs` entry.

- 840d915: MCP server: authenticate every request on an open session, so a deactivated user or a changed role takes effect within about a minute instead of when the session ends.
  - A request on an open session (`/mcp` and the legacy `/mcp/messages`) must carry valid credentials for the user the session was opened for. Until now only the request that opened a session was authenticated. **Clients that sent credentials only on the first request must now send them on every request**, as the MCP authorization spec requires.
  - A session's tools run as the user's current record and roles, not the copy captured when the session opened.
  - Before authenticating, the server compares its cached users and roles with the database when that cache is older than the new `mcpServerSettings.userCacheMaxAgeSeconds` (default 60, `0` turns it off). `UserCache.RefreshIfChangedInDatabase` takes a `force` argument for this.
  - Messages on the legacy SSE transport (`/mcp/messages`) no longer fail with `400 Invalid message` when the OAuth proxy is enabled. The proxy's router had already read the request body.
  - A request for a session ID the server does not have (after a restart, a redeploy or an idle timeout) gets HTTP 404, the Streamable HTTP signal to start a new session, instead of 400. The client re-initializes with the credentials it already holds.

- e7dcc1d: Add the Wave 2a native database Row-Level Security (RLS) session identity stamping substrate and dual-database proof slice (switched off by default via `GenericDatabaseProvider.EnableRLSSessionStamping = false`).
  - **`@memberjunction/core`**: Add canonical 8-key `RLS_SESSION_KEYS`, `BuildRLSSessionStamp`, fail-closed `EMPTY_RLS_SESSION_STAMP`, `RLSSessionContext` singleton, internal Symbol-keyed `MarkInternalRLSSessionStampSkip` / `GetInternalRLSSessionStampSkipMode`, System-user isolation for process-global metadata/engine cache loads (`ProviderBase.GetAllMetadata`, `ReadRemoteMetadataTimestamps`, `reloadScopedMetadata`, `BaseEngine.Load`/`LoadSingleConfig`), and ALS user binding on `DatabaseProviderBase.Save`/`Delete` when called outside an ambient request scope.
  - **`@memberjunction/generic-database-provider`**: Install `NodeAsyncRLSIdentityTracker` (`AsyncLocalStorage`-backed) on `RLSSessionContext`, add opt-in `EnableRLSSessionStamping` (default `false`), `LogUnstampedRLSStatements`, and `OnUnstampedRLSStatement`, bind `UserCache` (with cold-boot role resolution via `WellKnownUserSource`) and `DatabaseWellKnownUserSource` to explicit System identity, and preserve ambient RLS identity across `RunAfterCommit` / `ScheduleAfterCommit` (`RunDetached`) callbacks.
  - **`@memberjunction/sqlserver-dataprovider`**: Add same-batch parameterized `sp_set_session_context` stamping (`NVARCHAR(4000)`, `@read_only = 0`) with `IsSQLServerBatchFirstDDL` protection, `ApplySQLServerSessionStampForSkipMode` (wiping all 8 keys on non-DDL / `'clear-only'` skipped statements), per-request `ConfigureFromGlobalSync` and `ExecuteSQLWithPool` inheritance, and user-identifying fail-closed diagnostics when `mj.role_ids` exceeds the 4,000-character (~108-role) `sql_variant` ceiling.
  - **`@memberjunction/postgresql-dataprovider`**: Add folded 1-RTT `BEGIN [READ ONLY]; SELECT set_config(..., true);` transaction-local 8-key stamping for single statements, ambient transactions, `DescribeStatement`, and amortized `ExecuteSQLBatch` calls; add `IsPostgreSQLNonTransactionalDDL` guard; propagate stamping config in `ConfigureFromGlobalSync`; forward optional `providerToUse` in `Config` and `ConfigWithSharedPool`.
  - **`@memberjunction/server`, `@memberjunction/scheduling-engine`, `@memberjunction/ai-agents`, `@memberjunction/ai-mcp-server`, `@memberjunction/a2aserver`, `@memberjunction/component-registry-server`**: Bind authenticated HTTP, GraphQL WebSocket/subscription, per-request/read-only providers, scheduled jobs (`StartPolling`, poll ticks, `ExecuteScheduledJobs`, `ExecuteScheduledJob`), `BaseAgent.Execute`, MCP tools, A2A server, and Component Registry routes into `RLSSessionContext.Instance.RunWithUser(...)`, and route `MJServer`'s PostgreSQL `ExecuteSQLWithPool` compatibility shim through `PostgreSQLDataProvider.ExecuteSQL` when stamping is enabled.
  - **`@memberjunction/sql-dialect` & `@memberjunction/sql-parser`**: Block unseparated T-SQL `REVERT`/`SETUSER` statements and decode PostgreSQL `U&"..."` / `UESCAPE` Unicode-escaped identifiers in `FindForbiddenFunctionCalls`.
  - **Docs & Integration Tests**: Add `guides/NATIVE_RLS_GUIDE.md`, `plans/complete/chief-of-staff-home-thread/wave-2a-proof-slice-results.md`, and live dual-DB integration suite `IT217 - Native RLS Proof Slice` (`NRP1`–`NRP10`).

- e531f28: Declare a planner `COST` on generated PostgreSQL `fn_rls_*_check` helper functions so the planner stops seq-scanning small RLS-protected tables (calling the helper on every row) and uses index scans instead. Bumps `RLS_RULE_HASH_FORMAT_VERSION` so `mj rls reconcile` re-applies the helper DDL.
- 54f98c8: Update `runViewRowFilterParameters.test.ts` to assert combined ExtraFilter + RLS parameter binding (following #7465) and raise `IT233` `TPG1` PostgreSQL shared-buffer ceiling for multi-join `vwConversations` `SELECT *` from 500 to 1,000 blocks to avoid warm-database flakes while still catching real regressions.
- 8902dfc: Add permanent Tier 1 structural unit-test regression guards (SQL Server inline TVF SELECT/size ratchets, compile-barrier UDF guards, helper drop ordering, PostgreSQL PL/pgSQL IF-ladder short-circuit checks, RequiredIndexes selectivity ratchet, zero MSTVF checks, double-RLS prevention, and UUID auto-parameterization plan-cache stability) and Tier 2 live dual-database transaction-speed & cold-compile integration regression guards (`IT233`, `rls-transaction-perf-guards`).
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
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [1ea9250]
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [f3ff22c]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [e88a97d]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [f97a902]
- Updated dependencies [590017c]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [9d8af7d]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/aiengine@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/sql-dialect@6.3.0-edge.4
  - @memberjunction/sql-parser@6.3.0-edge.4
  - @memberjunction/geo-core@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/query-processor@6.3.0-edge.4
  - @memberjunction/ai-vectors-memory@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/encryption@6.3.0-edge.4
  - @memberjunction/queue@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- c1bcf3e: Add pure `BaseCanonMemberAdapter` subclasses for all 11 F1 Canon member entities, `CanonMemberAdapterRegistry` core-override guards, fingerprinted `Stale` detection, and Decision D20 `StaleMemberPolicy` enforcement across `GraphEngine` and `QueryMetadataEdgeProvider`, and refresh server bootstrap class-registration manifests.
  - Adapter admission applies in every graph, not only `MJ Canon`; stale members render with their approved snapshot name and a `Stale — update pending review` badge (`FormatGovernedNodeLabel`) in the Canon document.
  - Decision D53 (`MJ: Actions`): any action carrying code (`Generated`/`Runtime` type, stored `Code`, or `RuntimeActionConfiguration`) is Canon only when `Active` and `CodeApprovalStatus = 'Approved'`; hand-written `Custom` actions are Canon when `Active`. Field-bag rows missing the approval columns fail closed to `Proposed`.
  - `MJActionEntityServer` decides whether an action carries code from both its stored and new values, so flipping `Type` to `Custom` (with or without a `Code` edit) resets approval to `Pending`, `Custom` actions with code get the same self-approval refusal and server stamping, and actions with no code clear client-sent approval stamps (`CodeApprovedByUserID`, `CodeApprovedAt`).
  - Known limit: actions are not fingerprinted, so an action never reports `Stale`.
  - Decision D55: a query, component, user view or dashboard marked Approved with no fingerprint on record (approved before fingerprints existed, or seeded by a migration) evaluates `Approved`. The first time the server evaluates it, `CanonFingerprintRecording` asks the registered `BaseCanonFingerprintRecorder` (`CanonFingerprintRecorderServer` in `@memberjunction/core-entities-server`) to record the fingerprint of the definition as it stands then on the server's own provider with bounded concurrency, retrying if a write returns `false` and without caching a missing recorder. The entity's server class (`RecordMissingApprovedFingerprintAsync`) writes it marked `recorded-after-approval:` without touching the approver, the approval time or the status (skipping `MJ: User Views` saves that would mutate `WhereClause` via Smart Filter regeneration); no schema change.
  - Non-approving definition edits to an `Approved` row with no stored fingerprint (`MJ: Queries`, `MJ: Query SQLs`, `MJ: Query Parameters` via new `MJQueryParameterEntityServer`, `MJ: Components`, `MJ: User Views`, `MJ: Dashboards`) record the pre-write stored definition's marked fingerprint first so the edited row immediately evaluates `Stale` and leaves `CanonContext`.
  - `GenericDatabaseProvider.ValidateQueryApprovalAsync` (`RequireApproved`) invokes and awaits server fingerprint recording for an `Approved` query lacking a fingerprint and re-reads the stored approval before comparing, allowing unedited seeded queries to execute while refusing post-edit runs.
  - IT198 (`canon-wave1-u1`) adds U1.3 (D53 action approval), U1.4 (D55 with structural `ChangesJSON` parsing), and U1.5 (Findings 62 and 63).
  - D55 metadata-push ruling: a metadata push (`mj sync push`, and `mj sync watch`) delivers seeded content, so it is not an edit. `PushService` opens the explicit server operation `MetadataSync.Push` (`RunAsMetadataPush` / `IsMetadataPushInProgress` in `@memberjunction/core-entities-server`) around each record save and delete it makes, and around the `?create` lookup records it writes. Inside it the pre-edit fingerprint recording, and the parent recording before a dialect or parameter row edit, are skipped. An unrecorded approved query a push changes stays approved, and the server records the pushed definition at its first evaluation. Writes made for a user (through the client boundary, or by an agent's action) still record first. A test scans the source tree so nothing else opens the operation.
  - Release note (follows from D20): a push that changes the definition (SQL, dialect or parameter rows) of a seeded approved query that already has a fingerprint leaves it `Stale`. It is refused wherever an approved query is required (`RequireApproved`, `CanonContext`) until it is re-approved, unless the files carry the new approval.
  - Finding 74: the D55 recording write is conditional. It runs the provider's locked concurrency check (`ConcurrencyCheck: 'enforce'`, baseline `ApprovedFingerprint: null`), so a fingerprint recorded after the evaluation read the row is never replaced. A query's "save in progress" marker is carried on that save's own async call chain, not shared process-wide. Dialect and parameter rows decide from their stored `QueryID` as well as the new one.
  - Finding 76: `CanonFingerprintRecorderServer` records each fingerprint on its own `CreateIndependentInstance()` of the evaluation's provider (or the server's), never on a shared instance, and releases it afterwards. Its transactional write can therefore never join, or be rolled back with, another unit of work. With no provider that can make an independent instance, nothing is recorded.
  - Finding 77: the run gate waits at most `RECORDING_WAIT_MS` (5 s) for the awaited D55 recording. If the recording has not finished by then (for example because the caller's own open transaction holds the query's row), the gate decides from the row as the caller sees it. With no fingerprint there, it refuses with its own "cannot be verified" reason, and the recording finishes once the lock is released. Finding 78: the gate's recording is foreground. It takes no write slot, and a still-queued background recording of the same item is started at once, so the wait never includes time queued behind background recordings. The cap of four concurrent writes still applies to background recordings.
  - Finding 79: the run gate's recording wait is configurable through `LimitsConfigResolver` as `limits.Tuning.QueryApprovalRecordingWaitMs` in `mj.config.cjs` (code default 5000 ms, the value of the exported `RECORDING_WAIT_MS`). `GetQueryApprovalStateAsync` uses `options.RecordingWaitMs` when given, else the resolved limit; `@memberjunction/server`'s `limits` schema accepts the key, and CWP4 expects the configured wait.

- 20ae080: Security fix for user search: on entities with a field that uses UserSearchParamFormatAPI with the term spliced into SQL unquoted, the search term must now be a plain number. Quoted formats and the built-in search are unchanged.
- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [22ed572]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/aiengine@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/sql-dialect@6.3.0-edge.3
  - @memberjunction/encryption@6.3.0-edge.3
  - @memberjunction/queue@6.3.0-edge.3
  - @memberjunction/query-processor@6.3.0-edge.3
  - @memberjunction/geo-core@6.3.0-edge.3
  - @memberjunction/ai-vectors-memory@6.3.0-edge.3
  - @memberjunction/sql-parser@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 5f514f2: Implement the MJ Peer Sync (`MemberJunctionConnector`) core and in-process pipeline (#6021 / #6502), including the `RecordChange` T-SQL migration (`CHK_RecordChange_Source` `'Sync'`, `spCreateRecordChange_Internal` `@IntegrationID`, and `IX_RecordChange_EntityID_ChangedAt`), server-only `BaseEntity.SetSyncContext` (`RecordChange.Source = 'Sync'`, `Integration.ID` FK binding, and `IRecordChangeSyncContext` provenance with optional `OriginUserEmail` for service accounts across `MJCore` and SQL Server / PostgreSQL data providers), Tarjan SCC + two-pass nullable FK cycle planning in `@memberjunction/record-graph`, per-record `EntityVectorSyncer.VectorizeRecords` and batch `DuplicateRecordDetector.FindCandidatesForValues`, `ComputeThreeWayFieldMerge` and the `BaseIntegrationConnector.RunPipeline` seam (plus incremental push `'MJ: Record Changes'` and `EntityID` record-map lookup fixes), and the `SchemaPlanner`, `ChangeSetPlanner`, `PeerIdentityGate`, `PeerSyncApplier`, `PeerSyncEndpointService` (`InProcessPeerSyncTransport` + per-run `FlushDeferredForeignKeys`), `PeerSyncDoorbell`, and `MemberJunctionConnector` modules.
- d529e66: Approving a query now needs the new `Queries: Approve` authorization, granted to the Developer and Integration roles. Any user can save a query as a draft (Pending): the UI role gets Create on `MJ: Queries` and `MJ: Query Categories`. The server refuses a save that would approve a query when the user doesn't hold the authorization. The Save Query dialog saves a draft for those users and offers "approve now" to holders, and the Query Browser offers the Approved status only to users who can approve, or for a query that was Approved when the drawer opened.

  A draft (any status but Approved) run by a user who doesn't hold `Queries: Approve` must now pass the same statement screen as ad-hoc SQL, on its rendered SQL: one read statement, reading only entity base views that user reads unscoped (no row or API-key filter, no denied field, not confined by RunView's server hooks). Base tables, system catalogs, other relations and SQL the screen can't account for are refused. Approved queries, queries with `MJ: Query Permissions` rows, and holders of the authorization are not screened, unless the holder's session carries an API-key row filter. A cache check now uses a query's `CacheValidationSQL` only when the query is Approved; a draft gets fresh rows from its screened run (`no_validation`). Saving `CacheValidationSQL` needs `Queries: Approve`. A query saved by a user who can't update queries no longer logs an error when its fingerprint can't be stamped. New helpers: `UserCanApproveQueries`, `APPROVE_QUERIES_AUTHORIZATION`, `QUERY_APPROVAL_REFUSAL`, `QUERY_VALIDATION_SQL_REFUSAL`, and an optional `ApproverRule` on `ApplyApprovalRulesAsync`.

### Patch Changes

- 4feb8ad: Fix peer metadata change notices being silently dropped or stalled during concurrent background saves on SQL Server, eliminate redundant timestamp reads and `set`-notice jitter, and run the cross-server invalidation CI rig with `MJ_SERVER_ROLE=api`.
- d74bfbb: PostgreSQL fixes found by running the deterministic integration tier against PostgreSQL.
  - **A commit that PostgreSQL rolled back no longer reports success.** Once a statement fails inside a PostgreSQL transaction, `COMMIT` does not error: the server rolls the transaction back and answers `ROLLBACK`. The PostgreSQL provider now checks that reply and throws `DoomedTransactionError`, so the caller learns its writes did not persist.
  - **An aborted PostgreSQL transaction is recognized as doomed.** SQLSTATE `25P02` (`in_failed_sql_transaction`) now marks the ambient transaction doomed, as `25P01` and the SQL Server codes already did, so nested units and saves inside it refuse instead of failing with a raw driver error.
  - **Saving a record whose nullable boolean is NULL no longer reports a false concurrency conflict.** The conflict check read the caller's `null` old value as `false` but compared it with the stored `NULL` as is, so on PostgreSQL (which stores NULL where SQL Server's column default stores 0) every edit of such a field was rejected as "Concurrent modification conflict". The stored side now gets the same rule.
  - **`mj app install` and Open App migrations follow the PostgreSQL TLS and login settings.** The migration run and the metadata refresh after it now use the same `PG_SSL_*` and `PG_AUTH_MODE` resolution as `mj migrate`, through a new `SSL` option on the engine's database config. Before, both connected without TLS and failed against a server that requires it.
  - Integration checks that assumed SQL Server: `ISNULL` in a filter, `[RecordChange]` bracket quoting, a constraint lookup that compared PostgreSQL's mixed-case names in lowercase, and the list-from-query fixture's bracket-quoted SQL, which the provider now quotes.

- 447f7fa: Security hardening sweep: Data Mapper refuses templates that reach JavaScript internals (SSTI defense) and drops nunjucks function globals; HTTP Request action strips credential headers on cross-origin redirects; /media serves only passive content types inline (attachment otherwise) and adds Referrer-Policy: no-referrer; /media/upload-stage verifies the upload token before buffering the request body; REST transport now enforces API-key scopes (entity:create/update/delete, view:run, view:batch) like GraphQL, including on the entity list route; multi-tenancy header mode rejects requests that omit the tenant header instead of degrading to an unscoped session (admin roles and the system user exempt); MCP server stops accepting API keys from query strings and compares the system key in constant time; CSV export neutralizes leading formula characters in text cells (signed numbers stay as they are); user-search terms refuse structural SQL characters when a UserSearchParamFormatAPI format splices the term outside a string literal.
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [d6c032f]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [8b8b278]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/aiengine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/sql-parser@6.3.0-edge.2
  - @memberjunction/sql-dialect@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/queue@6.3.0-edge.2
  - @memberjunction/encryption@6.3.0-edge.2
  - @memberjunction/query-processor@6.3.0-edge.2
  - @memberjunction/geo-core@6.3.0-edge.2
  - @memberjunction/ai-vectors-memory@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 44b885a: Harden governed artifacts, live collaboration, public guest sharing, and agent artifact tools (`NW-1` through `NW-6` plus adversarial security & correctness fixes):
  - **Server & Database Read/Write Security**: Register `PostRunView`-protected artifact, collection, and anchored conversation entities at module load (`MJCoreEntitiesServer`, `MJServer`) and in `agent-data-policy-guard`; fail closed on non-system SQL `Aggregates` and smart-cache/differential/fast-path bypasses in `MJCore` (`ProviderBase`) & `GenericDatabaseProvider`; harden `MJCollectionEntityServer` reparenting (`CanDelete` + `oldParentId`/`newParentId` `CanEdit`), collection ancestry cascading, grantee self-delete ("Leave shared item"), owner-scoped `ListArtifactGuestShareLinks` query (with `artifact:read` API key scope enforcement), and `RealtimeClientSessionResolver` `AuthorizeSessionAccess` magic-link IDOR enforcement.
  - **Public Guest Sharing & Viewer Sandboxing (`NW-1`)**: Add `MJArtifactGuestShareLink` migration (`V202611161958`) binding Frozen `ArtifactVersion` records to native anonymous `resource-share` `MagicLinkInvite` records (`MagicLinkService`, `POST /magic-link/redeem`, RS256 JWKS `#token=` + `ResolveGuestArtifactSnapshot`, with dormant `PublicLink` marked `@deprecated` via metadata), fail-closed HMAC frozen snapshot verification (`SnapshotVerified === true` required for `.pptx` export), `ComponentArtifactViewerPlugin` server + client fail-closed gates in `GuestSnapshotMode`, dual-field `EmbeddedArtifacts` inspection/scrubbing, nonce-scoped `PrintHtmlInSandboxedIframe` (`allow-modals allow-scripts` without `allow-same-origin`), raster image/whiteboard sandboxed print, URL scheme validation in `LibraryRemoteDrivePane`, and `[GuestSnapshotMode]` offline viewer isolation across Docs, Slides, and Sheets.
  - **Agent Artifact Tools (`create_artifact` `InitialOperations` & `NW-3`–`NW-6`)**: Forward and atomically execute `initialOperations` / `InitialOperations` in `ArtifactToolManager.handleCreateArtifactTool` (both persisted and in-memory modes); enforce `ValidateEmbeddedArtifactAccess` when accepting document suggestions; wire production `RegisterServerArtifactFileBytesLoader` / `RegisterClientArtifactFileBytesLoader` and preserve `File`-mode `.xlsx` configuration metadata across suggestion/comment edits; enforce most-restrictive `ProtectedRanges` evaluation; and fix `NW-3` suggestion anchors/tabs and `NW-6` viewer initialization races (`ViewMode`, `NavigationAnchor`, Whiteboard selection/navigation).
  - **CI, Standards, Documentation & Test Coverage**: Resolve all `check:guards`, `check:standards`, `check:dynamic-replace`, `check:codegen-tail`, `check:esm`, and `mj sync validate` checks; sync Docs/Slides/Sheets tool counts (`26 / 29 / 47`); and expand unit, HappyDOM, and live integration (`IT170`, `IT171`) coverage.

### Patch Changes

- 804537f: Server principal lookups go through one ladder (active system user, else lowest-ID active Owner, else none) instead of "first Owner, else the first cached user" or an untrimmed `Type === 'Owner'` comparison against the padded column. New `GetServerPrincipal` / `ResolveServerPrincipalFrom` in `@memberjunction/generic-database-provider` and `ResolveServerPrincipal` in `@memberjunction/server`; in-process CodeGen and RSU processing skip with an error when there is no principal. MJAPI logs at startup when a provisioning setting resolves to a non-Owner. The `newUserRoles` templates are tested against the shipped default, and an integration check asserts `User.Email` is unique.
- 1f24d8a: Field-level security follow-ups. Related rows loaded with a record (`EntityRelationshipsToLoad`) now get the user's allowed-column list and Read row filter, and a relationship to an entity the user cannot read is skipped (#5982). A save or delete that fails on a database constraint, directly or in a transaction group, no longer returns the column values the database quoted, or the executed SQL, to a caller who is denied any field of the entity; a value list that does not close on its line is withheld with the rest of the message, and the server log keeps the full message (#5981). Turning `EnableFieldLevelSecurity` on reads the entity's existing field-permission rows from the database instead of cached metadata, so rules deleted out of band are recreated rather than leaving every field denied (#5988). The read ignores the entity's row cap, so re-enabling an entity with more rules than `UserViewMaxRows` works.
- 0aff9f9: Loading a record (including its relationships), checking record dependencies, and the row-level security check on a record now refuse a value for a numeric primary key that is not a number, with a clear error, instead of failing later in the database. Cleaning up geocodes after a delete and loading relationships now handle a key containing a quote, and numeric SET values in SQL Server save statements are validated as decimal/scientific number literals.
- f53f828: Saved-query metadata is no longer loaded into the metadata object by default. Providers skip the query items of the `MJ_Metadata` dataset (no SQL runs for them, and their status stays constant), so saving a query no longer refreshes metadata on every server and client. The deprecated `Queries`, `QueryFields`, `QueryCategories`, `QueryPermissions`, `QueryEntities`, `QueryParameters`, `QueryDependencies`, `SQLDialects` and `QuerySQLs` getters return empty arrays and log one warning; set `LoadQueryMetadata: true` on the provider configuration (`databaseSettings.loadQueryMetadata` on MJAPI) to restore them until 7.0. Use the same setting on every server that shares a metadata cache. Every MJ consumer of those getters now reads `QueryEngine`.

  The typed-query API (`DefineTypedQuery`, `TypedQuery`, `ComputeTypedQuerySignature`, `SetTypedQueryDriftMode`, …) moved from `@memberjunction/core` to `@memberjunction/core-entities`, and signature drift is checked against `QueryEngine`. Projects that generated typed queries for their own schema on a 6.3.0 edge build must re-run CodeGen, which now emits the new import.

  The server's metadata build no longer edits the `MJ_Metadata` dataset rows it reads: it assembles from copies, and the dataset cache freezes those rows like every other dataset's. The edited rows were being served to every client, so each cold boot downloaded every entity's fields, permissions and relationships twice (43 MB instead of 23 MB raw on a 455-entity schema). With a Redis cache configured, the two-tier cache froze those rows before the build edited them, so the server started with no metadata.

- eb27e92: Test SQL and ad-hoc SQL no longer refuse valid read-only statements as "not a safe read-only statement".
  - `StrictFragmentValidator.ValidateReadOnlyStatement` accepts a set operation (`UNION`, `UNION ALL`, `INTERSECT`, `EXCEPT`) whose branches are all read-only SELECTs. Every branch is still read and screened, a branch that is a `SELECT … INTO` is still refused, and the WHERE / ORDER BY fragment validators still refuse any set operation.
  - On SQL Server, valid syntax node-sql-parser's TransactSQL grammar cannot read is parsed through a strict-only rewrite that keeps every relation and subquery in place: `STRING_AGG(…) WITHIN GROUP (ORDER BY …)`, `INTERSECT`, `EXCEPT`, `TRY_CAST`, `COUNT_BIG(*)`, `RANGE` window frames, `LIKE … ESCAPE`, `TOP … PERCENT WITH TIES` / `TOP (n) WITH TIES`, and a leading `;`. On SQL Server and PostgreSQL, `RANGE` window frames and `OFFSET n ROW[S]` / `FETCH FIRST|NEXT [n] ROW[S] ONLY|WITH TIES` with a literal count are read the same way. The database still runs the original text, and `SQLParser`'s own output is unchanged.

- cd8e5e5: A tracked save's Record Change `FullRecordJSON` is now built in the save's own statement from the row the save returned (`@ResultTable` on SQL Server, `save_result` on PostgreSQL), not serialized from the entity in memory before the save. It costs no extra round trip.
  - The snapshot holds what the database stored: a column another server changed after this object was loaded, the new `__mj_UpdatedAt`, server-set defaults and IDs on a create, and current joined display values. Restoring a version no longer reverts another writer's change.
  - Encrypted columns are recorded as their stored ciphertext. Before, the decrypted value was written to the audit table.
  - PostgreSQL no longer stores `'` as `''` in `FullRecordJSON`.
  - Values are written as a loaded entity serializes them: date-times as UTC ISO-8601 with milliseconds and `Z` (including `datetime`/`datetime2`, which have no offset), `bigint` as a string, binary as base64, JSON columns as text, and SQL Server spatial and `hierarchyid` columns as text.
  - Entities whose save procedure returns datestamps only keep the in-memory snapshot, as do SQL Server entities with a `.` in a column name.
  - A restricted user's update reads stored values only for the fields it wrote without being able to read them; it no longer reads the rest of the row to widen the snapshot.

- d1bf1c9: RunView binds the user's row-level-security values as query parameters, so every user runs the same SQL text and the database reuses one plan per query shape (#5713).
- 0af123e: Check `TransactionGroup` updates for concurrent changes, as single-record saves already are. An update queued with `ConcurrencyCheck` of `'log'` or `'enforce'` (per save, or the provider-wide setting) now gets a locked read of its row inside the group's transaction, before any of the group's statements run; in `'enforce'` mode a conflict rolls back the whole group, `Submit()` returns `false`, and the conflicting entity's `LatestResult.ConcurrencyConflict` names the fields. Groups with checking off do no extra work, and batched submits stay batched. Grouped saves from the browser now send each update's old values, and `ExecuteTransactionGroup` checks them the way the single-record update mutation does, so a form that saves child records alongside its main record no longer silently overwrites another user's change. Adds integration test IT173.
- 38ca94f: Skip redundant JavaScript `fullRecordJSON` serialization in `DatabaseProviderBase.BuildRecordChangePayload` when the database dialect builds `FullRecordJSON` directly from the returned row, and unlock the `GenericDatabaseProvider.CanCountFromBaseTable` `COUNT(*)` fast path for safe `EXISTS`/`IN`/scalar subqueries and PostgreSQL temporal expressions (`AT TIME ZONE`, `INTERVAL`, `EXTRACT`, `DATE_TRUNC`).
- 7ad8b8a: Wave 6A server and core density improvements:
  - **Preserve `FrozenRowSerializationCache` hits across `Fields` projections (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/server`)**: Add `ProjectRowsToFieldsOptions.PreserveFrozen` and `CanonicalFieldsKey` in `ProviderBase` so read-only server wire paths (`GenericDatabaseProvider.RunViewsWithCacheCheck`) keep full-coverage frozen L1/CoW arrays untouched without cloning and memoize frozen subset-projected rows across equivalent field lists (`WeakMap`). `RunViewResolver.processRawData` indexes `FrozenRowSerializationCache` by `${entityId}|${canonicalFieldsKey}` when `Fields` is present, restoring serialization cache hits on narrow `Fields` queries while keeping default `ProjectRowsToFields` mutable for in-process callers.
  - **Uncap PostgreSQL application read-only pool & isolate ad-hoc SQL (`@memberjunction/server`)**: Separate `PostgreSQLPoolPurpose` into `'read-only'` (application `RunView*` reads sized up to `connectionPool.readOnlyMax ?? apiMax`) and `'adhoc-read-only'` (untrusted caller-supplied SQL in `AdhocQueryResolver`, `TestQuerySQLResolver`, and `GetDataContextDataResolver`, bounded at `ADHOC_READ_ONLY_MAX_CONNECTIONS = 10`), backed by separate `PostgreSQLReadOnlyPool.Pool` and `PostgreSQLReadOnlyPool.AdhocPool` handles and `GetReadOnlyProvider(..., { purpose: 'adhoc' })`.
  - **Lazy per-request `PostgreSQLDataProvider` configuration (`@memberjunction/postgresql-dataprovider`, `@memberjunction/server`)**: Add `PostgreSQLDataProvider.CanConfigureFromGlobalSync()` and `ConfigureFromGlobalSync()` mirroring `SQLServerDataProvider`, and enable `tryBuildLazyPostgresProviders()` in `context.ts` so cache/AI requests no longer eagerly construct unused RW/RO/Adhoc providers.
  - **`BGEReRanker` worker-thread isolation (`@memberjunction/search-engine`)**: Move `@huggingface/transformers` text-classification loading and ONNX inference off the main Node.js event loop into a reusable `worker_threads` worker (`BGERerankerWorkerHost`, `BGERerankerWorker`, `BGERerankerWorkerHandler`, `bgeRuntime`), with bounded candidate capping (`DEFAULT_BGE_MAX_CANDIDATES = 100`), mini-batch chunking (`DEFAULT_BGE_BATCH_SIZE = 32`), and a per-call timeout budget (`DEFAULT_BGE_RERANKER_TIMEOUT_MS = 30_000`) with automatic worker recycling and top-N fallback.
  - **Server density & streaming coalescing quick wins (`@memberjunction/server`)**: Replace the O(U) `UserCache.Instance.Users.find(...)` scan on API-key auth in `context.ts` with O(1) `UserCache.Instance.UserByID(...)`, key `AuthCache` by SHA-256 hex digest via `HashAuthToken()` in `cache.ts` instead of raw multi-KB JWT strings, and add leading-edge 25ms coalescing (`DEFAULT_STREAMING_COALESCE_MS = 25`) with ordered concatenation, `runSummary` memoization, and synchronous flush on completion/step change/progress/`Dispose` in `AgentRunStatusPublisher`.

- 1197598: Optimize MJServer per-request context initialization, cross-instance cache invalidation, O(1) user auth lookups, and long-lived server memory retention:
  - **Zero-allocation lazy per-request `ProviderInfo` + synchronous global metadata config (`@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/server`)**: Avoid eager per-request `SQLServerDataProvider` construction and `Promise.all` async metadata configuration on warm GraphQL requests via `ConfigureFromGlobalSync`, pool-level resolved view column order sharing, and automatic `DetachInvalidationListeners()` cleanup on HTTP response close.
  - **Origin session stamping & cross-instance entity invalidation (`@memberjunction/server`)**: Propagate `sessionId` via `AsyncLocalStorage` + `WeakMap` provider stamping (`ResolveOriginSessionId`) so browser self-echo suppression works for mutations executed outside `ResolverBase`, suppress read-only `Action: 'set'` cache-populate browser storms, and broadcast entity save/delete events across horizontal MJServer instances over `'entity-cache-invalidation'`.
  - **O(1) `UserCache` email/ID indexes (`@memberjunction/generic-database-provider`, `@memberjunction/server`)**: Index users by normalized email and UUID with deterministic duplicate-email ordering and blank-email diagnostics so every authenticated request resolves its `UserInfo` in `O(1)`.
  - **Eliminate `GetDataResolver` & `ResolverBase` memory leaks (`@memberjunction/server`)**: Store lightweight query summary stats (capped at 100 entries per token) instead of retaining multi-MB SQL result sets in `GetDataResolver` token history, and consolidate ~455 per-subclass `MJGlobal` entity event subscriptions into a single shared process-wide listener with TTL cleanup.

- 64cc6f4: Wave 4.3a runtime SQL and `TransactionGroup` optimizations: release database locks (`CommitGroupTransaction` / `RollbackGroupTransaction`) before `TransactionNotifications$` and `LocalCacheManager.EndEntityEventBatch`, defer transactional `GeoCodeSyncService` HTTP I/O via `RunAfterCommit`, skip redundant post-hook `CheckCreateRLS` when `BeforeSave` leaves field state unchanged, quote `UserViewID` / `UserViewRunID` GUID filters, rewrite eligible `COUNT(*)` queries to `BaseTable`, extend bound-parameter RLS to `Load` and `CheckCreateRLS` / `CheckUpdateRLSPostImage`, chunk `SQLServerTransactionGroup.BatchedSubmit` under SQL Server's 2,100-parameter ceiling, and implement `ExecuteSQLBatch` + `UNION ALL` `getBatchedServerCacheStatus` on `PostgreSQLDataProvider`.
- 3e9d745: Wave 5 backend and core performance optimizations:
  - **Zero-readback `TrackRecordChanges` (`@memberjunction/sqlserver-dataprovider`)**: Add optional `@EntityID` and `@SuppressReturn` parameters to `[__mj].[spCreateRecordChange_Internal]` and emit `@EntityID` + `@SuppressReturn=1` inside inline save/delete batches instead of allocating `@ResultChangesTable` and joining `vwRecordChanges` for discarded rows. Also terminate `TrackRecordChanges` delete statements with `;` and harden `SQLServerTransactionGroup.ScopeItemVariables` EXEC-span boundary detection.
  - **Batched `RelatedRecordCollection` request deserialization (`@memberjunction/core`)**: Preload existing child rows and pending removals in O(1) `RunView` queries per entity type (`BaseEntity.HydrateFromRow`) instead of N serial `InnerLoad` roundtrips when entities use default `InnerLoad`.
  - **Contiguous leaf-node batching in `EntitySavePlan` (`@memberjunction/core`)**: Group consecutive homogeneous `CanBatchLeaf` steps inside `ExecuteEntitySavePlan` into a `TransactionGroup` with `BatchedSubmit = true`.
  - **Savepoint-safe post-commit task coalescing (`@memberjunction/core`, `@memberjunction/generic-database-provider`)**: Add `ScheduleAfterCommit` (`coalesceKey`, `coalesceMode`: `'coalesce' | 'dedupe' | 'append'`) on `DatabaseProviderBase` / `GenericDatabaseProvider`, respecting transaction rollback and savepoints.
  - **Pure-interpolation template fast-path (`@memberjunction/templates`)**: Compile pure `{{ a.b }}` Nunjucks templates without tags, filters, or comments directly against the sandboxed member lookup helpers (`ResolveSafeMemberLookup` / `ResolveSafeRootBinding`).
  - **`UserInfo` linked entity typing (`@memberjunction/core`)**: Fix `UserInfo.LinkedEntityID` and `UserInfo.LinkedEntityRecordID` from `number` to `string`.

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
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [9532ed3]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [eb27e92]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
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
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/aiengine@6.3.0-edge.1
  - @memberjunction/ai-vectors-memory@6.3.0-edge.1
  - @memberjunction/sql-parser@6.3.0-edge.1
  - @memberjunction/encryption@6.3.0-edge.1
  - @memberjunction/queue@6.3.0-edge.1
  - @memberjunction/query-processor@6.3.0-edge.1
  - @memberjunction/geo-core@6.3.0-edge.1
  - @memberjunction/sql-dialect@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 1dd1af1: Add declarative entity lifecycle policies (`EntityLifecyclePolicyEngine` + `ServerOperationScopeManager` with state machines, per-state field-freeze rules, post-create immutability, and `'Standard' | 'AppendOnly' | 'ServerOperationOnly'` write authority), concurrency-safe scoped document auto-numbering (`DocumentNumberingEngine` + `DocumentSequenceCounter` table), batch/transaction-memoized cross-entity policies (`CrossEntityPolicyEngine` + `PreDelete` data hooks), and typed cross-app capabilities (`AppCapabilityRegistry` / `@RegisterAppCapability`).
- b332459: Implement ORM improvements across three workstreams:
  1. Server-side concurrency and delta-only `spUpdate*` / `fn_update*` bindings (`DeltaUpdates` / `databaseSettings.deltaUpdates`, default `true` with `false` kill-switch), `UPDLOCK, ROWLOCK` (SQL Server) / `FOR UPDATE` (PostgreSQL) row locking, shared `DetectFieldConcurrencyConflicts` detector, `ConcurrencyCheckMode` (`'off' | 'log' | 'enforce'`, default `'off'` server-wide and `'enforce'` on GraphQL `UpdateRecord` mutations supplying `OldValues___`), subclass-setter-routed `@JSONType` `JSONFieldBinding` flushes, and multi-level IS-A chain concurrency rollback & baseline propagation.
  2. First-class structured `CompositeFilter` support in `RunView`, `BaseEngine` (`Where()` and in-memory/local-cache slot maintenance), `FilterOf<T>()` fluent builder, parameterized `CompositeFilterSQLCompiler` (with literal compilation and FLS enforcement for `MJUserViewEntityExtended.GenerateWhereClauseFromFilterState`), and GraphQL `RunView` inputs.
  3. CodeGen-generated `TypedQuerySpec<TParams, TRow>` descriptors (`typed_query_codegen.ts`) and `RunQuery(spec, params, options)` overloads with SHA-256 signature drift detection (`typedQueryDrift: 'off' | 'warn' | 'throw'`).

### Patch Changes

- 2bf6237: Polish Citizen Agent Builder Docker runtime, audit CLI, and inactive credential decryption:
  - Fix `mj ai audit agent-run --list` (`FormatRunList`) to handle plain objects returned by `ResultType: 'simple'` when formatting as JSON, and safely normalize `Date | string` step timestamps in `AgentAuditService`.
  - Pass `-w /workspace` in `citizen-builder/scripts/query-run-history.sh` and `citizen-builder/scripts/sync-metadata.sh` so container CLI commands always resolve `/workspace/mj.config.cjs`.
  - Pass `API_PORT` and `EXPLORER_PORT` into the `mj` container, sync `GRAPHQL_URI` and `GRAPHQL_WS_URI` in MJExplorer's environment files when `API_PORT` is non-default, and display actual host ports in the container startup banner.
  - Cap SQL Server container memory (`MSSQL_MEMORY_LIMIT_MB`, default `3072`), run `mjapi` and `mjexplorer` directly under PM2 in `apps/MJAPI` and `apps/MJExplorer` so OOM exits are not masked by `turbo`, and add `globalPassThroughEnv` to `distribution.turbo.json`.
  - Suppress false-alarm `LogError` messages when decrypting fields on explicitly inactive rows (`IsActive === false` or `0`) in `GenericDatabaseProvider`.
- 87ac205: Add parameterized `RunView` support via `RunViewParams.Parameters`:
  - `@memberjunction/core`: Add `RunViewParameterScalar`, `RunViewParameterValue`, `RunViewParameters`, `RunViewParametersKey`, and `RunViewParams.Parameters`. Include canonicalized parameters in `RunViewParams.Equals` and `LocalCacheManager.GenerateRunViewFingerprint` (`prm:` segment when non-empty). Teach `FieldSecuritySQLGate` to recognize `@paramName` parameter tokens on both SQL Server and PostgreSQL dialects.
  - `@memberjunction/generic-database-provider`: Add `BindExtraFilterParameters` using `SqlTokens.Lex` and `EditSet` to rewrite `@paramName` tokens in `ExtraFilter` to dialect-native bound placeholders (`@p0` on SQL Server, `$1` on PostgreSQL) and `NamedQueryParameter` bindings (with array expansion for `IN (@list)`). Thread bound parameters through `executeRunViewCore`, `RunViewsWithCacheCheck`, `getBatchedServerCacheStatus`, `getUpdatedRowsSince`, and `IsCoalescibleCountBatch`.
  - `@memberjunction/sqlserver-dataprovider`: Support `NamedQueryParameter` and `TypedQueryParameter` lists in `ExecuteSQLBatch` and `ExecuteSQLBatchStatic` with parameter deduplication across shared `mssql.Request` batches, and forward `queryParameters` in `executeSQLForUserViewRunLogging` and `getBatchedServerCacheStatus`.
  - `@memberjunction/postgresql-dataprovider`: Exclude `@paramName` and `$1` parameter tokens from column auto-quoting in `quoteFieldNamesInToken`.
  - `@memberjunction/server`: Accept and validate `Parameters` (`GraphQLJSONObject`) on `RunViewByIDInput`, `RunViewByNameInput`, `RunDynamicViewInput`, `RunViewGenericInput`, and `RunViewsWithCacheCheck`.
  - `@memberjunction/graphql-dataprovider`: Forward `RunViewParams.Parameters` in `InternalRunView`, `InternalRunViews`, and `RunViewsWithCacheCheck`.

- 6049806: ActionEngine's execution-log saves no longer join the transaction they were queued from. With a durable submitter registered, an After\* `Durable` Entity Action runs inside the save's transaction (#6198), and ActionEngine queued its "Submitted for durable execution" log row from there. The queued save inherited the caller's transaction membership, reached SQL behind the save's COMMIT, and was rejected (`The ambient transaction ended before this query ran`), so the run left no Action Execution Log row (#6251, EA6). `BaseEntitySaveQueue` gains an opt-in `detachFromTransaction` option that runs each save through the new optional `IEntityDataProvider.RunOutsideAmbientTransaction` (implemented by `GenericDatabaseProvider`), so the write runs on the pool and commits on its own. Only ActionEngine's log queue turns it on; other queues (agent run steps, prompt runs, process run details) keep joining the caller's transaction, since their owners flush them before commit and their rows reference rows that transaction wrote.
- b2789ee: Metadata refresh reloads only what changed, and retries a failed refresh instead of escalating it to a full reload.
  - **`@memberjunction/core`.** `ProviderBase.MetadataRefreshScope()` decides, from the local and remote timestamps, whether a refresh needs nothing, only the saved-query family, or everything (with a logged reason). It replaces `PartialRefreshItemCodes()`, which stays as a deprecated wrapper. A change to an MJ_Metadata item the metadata build never reads (`Dashboards`, `Dashboard_Categories`; see `ProviderBase.MetadataBuildItemCodes`) reloads nothing, and so does a write-event refresh whose timestamps show nothing changed. `RefreshAfterMetadataMemberChange`, `RefreshIfNeeded`, `Config`'s staleness check, `backgroundValidateAndRefresh` and `preValidateAndRefresh` all use it. The dataset item list is stored beside the metadata snapshot (`___MJCore_Metadata_DatasetItems`), so a process that starts from the snapshot can also reload only the saved-query family.
  - **Retries (`@memberjunction/core`).** While metadata is loaded, a failed timestamp read, a failed scoped reload and a failed full reload keep that metadata and are retried after `ProviderBase.MetadataRefreshRetryDelaysMs` (15 s, 30 s, 60 s, 120 s, then every 5 min). A failed timestamp read never becomes a full reload. Only the third scoped failure in a row (`ProviderBase.MetadataScopedReloadAttempts`) runs the full reload. The retry shares the member-change timer, does not keep a Node process alive, and is cancelled by `CancelPendingMetadataMemberRefresh`. Every full reload logs `[Metadata] Full reload (<reason>) took <n> ms`. An explicit `Refresh()` is still a full reload, and a provider with no metadata loaded still loads everything.
  - **`@memberjunction/generic-database-provider`.** `GetDatasetByName` answers an item whose ItemFilter is exactly `1=0` with an empty, successful result and runs no SQL for it. The scoped metadata reload sends `1=0` for every item it does not reload, and each of those items used to run its own empty `SELECT` on its own pool connection.

- 7ace3ee: Searching for a phrase in double quotes now finds it on entities searched with LIKE. Agents quote their searches (`"Executive Steering Review"`), and the LIKE path matched the quote marks as text, so it returned nothing. A new `UnwrapPhraseQuotes` helper in `@memberjunction/global` drops one pair of straight or curly double quotes wrapping the whole term; a quote inside the term stays literal, and quotes around nothing but whitespace are left as typed. The built-in predicates (Contains, BeginsWith, EndsWith, Exact) search the unquoted term, a `UserSearchParamFormatAPI` format still gets the term as typed, and the full-text path is unchanged. Entity search scores and length-checks the term the same way, so a quoted one-word query no longer drops every row it fetched, and `"a"` counts as one character.
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [0ebebfe]
- Updated dependencies [16ac431]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6c6f0dc]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [66fcfde]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/aiengine@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/sql-dialect@6.3.0-edge.0
  - @memberjunction/query-processor@6.3.0-edge.0
  - @memberjunction/sql-parser@6.3.0-edge.0
  - @memberjunction/ai-vectors-memory@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/encryption@6.3.0-edge.0
  - @memberjunction/queue@6.3.0-edge.0
  - @memberjunction/geo-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- dfe40a4: Binary fields work end to end, and persisted embeddings gain a binary float32 copy that loads about 14× faster than the JSON one.

  **Binary fields (varbinary / binary / image on SQL Server, bytea on PostgreSQL).** Previously a binary column reached `BaseEntity` as whatever the driver returned. A Node `Buffer` then serialized over GraphQL as `{"type":"Buffer","data":[…]}`, and saves wrote the base64 text into the column. Now a binary field's value is a **base64 string** everywhere above the database: in `BaseEntity`, every cache, RunView results and the GraphQL wire. Providers convert at the boundary. SQL Server binds a `0x…` hex literal, PostgreSQL binds a `Buffer`, and rows read back become base64, including rows returned from a transaction group save. CodeGen now declares a length-less `varbinary` parameter as `varbinary(MAX)`; it used to emit `varbinary`, which T-SQL truncates to one byte. Generated getters document the encoding, and generated forms skip binary fields.
  - **`RunView` omits binary fields by default.** Set `IncludeBinaryFields: true`, or name a binary field in `Fields`, which sets it for you. The flag is part of the cache fingerprint, so the two shapes never share an entry. A single-record `Load()` always includes binary fields. Engine configs take `IncludeBinaryFields: true | 'DatabaseProviderOnly'`; the second loads binary fields only in server processes.
  - **Validation.** Saving a value that is not canonical base64 into a binary field fails `Validate()` with a message naming base64. A value whose decoded length exceeds a fixed-length column also fails.
  - **`@memberjunction/global` codecs.** `BytesToBase64` / `Base64ToBytes` / `TryBase64ToBytes` pick the fastest host implementation: native `Uint8Array.fromBase64`, then Node `Buffer`, then `atob`. On Node, validation is fused into the decode and is fuzz-tested to accept exactly what `IsValidBase64` accepts. `Float32VectorToBase64` / `Base64ToFloat32Vector` handle little-endian float32 vectors. `ReplaceByteArraysWithBase64` makes any raw query row JSON-safe.

  **Binary vector columns (migration `V202610021716`).** These nullable `varbinary(MAX)` companions of the JSON vector columns are added:
  - `EntityRecordDocument.VectorBinary`
  - `EmbeddingVectorBinary` on `AIAgentNote`, `AIAgentExample`, `Query` and `Tag`
  - `Component.FunctionalRequirementsVectorBinary` and `Component.TechnicalDesignVectorBinary`

  Every writer now fills both columns: `BaseEntity.GenerateEmbedding*` (new optional binary field parameter), the note, example, component, query and tag entity servers, `TagEngine`, and the entity vectorizer (`EntityVectorSyncer`). Readers prefer the binary column through the new `ReadStoredVector` and `DecodeVectorBinary` in `@memberjunction/ai-vectors-memory`, and fall back to JSON for rows written before the column existed or for invalid binary values. The readers are `SimpleVectorServiceProvider`, `SimpleVectorDatabase` (new `binaryVectorField` ProviderConfig key), `AIEngine`, `TagEngine`, `TagHealthJob`, `QueryEngineServer` and clustering. For 20,000 × 1,536 vectors, decoding takes 0.28 s, against 3.9 s to parse the JSON.

  Fixes found along the way:
  - Clustering no longer counts a binary-only row as having no vector.
  - A note, example or tag whose stored JSON vector is malformed is now dropped from the in-memory index instead of throwing.
  - A PostgreSQL transaction group post-processes each row with its entity's own provider rather than the process-global one.

- dde482c: A client's `BypassCache` now reaches the database on the smart-cache-check transport.

  `BaseEngine.Config(true)` in a browser could not escape a stale server cache slot. A `RunView` that
  asks for `BypassCache: true` alongside `CacheLocal: true` is routed down the smart-cache-check
  transport, and that transport never carried `BypassCache` — the client omitted it from its input map
  and the resolver omitted it from the params it handed the provider.

  The omission **inverted** the caller's intent rather than merely losing it. A bypassing param is
  ineligible for a cache status, so none is attached — and a missing `cacheStatus` is also how "the
  client has nothing cached yet" arrives, which is the server's cue to answer from its OWN cache
  without touching the database. So the strongest available "read true database state" landed on the
  one path most likely to avoid one, and a slot left stale by a missed invalidation could not be
  escaped from a client until the process restarted. The field's own documentation says the opposite
  ("the query always hits the database"), as does the GraphQL input type this transport already uses
  ("the pre-check cache lookup is skipped").

  The write half was already correct (`runViewCacheEligible` begins with `!param.BypassCache`), so a
  bypassing result was never stored — only the read was wrong, which is why it looked consistent from
  every individual vantage point.

  Fixed at all three sites: the client sends the field, the resolver forwards it, and a bypassing item
  skips the server-cache consult and goes to the database. No schema change was needed — the input type
  has always declared it.

  This is the third field found missing from the same pair of maps, after `Aggregates` (B40) and
  `DataSource`. The new resolver tests pin all three, so a fourth omission fails in CI rather than in a
  consumer's UI.

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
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

- 4c0eaec: Local embeddings move to `@huggingface/transformers` 4.3.1 and can switch models safely; EmbeddingGemma 2 is available as an opt-in model.
  - `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` names the local model every process embeds with (default: the highest-PowerRank active local model). Agent note, example, tag and query indexes leave out vectors from other models, a save re-embeds such a row, and the new "Re-embed Local Vectors" action moves them all.
  - Embedding calls take an optional `inputType` (`'query' | 'document'`); Cohere and Bedrock map it natively, and catalog prefixes come from `ModelConfiguration.Embedding`. `LocalEmbedding` batches, honors `dimensions`, truncates to the catalog's `MaxInputTokens`, and sizes ONNX Runtime's thread pool to the CPUs the process may use (in a 2-CPU container, queries were about 10× faster).
  - A failed embed now returns `null` from `AIEngine.EmbedText` instead of an empty vector.

  **Upgrade notes:**
  - After upgrading, run `mj ai actions run -n "Re-embed Local Vectors" --param "Force=true"`, then restart the MJ server processes. The new runtime changes all-mpnet-base-v2's vectors (about 0.95 cosine on Linux x64) under the same model ID, and long texts are now truncated at `MaxInputTokens` (256 tokens for all-MiniLM-L6-v2, matching sentence-transformers).
  - A `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` that names no active local model turns local embedding off, with an error. An inactive model is no longer picked as the default.
  - TagEngine embeds with the default local model whenever one exists, even if the "Tag Semantic Matching" prompt names a hosted model.
  - `LocalEmbedding` honors a vector index's `Dimensions`: a value above the model's size now fails instead of being ignored.
  - The GraphQL `EmbedText` mutation's `modelSize: 'medium'` now means the default local model.
  - `LocalEmbedding` no longer reads the `useQuantized` / `localURL` settings or `TRANSFORMERS_LOCAL_URL`; it always loads the 8-bit weights.

- 96c44bf: `mj sync push` writes SQL that works on any database, and handles deletes and `@file:` changes correctly.
  - A value that came from an `@lookup`, as a primary key or a foreign key, is captured as a subquery on its natural key instead of this database's ID, so Metadata_Sync migrations update the right row everywhere (#5626, #3619).
  - `--formatAsMigration` rewrites every schema declared in `schemaPlaceholders`, so Open App migrations call core procedures in the core schema (#3618).
  - Deletes run in true dependency order regardless of file order, and a row a cascade already removed is skipped with a warning (#4935).
  - `--incremental` notices when only an `@file:` target changed (#4190). Stored checksums predate this, so the first `--incremental` push after upgrading processes the whole tree once.
  - New `sqlLogging.escapeFlywaySyntax` escapes `${...}` in string data of a plain (non-migration) log; a migration-formatted log always escapes.
  - A seed whose primary key misses but whose natural key matches an existing row fails with a message naming that row; the CodeGen-granted permission seeds are now keyed by natural key (#4400).
  - Template parameter extraction never marks `_`-prefixed system variables as required (#5156).

- 7e57b48: Support `CloneContext` across the MemberJunction stack (§10.2, §10.3, §15):
  - Add `Clone` to `RecordChange.Source` CHECK constraint and add nullable `ChangeContext` nvarchar(max) column.
  - Declare `IRecordChangeCloneContext` and `IRecordChangeContext` JSONType interfaces with `@lookup` metadata.
  - In `@memberjunction/core`: Add `CloneContext` interface, `RecordChangeSource = 'Clone'`, and `CloneContext` methods on `BaseEntity`; add structured `ChangeContext` serialization on `DatabaseProviderBase.BuildRecordChangePayload`.
  - In database providers (`GenericDatabaseProvider`, `SQLServerDataProvider`, `PostgreSQLDataProvider`): propagate and persist `Source='Clone'` and `ChangeContext` across saves, deletes, and IS-A child/sibling updates. `ChangeContext` is written only when a change carries one, so tracked writes keep working on a PostgreSQL database that doesn't have the column yet.
  - Clone context is set only on the server, by the record-cloning engine. It is deliberately not part of the GraphQL mutation inputs: a client-supplied context would let any caller stamp fabricated clone lineage into Record Changes.
  - In `@memberjunction/server`: an update now applies only the client's field values, not the `OldValues___` / `RestoreContext___` blobs or fields the user may not read.
  - In `@memberjunction/server`: on an entity that doesn't track record changes, an update loaded the client's old values as sent, so date old values (epoch milliseconds on the wire) became Invalid Dates and unchanged date fields read as edited. They are now typed like the field, as the OldValues comparison already did.
  - In `@memberjunction/server`: an update to an `MJ: Record Changes` row always loads the stored row first, so its Comments-only rule compares against the real values rather than client-supplied old values.
- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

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

- 369e229: Developer can create and update MJ: Row Level Security Filters. Sync push reloads metadata inside its transaction. An IS-A parent's delete returns, a new record does not load a missing child row, the GraphQL provider does not send a second delete, and a parent built by its child stays linked. The chat area accepts ReadOnly. A dialog manages its focus, names itself when it has no title, and leaves Tab inside a modal or an open dropdown or calendar above it. Tab that a dropdown or calendar hands back at the first or last stop wraps inside the dialog, and a dialog that does not trap focus does not let the dialog under it take the page's Tab. A host publishes an in-progress agent turn's live status through AgentRunStatusPublisher, including the completion when a background run fails before it has a run. A reply that finishes before the chat shows it completes without loading the conversation again.

### Patch Changes

- 3b0e8db: Abstract `SaveReturnMode` return-context resolution (`SaveReturnContext`, `ResolveSaveReturnContext`, `GetDatestampSelectColumnsSQL`) into `GenericDatabaseProvider` and expose the dialect-specific `ProjectSaveCallToDatestamps` hook implemented by both `SQLServerDataProvider` and `PostgreSQLDataProvider`.
- 39b35f1: Real-time task graph workflow UX, continuation synthesis with step outputs and artifacts, single-step delegation folding, per-user runnable agent directory & task graph validation, and a redesigned AI Agent Workflows & Tasks Command Center (#5878).
  - **Single-step task graph folding (`@memberjunction/ai-agents`).** `LoopAgentType.DetermineNextStep` automatically folds single-node `Tasks` emissions with no dependencies into an in-turn `Sub-Agent` step (`terminateAfter: false`) so single-agent delegations complete in a single conversation turn without spawning a background task graph, while preserving durable `Tasks` execution for multi-step (`2+` node) workflows. When an orchestrator with `ArtifactCreationMode = 'Never'` or `'System Only'` delegates a folded step to a specialist agent that produces artifacts, `AgentRunner.ProcessAgentArtifacts` resolves the specialist's `DefaultArtifactTypeID` and creation mode so deliverables are persisted and attached to the conversation message.
  - **Per-user runnable agent directory, pre-submission task graph validation, and sub-agent workflow propagation (`@memberjunction/ai-engine-base`, `@memberjunction/aiengine`, `@memberjunction/ai-core-plus`, `@memberjunction/ai-agents`, `@memberjunction/task-graph`, `@memberjunction/server`).** `AIEngineBase.GetUserRunnableAgentDirectory(user)` caches a per-user directory of active top-level agents permitted by `CanUserRunAgent`, invalidated on agent and permission changes. `BaseAgent` preloads `availableAgentCount` / `availableAgentDetails` into prompt templates, validates `Tasks` step targets before submission (converting unknown or restricted agent/action references into a self-correcting `Retry` step with the user's permitted agent list), propagates `conversationDetailId` and `Paused` workflow-awaiting state from sub-agents (`Workflow Planner`) to parent runs (`Sage`), includes `agentRun.Message` in sub-agent result markdown, and settles/reinvokes ancestor runs along `ParentRunID` in `TaskGraphDispatcher` and `TaskGraphContinuationDeliverer`.
  - **Live task graph telemetry, isolated step artifact persistence, and adaptive continuation delivery (`@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/conversations-runtime`).** `TaskGraphAgentRunner` resolves the originating `ConversationDetailID`, passes `inputArtifacts: []` to isolate task-graph step runs from earlier conversation turn artifacts, and forces `behavior: 'create-new'` when persisting step deliverables so sibling/prior artifacts are never overwritten as `v2`. `AgentRunner.ProcessAgentArtifacts` infers `Research Content` (`report.html`) and extracts `report.name` / `report.description` / `synthesis.executiveSummary` for report-producing specialist steps. `TaskGraphContinuationDeliverer` strips inherited upstream keys from merged `OutputPayload`s, updates the originating workflow message in-place when no intervening messages were sent (`origin.IsLatest`), or posts a bottom continuation reply linked via `ConversationDetail.ParentID` when intervening messages were sent while the workflow ran.
  - **First-class inline Workflow Execution Card, Workflow Context Header, & real-time chat reconciliation (`@memberjunction/ng-conversations`).** `ConversationChatAreaComponent` and `MessageItemComponent` reconcile live `TaskGraphProgress` frames in place, deduplicate parent container tasks from executable step rows, strip inherited upstream payload keys from step summaries, and render a relational `.workflow-continuation-banner` (`Completed workflow · <Name> · View workflow ↑`) on bottom continuation replies that scrolls to and highlights the originating workflow turn.
  - **AI Agent Workflows & Tasks Command Center (`@memberjunction/ng-conversations`, `@memberjunction/ng-tasks`, `@memberjunction/ng-explorer-core`).** Redesigned `TasksFullViewComponent` with a 5-metric KPI telemetry ribbon, instant search and status/agent filters, a **Workflow Cards** DAG view, a second-resolution **Execution Timeline & DAG** waterfall view, and a slide-over **Step Inspector Drawer** with one-click navigation back to the originating conversation.

- e8b240f: `RunViewsWithCacheCheck` sends only the changed rows (`differential`) to a client whose cached copy of a change-tracked entity is older than the server's cached copy, instead of the full cached result. Entities without record-change tracking still get the full cached copy.
- 7be1684: fix: commit and rollback run inside the SQL Server provider's serial SQL queue, and the metadata dataset is read on the pool regardless of the ambient transaction

  `SQLServerDataProvider` drained its instance SQL queue and then committed, leaving a microtask window in which a query enqueued after the drain could still race the handle — `ENOTBEGUN` for a caller that fired without awaiting, and `EINVALIDSTATE` / `ECLOSE` when the framework's own debounced metadata refresh was the concurrent caller. Commit, rollback, and the rollback that abandons a handle after a failed commit are now items in the same strictly serial queue, so ordering is the queue's: everything enqueued before them has finished, everything after runs after. A query bound to a handle the provider owns is rejected with a message naming the cause — instead of reaching mssql as `ENOTBEGUN` on a finished handle — whenever that handle has committed, rolled back, or been doomed by a failed commit by the time the query reaches the front, including a query a caller issues on a handle it kept after the commit completed. A query on an explicit handle a caller passed in is never subject to that check. The provider no longer depends on `uuid`. Closes MJ#4454.

  `ExecuteSQLOptions` and `ExecuteSQLBatchOptions` gain `ignoreAmbientTransaction`, honored by both providers: the statement runs on the pool even while an ambient transaction is open. `GetDatasetByName` and `GetDatasetStatusByName` set it for `MJ_Metadata` only — that dataset is loaded by a timer-driven refresh that is not part of any caller's unit of work — while every other dataset keeps joining the ambient transaction so a caller that writes and then loads inside one transaction still sees its own rows. Closes MJ#4514.

- 3bace5a: - **Optimistic concurrency & non-overlapping field merge (`ResolverBase.TestAndSetClientOldValuesToDBValues`)**: Reject conflicting overlapping concurrent field edits where `ClientNewValue !== DBValue` with `CONCURRENT_MODIFICATION_CONFLICT` after logging `SAVE_INCONSISTENCY` to `MJ: Error Logs`, allow idempotent concurrent writes to the same value, and preserve concurrent database modifications on non-overlapping fields instead of overwriting them with stale client values. The conflict comparison ignores representation drift: JSON strings are compared by canonical content, and `datetime` / `smalldatetime` values are compared at the column's resolution, so a cosmetic rewrite or a sub-tick timestamp difference is not a conflict. Encrypted fields the API never decrypts (`AllowDecryptInAPI === false`) are left out of the comparison, because a client only ever holds the sentinel or fresh ciphertext for them; an echoed sentinel or unchanged ciphertext in the new values is dropped rather than written. Conflict diagnostics replace every encrypted field's values with the sentinel before they reach the console, the error log or `MJ: Error Logs`.
  - **Multi-user WebSocket entity message routing (`ResolverBase.ListenForEntityMessages`)**: Track active sessions dynamically per entity type so status updates fan out to every active matching session rather than closing over only the first caller's `userPayload`/`pubSub`, while still emitting CloudEvents once per event.
  - **Ciphertext-preserving cache & zero decrypt-then-re-encrypt API reads**: Persist pre-decryption ciphertext in `LocalCacheManager` / Redis across `RunView`, `RunViews`, `RunViewsWithCacheCheck`, and `GetDatasetByName`, materialize decrypted rows on in-process cache hits, keep the ciphertext copy when an external entity's rows are narrowed by field-level security, guard against plaintext `BaseEntity` `save` cache writes, skip `Decrypt()` + `Encrypt()` for `AllowDecryptInAPI === false` fields on GraphQL reads (`PreserveRestrictedApiCiphertext`), and apply `ArrayFilterEncryptedFieldsForAPI` on `RunViewResolver.RunViewsWithCacheCheck` stale and differential responses.
  - **Update response carries every loaded field (`GraphQLDataProvider.Save`)**: the update mutation's selection set now requests all loaded non-binary fields, not only the dirty ones, so a concurrent change the server preserved on an untouched column reaches the client entity instead of leaving it stale until the next load. The input stays delta-only.
  - **Integration bundles for the three fixes (`@memberjunction/integration-test-suite`)**: IT158 optimistic concurrency across two GraphQL sessions, IT159 entity status push fan-out over two WebSocket sessions, IT160 encrypted field reads over GraphQL (miss and server-cache hit), and IT161 ciphertext at rest in the RunView cache. All four are mutation-gated members of the deterministic suite.
- a9344ad: The Create row-level-security check now projects NULL fields into its candidate row, as the Update post-image check already does.

  `CheckCreateRLS` left NULL fields out of the synthetic row it tests the filter against, so a create filter that references a nullable column the new row leaves NULL failed with `Invalid column name` instead of evaluating. Example: a create filter `OwnerUserID = '{{UserID}}'` on `MJ: Projects` turned "save a shared folder" (OwnerUserID NULL) into a SQL error rather than a clean "Access denied", and a filter with an `OwnerUserID IS NULL` branch could never pass. NULLs are now emitted as typed `CAST(NULL AS <type>)`, and the now-unused `includeNulls` parameter on `BuildRLSSyntheticRowProjections` is removed.

- fcf8e1c: A value encrypted with a key this install doesn't have now logs one warning per key instead of an error on every load.

  An app can ship values already encrypted with its own key, an MJ Encryption Key whose material only some installs are given (say, an environment variable). On an install without that key, every load of every such row logged `Failed to decrypt field …`, at MJAPI startup too, because the credential engine loads all credentials.
  - **`EncryptionKeyUnavailableError`** (code `ENCRYPTION_KEY_UNAVAILABLE`). `EncryptionEngine` throws it when reading a key fails and the key's source reports it doesn't hold the key (`KeyExists` is false), for example an unset environment variable. Any other failure is thrown as before. The check runs only after a failed read, so a remote key source costs nothing extra on the normal path.
  - **`IsEncryptionKeyUnavailable(err)`** checks the code rather than the class, so it still works when two copies of the package are loaded. **`ReportEncryptionKeyUnavailable(err)`** logs one warning per key per process, naming where the key is looked for.
  - **Decrypt on load** (`GenericDatabaseProvider`) and **API decryption** (`ResolverBase`) report an unavailable key once and leave the value as it was: still encrypted on load, the encrypted sentinel in an API response. Other decrypt failures are still logged as errors.

- f65fec7: Enable durable `WorkQueue` Database transport by default in `MJServer`, defer `NotifyPublished` and `KickTaskGraphDispatchers` onto `RunAfterCommit`, add `ExhaustionBehavior: 'DeadLetter' | 'Discard'` for ordered partitions, and enlist `DurableEntityActionRegistry` submissions atomically inside `entity.Save()`'s SQL transaction.
- a6f8c1c: Fix a race condition between background metadata reloads (`ReloadMetadata` / `GetAllMetadata`), cascade deletes on parent entities (`CascadeDeletes = true`), and dataset caching that could leave stale pre-delete row counts in `LocalCacheManager` and `DatasetCache`.
- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- bc0503a: Log, server-side, why a saved-query run was refused across all single and batch (`RunQueriesWithCacheCheck`) authorization gates. Three authorization paths end in the same caller-visible message (`User does not have permission to run query 'X' (ID: …)`) with nothing to tell them apart — the query's role list, SQL the field-security gate could not read, and a field-security violation. Only the field-security case logged anything previously, and only at `verboseOnly`. The refusal returned to the caller is unchanged; this adds the operator's copy, naming the reason, the query's required roles, and the count and names of roles loaded for the user.
- f48dffc: fix: a failed metadata dataset read no longer replaces loaded metadata with an empty set, and a member-change refresh waits for the ambient transaction

  `GetDatasetByName` treated a thrown data batch as an empty result: every uncached item reported Success with zero rows, the empty rows were written through to the cache, and for `MJ_Metadata` the provider installed a metadata cache with no entities, after which every `EntityByName` in the process failed until restart. A batch failure now fails the affected items and the dataset, carrying the error in `Status`, and caches nothing. `GetAllMetadata` additionally refuses an `Entities` item with no rows, keeping the metadata already loaded. The debounced refresh that runs after a write to a metadata-member entity is timer-driven and could fire while the same provider was committing an ambient transaction, putting the metadata batch on the transaction's connection alongside the COMMIT (tedious `EINVALIDSTATE` / `ECLOSE`, never retried); it now waits for the transaction to end and runs on the pool. Fixes MJ#4486; the residual commit window itself remains MJ#4454.

- a0db1fb: `mj sync` keeps `@env:` references on pull, adds `pushWhen` and `@env:VAR?optional`, and fixes pull, push and validate defects.
  - **Pull keeps `@env:` references.** A file value written as `@env:VAR` keeps the reference after `mj sync pull` under `merge` and `overwrite`, also with `--multi-file`: in a field, inside JSON fields (and their `@file:` JSON side files), in `@lookup:` criteria and create fields, in `collections`/`embeds`/`extension` items, and in `primaryKey`. The resolved value (often a secret) is no longer written into the file. When `VAR` is set and differs from the database, pull warns without printing either value. Pull finds an existing record by the key variable's value. When a top-level record's key variable is not set, pull stops before it writes any file; for a child record's key, it stops with an error that names the file and the variable. Pull also stops before it writes any file when a record file in the folder cannot be read, so it never writes that file's records again as new files.
  - **`pushWhen`.** An entity folder's `.mj-sync.json` can set `"pushWhen": "@env:VAR"`. Push runs over the folder only when `VAR` is `true` or `1`; otherwise it skips and logs the folder and does not fail. `--format=json` lists skipped folders in `data.skippedDirectories`.
  - **`@env:VAR?optional`.** When `VAR` is not set, push leaves the field out of the save and warns, and still pushes the rest of the record.
  - **Fix:** `mj sync pull --merge-strategy`, `--preserve-fields` and `--exclude-fields` were accepted and ignored. They now override the folder's pull settings for the run.
  - **Fix:** `mj sync push --dir=<entity folder>` failed with "No entity directories found". It now pushes that folder, with root settings from the nearest parent root `.mj-sync.json`. `mj sync validate --dir=<entity folder>` now validates that folder (before, it validated only its subfolders).
  - **Fix:** `mergeStrategy: "skip"` rewrote files and counted them as updated. It now leaves them alone and counts them as skipped.
  - **Push does not print `@env:` values:** the verbose diff and the change report show `<hidden>` / `<from @env:VAR>`, and save errors show `<from @env:VAR>` for values of 6 or more characters. In a SQL Server SQL log, push leaves env-sourced fields out (`-- <Entity>.<Field>: not recorded, value comes from @env:VAR`); a replayed create then gets the column default, or fails if the column is NOT NULL with no default. Push warns, with names only, about what it cannot leave out (an env-sourced primary key, a value still in the log, other providers' logs). On create, a `primaryKey` written as `@env:VAR` stays in the file when the database saved the variable's value as the key. Push resolves an `@env:` `primaryKey` of a `collections` child and of a record to delete.
  - **`?optional` in `@lookup:`** is an error in validation and push.
  - **`mj sync watch`** chooses folders as push does, honors `pushWhen` and `?optional`, resolves an `@env:` primary key, matches field names without case as push does (and sets a virtual property such as `TemplateText` as written), and masks `@env:` values in its output. When one file fails, watch prints the error and goes on watching. Its SQL log leaves env-sourced fields out of the SQL statements, but the record-change data in that log can hold the old database value of an env-sourced field.
  - **Fix:** push and watch now apply `.mj-folder.json` defaults, from the sync root down to the record file's folder (a deeper folder wins; any `.mj-folder.json` wins over the entity's `.mj-sync.json` defaults). An unset `?optional` variable in a default skips that default. Validation no longer asks for `entityName` in `.mj-folder.json`.
  - **Fix:** `--update-existing` / `--create-new` (and their `--no-` forms) now reach the pull. `--multi-file` does not use them.
  - **Fix:** `--multi-file` reads an empty target file as no records. With `--since`/`--incremental` it removes the entries of soft-deleted records from the file, and no longer deletes the whole file when a deleted record's `Name` equals the file name.
  - **Fix:** with `--incremental`, a record whose lookup push deferred now gets its deferred fields saved. The record keeps its earlier checksum in the file, so each later `--incremental` push checks it again until the record changes. A deferred child finds its `@parent:` record from the main pass.
  - **Fix:** `mj sync validate` now honors the root `ignoreDirectories` and reads the record files the way push finds them (before, it found none from the usual working folder). Two entries for the same record that set a field to different values are an error that gives the `path:line` of each entry. A `@template:` value is an error, because push does not support it. Because validation now checks record files, `mj sync push --ci` can stop on errors that earlier versions did not find (unknown fields and top-level keys, a `__mj_` field or the primary key in `fields`, `@template:`, `?optional` in `@lookup:`, missing `@file:` targets, conflicting entries); fix the files or use `--no-validate`. A read-only field that push ignores, such as a joined display field that pull writes, is a warning that names `pull.ignoreVirtualFields` for a virtual field and `pull.excludeFields` for another field. Validation matches field names without case, as push does.
  - **`@memberjunction/generic-database-provider`:** `SqlLoggingOptions.TransformStatement` rewrites each statement before the SQL log session reads or prints it.
  - **Fix:** `mj sync watch` sees file changes again. It watches each entity folder and picks the record files push reads (`filePattern`, default `*.json`, dot files included, no `.mj-*.json` files) and `.md`/`.txt`/`.html`/`.liquid`/`.sql` files itself, because chokidar 5 does not support glob patterns. A change event for the content watch itself just wrote is ignored, so one edit gives one sync.
  - **Fix:** `--multi-file` pull also finds an existing record in the folder's other record files, so it keeps that record's `@env:` references instead of writing the database value.
  - **Fix:** pull leaves out a read-only field whose database value holds the value of an `@env:` reference in the record file (for example a key path built from an `@env:` key; a UUID matches without case), and removes such a field that the file already holds, with `merge` too.
  - **Fix:** push and watch leave the SQL-log SET line of a field skipped for an unset `?optional` variable out of the log, by name, so a full-row save does not log the field's database value.
  - **Fix:** push's error for an unset `@env:` variable names the record file with the line where the record starts, the entity and the field (for a composition child, its path such as `collections.Lines[0].fields.Name` and its entity; no line for a file that uses `@include`).

- 630bb88: Record creates in the SQL log as create-or-update guarded on the primary key (MemberJunction/MJ#4503). The consolidated Metadata_Sync migrations are recordings of `mj sync push`, and a push creates rows with the fixed primary keys from `metadata/**`; replaying an unguarded `spCreate` on a database where a push already created the row failed on the primary key, which is what stopped the CDP upgrade to 6.1.1. SQL Server's logged form of a create is now `IF NOT EXISTS (row with this PK) EXEC spCreate ELSE EXEC spUpdate` with the same named argument list, so a replay converges an existing row to the recorded content (release-owned metadata is overwritten, not skipped). Entities without a generated update proc get the guard with no ELSE branch. Executed SQL is unchanged.

  Two things to know. Convergence has one narrow exception: a NOT NULL column with a non-NULL default whose value is left unset on the recording (uniqueidentifier defaults such as `AIAgent.OwnerUserID`) keeps its existing value on the update branch instead of taking the default. And because the logged text of a create now contains both proc names, a SQL-logging filter pattern such as `*spUpdateX*` also matches that entity's creates; in-repo configs already pair the create and update patterns. The record-change-free form is now offered to the logger for every save, not only for entities that track record changes, so the guard reaches every recording; the logger tags a statement "(core SP call only)" only when the logged text differs from what ran.

- dae1d31: Omnibus Core, AI/MCP/Agent & Angular Performance & Resource Optimization (Waves 1–3):
  - **Wave 1 (Core Data Access, Server Resolvers & Caching)**:
    - `MJ-CORE-6`: Collapse multi-query `RunView` execution (`viewSQL`, `countSQL`, `aggregateSQL`) into a single `ExecuteSQLBatch` call in `GenericDatabaseProvider`.
    - `MJ-CORE-9`: Resolve `UserView` metadata through `UserViewEngine.Instance` in `ResolverBase` / `RunViewResolver`, pass pre-resolved `ViewEntity` into `RunViewParams`, and reuse a single `Metadata` instance across `ArrayFilterEncryptedFieldsForAPI`.
    - `MJ-CORE-5`: Parallelize `BaseEngine` dataset item entity hydration (`Promise.all`), maintain `_datasetItemMappings` for in-place `AutoRefresh` on dataset-loaded configs, enable `AutoRefresh: true` on `TemplateEngineBase`, and validate Nunjucks compiled template cache against `sourceText`.
  - **Wave 2 (AI, Agents, Prompts, Vectors, MCP & A2A)**:
    - `MJ-AI-5` / `MJ-AI-6`: Replace dynamic `await import('stream')` with static `Readable` import in `MCPServer`, cache compiled `ToolConfig` entries and Zod schemas across sessions (`GetOrBuildCompiledToolConfigs` / `ClearCompiledToolCache`), and route tool handlers through the active request's `SessionContext`.
    - `MJ-AI-7`: Default `EntityVectorSyncer` `delayTimeMS` to `0`, parallelize `saveEntityRecordDocument` with bounded concurrency (`10`), and use `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-8`: Thread `provider?: IMetadataProvider` through `RerankObservabilityOptions` and save observability PromptRuns with `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-9`: Support single-INSERT pre-completed `AIPromptRun` steps (`completed` option on `createStepEntity`) and coalesce streaming progress chunks at 35ms intervals.
    - `MJ-AI-10` / `MJ-AI-11`: Parallelize `AgentPreExecutionRAG` scope searches (`Promise.all`), isolate `AgentRunWatchdog` sweeps per run (`{ provider, contextUser }`), and pause the watchdog interval when zero runs are active.
    - `MJ-AI-12` / `MJ-AI-13`: Replace 500ms SSE polling in `A2AServer` with event-driven `TaskStore.Subscribe` / `Notify`, cache the discovery `AgentCard`, and wire `TaskStore.CancelTask` (`AbortController`) to `AgentOperations.executeAgent()`.
    - `MJ-AI-14`: Short-circuit `ActionEngineServer.SnapshotInputParams` in $O(1)$ when execution logging is disabled and reuse a single `ClassFactory` action instance per `RunAction` lifecycle.
  - **Wave 3 (Angular Change Detection, Leaks & Algorithmic Hotspots)**:
    - `MJ-NG-4`: Add `ChangeDetectionStrategy.OnPush` and explicit `ChangeDetectorRef.markForCheck()` across `JoinGridComponent`, `SearchSuggestComponent`, `ArtifactTypePluginViewerComponent`, `ActionFormComponent`, `AIPromptFormComponent`, and Explorer AI/Communication dashboards (`AutotaggingPipelineResourceComponent`, `ExecutionMonitoringComponent`, `ModelPromptPriorityMatrixComponent`, `TagsResourceComponent`, `CommunicationMonitorResourceComponent`, `CommunicationLogsResourceComponent`, `CommunicationRunsResourceComponent`).
    - `MJ-NG-5`: Fix timer/listener/subject leaks across `MJNotificationsService`, `MessageListComponent`, `UserNotificationsComponent`, `ActionFormComponent`, `AIPromptFormComponent`, `AutotaggingPipelineResourceComponent`, and `ExecutionMonitoringComponent`.
    - `MJ-NG-6`: Pre-index and memoize hot template/filter/render paths in `ConversationChatAreaComponent`, `WhiteboardBoardComponent`, `EntityDataGridComponent`, `DataExplorerDashboardComponent`, and `MCPDashboardComponent`.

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

- cf6aee6: PostgreSQL: a saved view's WhereClause now gets the same platform rewrite as `ExtraFilter` before it runs. The filter builder saves WhereClauses in SQL Server syntax (`[Field] LIKE '%x%'`), so every filtered saved view run server-side failed on PostgreSQL with `syntax error at or near "["`. That broke Save View as List, saved views as List Operations sources, and Refresh List From Source. The balance check now reads the rewritten clause, the text that actually runs. No change on SQL Server.
- 7e72c86: Phase 2 fresh efficiency and quality audit across Core Data Primitives, Task Graph Engine, AI Agent Runtime & PayloadManager, High-Volume Telemetry SaveReturnMode, and Angular Chat / Step Inspector UI:
  - **Core Data Primitives (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/server`, `@memberjunction/templates-base-types`)**:
    - Restore lazy `_raw` `BaseEntity` hydration on `GetEntityObject()` + `LoadFromData()` (`20.87x` faster, `-100%` `EntityField` allocations on read-only `entity_object` views) while guarding subsequent `LoadFromData()` calls on already-loaded instances.
    - Support runtime `options.SaveReturnMode === 'datestamps_only'` projection in `SQLServerDataProvider.WrapSaveCallForResult`.
    - Eliminate duplicate `DiffObjects()` and `CreateUserDescriptionOfChanges()` calls in `GenericDatabaseProvider.Save()`.
    - Add precomputed `FieldMappingPlan` in `ResolverBase.ArrayMapFieldNamesToCodeNames` and `O(1)` `EntityInfo.FieldByCodeName()` lookup.
    - Deduplicate `entity.GetAll()` across `DatabaseProviderBase.Save()` and `BaseEntity.finalizeSave()` via `__mj_preMerged`, mark unpopulated virtual fields `NotLoaded = true` on new `datestamps_only` inserts, compute `ProviderBase.prepareSmartCacheCheckParams` fingerprint before widening `param.Fields`, and avoid double property reads in `NunjucksSandbox.guardMemberLookup`.
  - **Task Graph Engine (`@memberjunction/task-graph`)**:
    - Collapse `TaskGraphDispatcher.pollOnce` from `6 + 13G` to `3 + 2G` DB queries via a single `loadGraphState` per active graph per poll, gate `checkHumanTaskCompletion` with an in-memory `pendingHumanTasks` set, pass pre-hydrated `ClaimedTaskCandidate` into `executeClaimed` (`0` re-queries), parallelize `TaskGraphService.Submit` and `persistComputedLayout`, and complete `AgentSpecSync.LoadFromDatabase` round-trip hydration.
  - **AI Agent Runtime, Prompts & PayloadManager (`@memberjunction/ai-agents`, `@memberjunction/ai-prompts`)**:
    - Gate `BaseAgent.runPostRunCompaction` on `!IsVolatileResultMessage(msg)` and `!msg.toolCalls?.length`, reuse `_promptRunner`, queue compaction steps via `_stepSaveQueue`, and account for compaction steps in `_treeBudget`.
    - Remove synchronous `stepEntity.Save()` queue bypasses in `checkExecutionGuardrails` and `validateSuccessNextStep`, and route `AIPromptRunner.executePromptInParallel` parent completion save through `queuePromptRunCompletionUpdate`.
    - Fix `PayloadManager.mergeAllowedPaths` `arguments[2]` warning bug and cache compiled glob/wildcard `RegExp` and parsed path specs statically (`49,150x` fewer regex compilations).
    - Add `O(1)` reference + metadata snapshot fast path to `BaseAgent.capturePromptStepMessages` (`16.2x` faster) and memoize child template placeholder analysis.
  - **High-Volume Telemetry `SaveReturnMode: 'datestamps_only'` (`@memberjunction/ai-core-plus`, `@memberjunction/ai-agents`, `@memberjunction/ai-prompts`, `@memberjunction/actions`)**:
    - Pass `{ SaveReturnMode: 'datestamps_only' }` in `AgentRunStepSaveQueue`, `BaseAgent._agentRun.Save`, `BaseModelRunner._promptRunQueue`, and `ActionEngineServer._logQueue`.
  - **Angular Chat, Task Graph & Step Inspector (`@memberjunction/ng-conversations`, `@memberjunction/ng-ai-test-harness`, `@memberjunction/ng-core-entity-forms`)**:
    - Memoize `DisplayArtifacts`, `SupportingArtifacts`, and single-pass `buildWorkflowStepSummaries` in `MessageItemComponent`, memoize JSON parsing and graph layout positions in `AIAgentRunStepDetailComponent` and `MJAIAgentRunFormComponentExtended`, add `ShouldReplaceDetailAgentRun` guard and `RefreshRenderedMessage` in `ConversationMessageListComponent`, migrate `artifactPaneWidth` from `localStorage` to `UserInfoEngine`, and remove redundant `MJ: AI Agent Runs` query in `AIAgentRunDataHelper`.

- ee1f0d9: Add a provider post-commit queue: `DatabaseProviderBase.RunAfterCommit(task, description, token?)` plus `CapturePostCommitToken()`, which returns a `PostCommitToken` naming the transaction frames open at that moment. Inside a transaction a task waits for the outermost commit and is discarded on rollback, failed commit, abandoned (doomed) transaction, or `ResetTransactionState`; a savepoint rollback discards only the tasks registered inside that savepoint. Work dispatched fire-and-forget by a save registers after the transaction may already have settled, so the entity-action and AI-action dispatchers capture a token before their first `await` and pass it along: the task then follows the transaction that caused it rather than whatever is open when it registers. SQL Server's deferred Entity AI Action queueing uses this, and Durable After\* entity actions with no queue submitter (e.g. `mj sync push`) are handed to it instead of polling `TransactionDepth` on every tick — so they no longer busy-spin during a long transaction, and never fire for rows a rollback removed. A savepoint that rolled back keeps that fate after the outer transaction commits, so work caused inside it is still dropped. A token captured with no transaction open says so, and its task runs rather than being attached to an unrelated transaction that opened in the meantime. A task whose own transaction has committed waits for any unrelated transaction on that provider to end, so its writes are never enlisted in — or rolled back with — a transaction it has nothing to do with.
- 8ec184d: Two defects on the shared read path, both in `GenericDatabaseProvider`: a round trip nobody reads, and a SQL statement the database rejects.

  **`MaxRows:1` no longer pays a second sequential `COUNT(*)`.** A row-limited read that comes back full may have been truncated, so the provider buys the real total with a follow-up count — that is what makes Explorer's "100 of 299" correct, and it is unchanged for every limit above 1. At a limit of exactly one row it can only ever confirm a number already in hand, and the callers that use that shape (record-map lookups, single-key resolves) never read `TotalRowCount`. Measured on a live tenant over a 120-second census: 1,000 record-map lookups fired 721 of these counts and 800 row lookups fired 600 — 1,321 extra round trips totalling 9,760 ms, 11.4% of all SQL time in the window. Observable change, confined to `MaxRows:1`: a hit now reports `TotalRowCount: 1` rather than the whole view's row count.

  **User search on a `FullTextSearchEnabled` entity with no `FullTextSearchFunction` returns results instead of a syntax error.** The branch was entered on the flag alone and the function name was interpolated with `?? ''`, emitting `... FROM "schema".""('term')` — rejected on every user search of such an entity, with no fallback. The two columns are independent (the flag can be set by hand, or by a metadata sync before CodeGen has minted the function), so a null/blank name now falls through to the per-field `LIKE` path, which needs no database object. Composed with the existing field-level-security condition, not substituted for it.

- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).
- 006a5e7: A NULL `binary(n)` / `varbinary(n)` field no longer breaks the row-level-security synthetic row on SQL Server.

  The Create and Update post-image RLS checks project NULL fields as typed `CAST(NULL AS <type>)`, with the length taken from `MaxLength`. `MaxLength` is a character count and is 0 for the binary types, so a NULL `varbinary(16)` became `CAST(NULL AS VARBINARY(0))`, which SQL Server rejects, and the save failed with a SQL error. Binary types now keep their byte length (`field.Length`). `varbinary(MAX)` and PostgreSQL (`BYTEA`) were not affected.

- 8c120db: Cached RunQuery results now carry the definition of the query that produced them, so an edited query's old results are no longer served. A read under another definition misses; a client's cache check is answered stale when its slot came from another definition; on a shared cache a mismatch holds back writes instead of deleting the slot. The server where an edit was saved deletes the query's slots, and those of queries that compose it, once the edit settles. Slots are keyed by the resolved query, so requests by ID, by name or by both share one. Query extraction rewrites the shared cache slots once per save instead of once per row. The SQL Server cache-status check now reads the documented `TotalRows` column. A client talking to a server that predates the definition check (during a rolling deploy) retries its cache check without the definition, and tries it again a few minutes later.
- 351ba9f: fix(generic-database-provider): page on MaxRows alone, without requiring StartRow

  `QueryPagingEngine.ShouldPage` required both `MaxRows` and `StartRow`, so a caller asking only to _cap_ a result — rather than to walk pages — fell through to the "execute full query, apply in-memory pagination" fallback. The database returned every row, the whole set crossed the network, and it was trimmed in memory afterwards. A ceiling the database never sees is not a ceiling, and callers could not detect the difference: in that branch `TotalRowCount` is simply the length of the fully-materialized array, so it looks identical to a genuinely paged result. Observed against a live database, a `MaxRows=10` call returned `TotalRowCount: 479` with no `OFFSET`/`FETCH` issued at all.

  The requirement was a scoping decision rather than a rule — the original server-side-paging work framed the feature as pagination and kept the old path "for backward compatibility" for everything else. `RunView` has since settled the same question the other way: `BuildTotalRowCountSQL` treats rows as limited when `usingPagination || maxRowsForQuery > 0`, a fix made because the narrower condition missed every case where `MaxRows` was set without an explicit `StartRow`. This brings `RunQuery` in line with its sibling.

  `MaxRows` alone is now sufficient. An absent `StartRow` means page zero, resolved through the new `QueryPagingEngine.ResolveStartRow` so the sites acting on a true `ShouldPage` cannot read `params.StartRow!` and get `undefined`. A negative `StartRow` is still rejected, and `MaxRows` remains the deciding factor so a `StartRow` alone cannot turn an unbounded query into a truncated one.

  Behavioural consequences for callers that pass `MaxRows` without `StartRow`: they now receive SQL-level paging instead of a full fetch, so far less data moves, but an unordered query's "first N" remains arbitrary (`DefaultPagingOrderBy` is injected when none exists, so the SQL stays valid); those calls populate the paged cache rather than the full-result cache, shifting hit rates; and they now incur `CountSQL`, which re-runs the query's logic to count — paging saves transfer and memory, not database work.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 17a4137: Security: the SQL screens now read quotes, identifiers and comments the way the database does. A new dialect-aware scanner, `ScanSQLForScreening` in `@memberjunction/global`, replaces the regex behind `StripSQLStringLiterals`. It understands T-SQL `[…]` identifiers, double-quoted identifiers, `''` escapes, PostgreSQL `E'…'` and dollar-quoted strings, and `--` and nested block comments. It rejects text it cannot classify, such as an unterminated literal. Before this change, a quote inside a bracket identifier, a comment, or a PostgreSQL string opened a literal the database never saw, so `ValidateUserProvidedSQLClause` and `SQLExpressionValidator` accepted a stacked statement hidden behind it. Providers now pass their dialect to the clause, aggregate and ad-hoc query screens. `SQLValidationOptions.Dialect` and the optional `dialect` argument of `ValidateFullQuery` and `StripSQLStringLiterals` let other callers do the same. Without a dialect, SQL must pass under both SQL Server and PostgreSQL rules. A full query must open with the unquoted keyword `SELECT` or `WITH`, compared in ASCII. The GetData resolver screens exactly the text it runs: it trims the query, and it no longer screens a copy in which literal `\n`, `\r` and `\t` sequences are rewritten. A query that passed only because of that rewriting, such as one whose first real line follows a `--` comment ending in a literal `\n`, is now refused.
- e1942c7: Close stacked-SQL injection through RunView `Aggregates[].expression`. The provider no longer runs a caller's aggregate text. Each expression must be a single aggregate function call over the entity's columns, and the query runs the SQL that the new `CheckAggregateExpression` (in `@memberjunction/sql-parser`) rebuilds from the checked parse tree, with the dialect's quoting. Any other expression returns a per-aggregate error, and the rows and the other aggregates still load. Some expressions that used to run are now refused: arithmetic or functions around the aggregate call (`SUM(x) + 1`, `ROUND(AVG(x), 2)`, `SUM(x) / COUNT(*)`), `CONVERT` (use `CAST`), window clauses, PostgreSQL `FILTER (WHERE …)` and `EXTRACT`, a backslash inside a quoted string or identifier, and `COUNT_BIG(*)` and `TRY_CAST`, which the parser cannot read. The GraphQL boundary screen that guards ExtraFilter and OrderBy now also screens aggregate expressions. `SQLParser.HasStackedStatements` now reads tokens with the dialect's lexer, so a statement separator after a PostgreSQL `E'…'` string is no longer missed. A column reference in an aggregate resolves by `IdentifierMatches` (new in `@memberjunction/sql-dialect`), the rule the field-level security check reports with, so it resolves only to a column that check would report for that reference; a reference that rule does not match to a column is refused, even where the database would resolve it, and on an entity whose columns differ only by case a reference that is not the exact spelling of one of them is refused. A `LIKE … ESCAPE` clause is refused rather than dropped, a parenthesized `NOT (…)` keeps its grouping in the rebuilt SQL, and the lexer reads a PostgreSQL dollar-quote tag that contains non-ASCII letters.
- 2ca8690: Security: dataset reads no longer run caller SQL or ignore the caller's permissions. The `GetDatasetByName` and `GetDatasetStatusByName` GraphQL queries now screen every `ItemFilters[].Filter` with the same AST screen as a RunView `ExtraFilter` (one statement, read-only, subqueries only over entity base views the caller can read) and pass the session user to the provider; `GetMultipleDatasetStatusByName` passes it too. With a context user, `GenericDatabaseProvider` now requires read permission on each dataset item's entity, applies the user's read row filter to the item query and its status query, and keys the item's cache slot by that filter. A client filter that fails the provider denylist refuses its item. `MJ_Metadata` stays loadable by every authenticated principal. Dataset rows returned over GraphQL get the same encrypted-field API policy as other read paths.
- c7d1170: Security: client SQL fragments reach RunView only through the base-view clause screen. The screen moves from MJServer's `ResolverBase` into `@memberjunction/generic-database-provider` as `ClientClauseScreen`, and the provider exposes it as `ScreenClientClause`. It now also guards `RunViewsWithCacheCheck` (which also gets the `view:batch` API-key scope check), every ad-hoc list source by default (client-supplied, from the list and audience actions, or rebuilt from a stored list snapshot), the REST view routes (which also refuse a `ViewEntity` that was not loaded as an entity), and a saved view's stored WhereClause and sort (on save, and again when the view runs). The screen refuses a subquery over an entity the acting user reads under a row filter (role row-level security or an API-key row filter) or with denied fields, the queried entity included, because a subquery reads the base view without them; the ad-hoc SQL screen uses the same rule. Both screens read table references from a walk of the whole parse tree (subqueries in CASE branches, HAVING and window clauses included, and every FROM item even when an alias repeats), refuse SQL whose SELECT keywords the walk does not account for, refuse a table function in FROM unless it is an unqualified built-in that reads only its arguments, and skip only the parse wrapper's own FROM item. `SQLParser.IdentifierAliases` exposes the names a fallback parse renamed, so bracket-quoted CTE names still resolve. The fallback takes those names from a prefix the SQL does not contain and keeps each one a separate token, so every name in that map is one the parser renamed. `SQLParser.IsIdentifierAliasName` reports that name form, and both screens refuse client SQL that uses it. The ad-hoc SQL screen exempts a FROM item as a CTE reference only when it is unqualified (`dbo` counts as a schema), is in the scope of a WITH that declares the name (its own SELECT or an enclosing one; a CTE body sees the CTEs before it, itself on SQL Server, and every CTE of a PostgreSQL WITH RECURSIVE list), and matches by the dialect's identifier rules (case-insensitive on SQL Server; on PostgreSQL unquoted names fold to lower case and quoted names match exactly). The parse-tree walk takes time linear in the size of the parse tree, and the fallback renaming and the forbidden-function check take time linear in the size of the SQL. A schema-qualified table reference, `dbo` included, resolves only to an entity in that schema. Client clauses may no longer call the functions the dialect forbids in caller SQL (`CallerSQLForbiddenFunctions`), and that shared list now also covers `pg_sleep*` on PostgreSQL and `OPENXML` on SQL Server. The rubric comparison matrix and the conversations UI (the tasks view, task search and the agent artifact lookup) now read the IDs they filter by with their own RunView instead of a subquery over those views; the conversations Tasks tab rebuilds that filter on every load and refresh. On PostgreSQL the screen reads `[Name]` bracket identifiers as the PostgreSQL provider does. Every RunView caller also gets a bracket- and `E''`-aware check that refuses statement separators and comments in filter, sort and search fragments, and a view ID is spliced into SQL only when it is a GUID. A stacked statement hidden from the keyword denylist by a quote inside a bracket identifier no longer reaches the database on these paths.
- 79d4f27: Security (C9): a client filter fragment must now be one balanced SQL expression, read the way the database reads it, so it cannot close the parentheses the server wraps it in and take server-side row filters out of force. Text the lexer cannot read with certainty is refused.
  - **`IsBalancedSQLFragment` (sql-parser).** Reads a WHERE fragment with the dialect's lexer and refuses it when it closes a parenthesis it did not open, leaves one open, ends inside an unterminated string literal, quoted identifier or comment, contains `;`, or contains a comment (allowed only with the new `AllowComments` option, which the provider uses for admin-written custom view WhereClauses). On PostgreSQL it also refuses characters outside ASCII outside string literals and quoted identifiers, dollar-quoted strings and any other `$` outside a name, an escape string followed by another string literal, and a string placed directly after a name containing `@` or `#` (or a number ending in `e`).
  - **`SplitTopLevelAndTerms` (sql-parser).** Splits a fragment at its top-level ANDs (not inside parentheses, CASE … END or a BETWEEN, and on PostgreSQL not inside a SQL Server-style `[…]` name), or returns `null` when it has a top-level OR.
  - **`LexSQL` (sql-parser).** A `--` line comment now ends at a CR as well as an LF, as on SQL Server and PostgreSQL.
  - **MJServer boundary screen.** `assertClientClauseUsesEntityBaseViews` checks the fragment on its own before its wrapped parse, so `1=1) OR (1=1` is refused for `ExtraFilter`, `OrderBy` and `OverrideExcludeFilter` on `RunDynamicView`, `RunViews`, `RunViewByID` and `RunViewByName`. It also refuses a backslash inside a quoted string or identifier, because the screen's parser reads `\'` inside a plain literal as an escaped quote where SQL Server and PostgreSQL do not.
  - **Provider WHERE assembly.** `GenericDatabaseProvider` checks `ExtraFilter`, `OverrideExcludeFilter` and a stored view's rendered `WhereClause` with its own dialect before splicing them next to row-level security, API-key row filters and guest scope, on every RunView path including `RunViewsWithCacheCheck` and `GetRunViewsDatabaseStatus`. When the platform rewrite (`TransformExternalSQLClause`) changes an `ExtraFilter` made of top-level AND terms, the new `PrepareExtraFilterSQL` rewrites, checks and parenthesizes each term on its own, so a predicate a PreRunView hook ANDed on stays a separate term. New protected helpers: `AssertClauseBalanced`, `PrepareExtraFilterSQL`.
  - **Multi-tenancy hook.** `CreateTenantPreRunViewHook` refuses a filter that fails the check and builds `(<ExtraFilter>) AND (<tenant predicate>)`, with the tenant predicate in its own parentheses.

- c65f754: Implement 4-pillar MJServer / MJAPI horizontal and vertical scalability architecture:
  1. **Pluggable Cache Invalidation Broadcast Hierarchy**: Add `BaseCacheInvalidationBroadcastProvider`, default `SequencedRoleBucketBroadcastProvider`, `AzureWebPubSubBroadcastProvider`, `AWSIoTCoreBroadcastProvider`, `GCPPubSubBroadcastProvider`, `CacheInvalidationBroadcastManager`, `GetCacheInvalidationsSince` delta catch-up query, `NegotiateCacheBroadcastConnection` query, `X-MJ-Cache-Seq` / `X-MJ-Server-ID` HTTP response headers, and $O(1)$ per-session `PushStatusUpdates` topic routing (`CreateSessionRoutingPubSub`) with `WeakMap` single-parse JSON memoization.
  2. **Per-Request & Per-Field GraphQL Overhead Elimination**: Apply `VariablesLoggingMiddleware` only to root `Query`/`Mutation`/`Subscription` fields (`ApplyRootVariablesLoggingMiddleware`), use zero-copy prototype delegation (`Object.create(shared)`) in `ProviderBase.CreateSharedMetadataShell`, lazily allocate RxJS transaction subjects in `SQLServerDataProvider`, cache decoded `jwt.JwtPayload` claims in `AuthCache`, and add short-TTL validation caching + `LastUsedAt` write throttling in `APIKeyEngine`.
  3. **Single-Flight `RunView` Coalescing & Bounded Batch Concurrency**: Deduplicate concurrent identical in-flight `InternalRunView` executions on non-transactional providers with deep-cloned result isolation and cap concurrent queries in `InternalRunViews` to `MaxConcurrentViewsPerBatch` (`8`).
  4. **Multi-Replica Horizontal Scaling (`MJ_SERVER_ROLE`)**: Support `'all' | 'api' | 'worker'` server roles (`ResolveServerRole`, `ShouldServeInteractiveTraffic`, `ShouldRunBackgroundWorkers`) to split interactive GraphQL/REST replicas from background job workers.
- 49d0d3c: Server-set query parameters, `Context` in query templates, and fingerprint-bound approvals (#4789 A17). All opt-in: a query with no server-set parameter and no `Context`, run without `RequireApproved`, renders and runs exactly as before.
  - **Server-set parameters.** `QueryParameterInfo.IsServerSet` mirrors the new column. `RunQueryParams.ServerParameters` carries values only server code sets; a caller value (`Parameters`) for a server-set parameter, for a name that reaches a composed query's server-set parameter, or for `Context` is refused with an error naming it, and logged. A required server-set parameter with no server value refuses the run. Server values are left out of `AppliedParameters`, bound in materialized reads, and never read from a GraphQL request. `SERVER_ONLY_RUN_QUERY_PARAMS` / `StripServerOnlyRunQueryParams` name `TimeZone` and `ServerParameters`.
  - **`Context` in templates.** `{{ Context.UserID }}`, `UserEmail`, `UserName`, `Now`, `Today`, `StartOfWeek/Month/Quarter/Year`, worked out on the server from the context user, the clock and the run's `TimeZone` (UTC when unset), and only when the template reads them. Query extraction keeps no parameter row for `Context`.
  - **Approvals.** Queries (`Status`), user views, dashboards and components (`ApprovalStatus`): a save that moves the status to Approved records the context user, the time and a fingerprint of the definition as stored (`ComputeQueryFingerprintAsync` and siblings in `@memberjunction/core-entities`); client values for those columns are ignored. `Get*ApprovalStateAsync` reports `Current`, `Stale` or `NotApproved`. New `MJDashboardEntityServer`. `RunQueryParams.RequireApproved` refuses a run unless the query, and each query it composes, has a current approval.
  - **Caches.** The RunQuery result-cache fingerprint (the `CacheLocal` layer and the external-source cache) now covers `ServerParameters` and the `Context` values a query reads; a result that reads `Context.Now`, and a `RequireApproved` run, are never cached.
  - Integration bundle `query-approvals` (IT120).

- 0a348e2: `RunViewParams.SkipTotalRowCount` — an explicit caller opt-out of the extra COUNT round trip. A row-limited read that comes back exactly full runs the count SQL as a second, sequential query, and a paginated read counts up front; a caller that only consumes `Results` can now skip both. (`next` already skips the full-page count for a `MaxRows: 1` probe; this covers every other read that never reads `TotalRowCount`.) With the flag, `TotalRowCount` is the number of rows returned; `count_only` ignores it. Calls with the flag get their own RunView cache slot (`strc:1`), so a counted and an uncounted result are never served for each other. The integration engine's per-record match lookups set it explicitly.
- bdea87a: A recorded UPDATE now carries only the fields the save changed, so replaying a Metadata_Sync migration no longer resets the target row's other columns.

  Metadata_Sync migrations are SQL logs of `mj sync push`. The logged form of an update passed every column of the row as it stood in the recording database, even though the push had changed one field. Replayed on a deployment, it overwrote every setting that deployment had tuned on that MJ-owned row. `V202609221852__v6.2.x__Metadata_Sync.sql` changed only `AllowUserSearchAPI` on `MJ: Content Items`, and its replay also reset a consumer's `TrustServerCacheCompletely = 0`. With the cache back on, that consumer's content-vectorizing worker re-read a cached list of pending items and re-embedded the same batch for hours. The same migration rewrote 18 entity rows and 2 entity-field rows in full.
  - **New hook `GenericDatabaseProvider.RenderReplayUpdateSQL(binding, entity, changedFieldValues)`.** It mirrors the create-side `RenderReplaySaveSQL` (#4503) and receives only the parameters whose fields are dirty. The default returns `undefined`, so dialects without an override (PostgreSQL) log exactly what they logged before.
  - **SQL Server overrides it.** The logged update is `EXEC spUpdate<Entity>` with the changed fields plus the primary key. The update procs keep any column whose parameter is not passed (`ISNULL(@p, [Col])`), which is the same contract not-loaded fields already rely on.
    - A field changed to NULL keeps its `_Clear` companion.
    - The replay form reuses the save's variable suffix, so it never consumes an extra `TransactionGroup` ordinal.
    - A save whose changes touch no proc parameter is logged as a SQL comment, because there is nothing to replay.
    - An entity with a hand-written update proc (`spUpdateGenerated` off) keeps the full-row form, because nothing promises that proc keeps unpassed columns.
  - **A forced save keeps the full-row form.** A save with `IgnoreDirtyState` (MetadataSync's `alwaysPush`) asked to re-impose the whole row, so its recording still does.
  - **The executed SQL is unchanged.** Execution still passes every column. Only the log form changed, and only for loggers that write the record-change-free form (`logRecordChangeMetadata` not `true`).

  Behaviour note: a recording now re-imposes only the values that MJ changed. A value MJ did not change, even one that differs on a consumer, is no longer written by the replay. Migrations published before this change still contain full-row updates, so consumers that tune MJ-owned rows should keep re-applying those settings after migrating.

- 28c92e0: Saved queries, ad-hoc SQL and composed queries now render and run correctly on SQL Server and PostgreSQL in the shapes that previously failed or returned the wrong rows.
  - **Row caps and paging.** A query's own `TOP` / `LIMIT` / `OFFSET … FETCH` is kept: when the caller also passes `MaxRows`, the smaller wins and `TotalRowCount` follows. CTEs, `WITH RECURSIVE`, query hints, `SELECT DISTINCT`, set operations, `TOP PERCENT` / `WITH TIES` and SQL the parser cannot read are paged and capped by editing the statement in place, or as a derived table, instead of being rewritten from the syntax tree. Ad-hoc SQL with `MaxRows` is paged in the database instead of fetching every row. A requested cap that cannot be applied is logged; paging a `FOR JSON` / `FOR XML` query fails with an error that says so.
  - **Composition.** A dependency's trailing `;`, SQL Server `OPTION (…)` hints, template tags (`{% if %}` and similar) and doubled quotes in static values now compose correctly. The real composition token is resolved, not a copy in a comment or string literal. Composing into an outer `WITH` / `WITH RECURSIVE` produces one valid clause, and a dependency CTE that shares a name with one of the outer query's CTEs is renamed instead of declared twice. A query that references the same dependency twice saves one dependency row.
  - **PostgreSQL.** Pools get the `statement_timeout` and `idle_in_transaction_session_timeout` that match SQL Server's request timeout. Caller-supplied SQL runs in a rolled-back read-only transaction, and the read-only provider gets its own pool on the read-only login. Column references are read as names, and comment stripping no longer breaks dollar-quoted and `E''` strings.
  - **Caller-supplied SQL** must be a single read query. Ad-hoc SQL over GraphQL (`ExecuteAdhocQuery`) now runs through the read-only provider's own ad-hoc path, so it works on PostgreSQL too and pages the same way everywhere. `RunQueryParams.TimeoutSeconds` (ad-hoc SQL) and `ExecuteSQLOptions.timeoutMs` set a per-call limit that the database enforces: the request is cancelled on SQL Server, and `statement_timeout` applies on PostgreSQL. That limit can shorten the server's own limit but never lengthen it.
  - **What caller-supplied SQL may call.** Ad-hoc SQL, `TestQuerySQL` and query specs are refused when they call a function that runs SQL given as a string, or reads files or other databases (on PostgreSQL `query_to_xml` and its family, `ts_stat` and `ts_rewrite`, `dblink`, the server-file and large-object functions, and server-administration functions; on SQL Server `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE` and the trace and audit file readers). The list is the new `SQLDialect.CallerSQLForbiddenFunctions`. On PostgreSQL, advisory locks taken by such SQL are released before its connection returns to the pool, and MJAPI warns at startup when the read-only login can read base tables or server files.
  - **Dialects.** The rendering pipeline reads `SQLDialect` members (`SelectListPagingOrderBy`, `PagingRequiresOrderBy`, `QueryHintKeyword`, `SupportsEscapeStringLiterals`, `SupportsDollarQuotedStrings`, `StringLiteralPrefix`, `EscapeLikePattern`, `BooleanParameterValue`) instead of checking the platform name, so a new dialect declares its behaviour in one class.
  - **Text filters.** `sqlString` / `sqlIn` keep non-ASCII text on SQL Server, and the LIKE filters escape `[` (SQL Server) and `\` (PostgreSQL). SQL Server bracket-quoted identifiers escape `]`.
  - `RunQueryParams.MaxRows` documents that there is no default row limit, and that `MaxRows` limits the rows returned, not the work the database does.

- 5f707d1: SQL Server entity saves and deletes now send their values as typed parameters instead of pasting them into the batch as literals. The statement keeps its DECLARE / SET / EXEC shape with `SET @Name$ = @p$0`, so its text is the same for every record of an entity (for a given set of fields) and SQL Server reuses one cached plan instead of compiling every save. Each parameter is typed from its column (`nvarchar(100)`, `uniqueidentifier`, `bit`, …); `decimal`, `numeric`, `money` and `smallmoney` are sent as their exact text, because the driver would round them through a double. Record Change values are typed from the Record Changes columns, so their text is stored as Unicode. The SQL log, migration captures, error messages and TransactionGroup items get the literal form: the same statement with the values written back in, as before. `SaveSQLResult`, `DeleteSQLResult`, `ExecuteSQLOptions` and `SaveSQLFragment` gain an optional `literalSQL` for that. Date and time values (`date`, `time`, `datetime`, `datetime2`, `datetimeoffset`, `smalldatetime`) are sent as their ISO-8601 text, so nothing depends on the server's time zone: the stored offset is `+00:00`, seconds round as before, and year-boundary values such as `0001-01-01` and `9999-12-31` still save on servers outside UTC. A number field whose value is not a finite number (an empty string, `abc`) fails the save, as it did before, instead of storing `0` or NULL. `sql_variant` values stay inline literals, so SQL Server still picks their base type from the value. If the startup `datetimeoffset` probe fails, it is retried after 30 seconds rather than on every call. `sysname` columns are sent as text; they used to be written unquoted and fail. The public `GetSaveSQL` returns the statement with its values written in.
- 3d633ed: Introduce `TagSearchProvider`, fix search engine zombie leaks, exclude administrative entities from user search, and promote entity-sourced content items.
  - **Tag Search Provider**:
    - Adds `TagSearchProvider` registered under driver class `TagSearchProvider` (SourceType: `tag`, Priority: 3), which matches queries against the taxonomy graph (tags and synonyms) using `TagEngineBase` and retrieves the associated records from `MJ: Tagged Items` and `MJ: Content Item Tags`.
    - Weights retrieved records by multiplying the tag match confidence (0.0 to 1.0) by the tagged item's continuous relevance weight (`TaggedItem.Weight`), surfacing records tagged with a query concept even when the query term does not appear literally in the entity record's text fields.
    - Deduplicates multi-tag matches on the same record (highest score wins) and blends tag candidates with other search sources (vector, full-text, entity LIKE) via Reciprocal Rank Fusion (RRF).
  - **Search Engine Safeguards & 15% Zombie Leak Fix**:
    - In `GenericDatabaseProvider.createViewUserSearchSQL`, returns `'(1=0)'` when a search string is provided but no searchable fields exist (or all are non-text/restricted), preventing unconstrained `SELECT TOP N` queries with no `WHERE` clause.
    - In `EntitySearchProvider.convertResults`, drops records where `matchedFields === 0`, eliminating the 15% base floor score leak on non-matching rows.
    - In `metadata/entities/.entity-search-exclusions.json`, sets `AllowUserSearchAPI = 0` and `AutoUpdateAllowUserSearchAPI = 0` for taxonomy entities (`MJ: Tags`, `MJ: Tagged Items`, `MJ: Tag Synonyms`, `MJ: Tag Scopes`, `MJ: Tag Co Occurrences`), `MJ: Content Items`, and 13 internal/zombie entities (`MJ: Magic Link Invites`, `MJ: Magic Link Invite Allowed Domains`, `MJ: Magic Link Invite Allowed Paths`, `MJ: Magic Link Invite Applications`, `MJ: Magic Link Invite Roles`, `MJ: Magic Link Redemptions`, `MJ: Materialized Results`, `MJ: Materialized Result Queries`, `MJ: RSU Pending Works`, `MJ: AI Skill Search Scopes`, `MJ: Cluster Analysis Clusters`, `MJ: Employees`).
  - **Option B Entity-Sourced Content Item Promotion**:
    - In `SearchEnricher.ExcludeEntitySourcedContentItems`, when vector search surfaces a content item originating from an entity record (via `EntityRecordDocumentID` or `RawMetadata`), promotes the item to the underlying entity (`EntityName`, `RecordID`), preserving score, snippet, and icon while resolving entity record names.
    - Preserves genuine external unstructured content items (PDFs, URLs, markdown documents) as `MJ: Content Items`.
    - In `SearchEngine`, deduplicates results after content promotion so promoted entity records merge cleanly with direct entity matches.

- 68a7e3b: A transaction opened on a shared database provider no longer captures unrelated callers (#4786).

  The transaction now belongs to the async scope that began it (tracked with `AsyncLocalStorage` in `GenericDatabaseProvider`): that scope and everything it starts run on the transaction; any other caller on the same provider instance — another request on the global `Metadata.Provider`, a background timer — runs on the pool. Previously every query issued through the instance while `_transaction` was set ran inside it, so an unrelated read ran on the transaction's connection, an unrelated write was rolled back with it, and reads that queued behind its COMMIT failed with "The ambient transaction ended before this query ran".
  - SQL Server (`ExecuteSQL`, `ExecuteSQLBatch`) and PostgreSQL (`ExecuteSQL`, `RunColocatedSQL`) route to the transaction only for callers in its scope; `ignoreAmbientTransaction` keeps working inside the scope.
  - Savepoint SQL always reaches the handle, whichever scope settles a frame.
  - `RunAfterCommit` / `CapturePostCommitToken` from a caller outside the transaction no longer tie that caller's work to a transaction it is not part of — that work runs now, detached, on the pool, outside every transaction on the instance. If such a task opens its own transaction while another is open on the instance, it joins that one as a savepoint (logged); use an independent instance for that. `PendingIdlePostCommitTaskCount` is deprecated and always 0.
  - A caller outside the scope that _begins_ a transaction while one is open still joins it as a savepoint, now logged once per transaction; it stays in that transaction until the owner ends it.
  - A begin that fails no longer leaves a pending claim behind that would make work forked from the same scope a member of that scope's next transaction.
  - A begin that runs synchronously inside un-awaited work or an event listener makes the launcher part of the transaction (see "Who is in the transaction" in the transactions guide).
  - Work launched inside the scope that runs after it ends runs on the pool, as before, and never joins a later transaction.

- b653746: A capped or paged set operation (`UNION` / `INTERSECT` / `EXCEPT`) that has to be wrapped as a derived table now keeps its ORDER BY valid and its own row cap in force (#3778).

  The derived-table form is used when the set operation's own cap is not a plain row count, for example `TOP` on more than one branch. The set operation's ORDER BY moves outside the derived table, which used to have two problems on SQL Server:
  - **The ORDER BY could not bind.** It was moved as written, so `ORDER BY a.Name` named a branch's table alias outside the scope where that alias exists, and the query failed with `The multi-part identifier "a.Name" could not be bound`. Qualifiers are now dropped (`ORDER BY Name`) so the clause names the derived table's output columns.
  - **The set operation's own `OFFSET … FETCH` was dropped.** The inside was cut at the ORDER BY, so the cap after it was lost and the query returned rows its own cap excludes. That cap is now applied by a second derived table around the set operation, ordered the same way. It cannot stay in the original text: SQL Server refuses the branches' `TOP` and the set operation's `OFFSET` in one subquery.

  The original #3778 case, an unparseable query ordered by an aliased column, was already fixed when the row cap moved to editing the statement in place. Two SQL Server cases are added to the `runquery-rendering` integration bundle.

- 7b543fb: Test-only: complete the fs mock in the embedded-record CodeGen suite so it passes under coverage, pin that `--no-ai` CodeGen runs still load persisted CHECK-constraint validators, share one history-recorder mock factory across the Open App orchestrator suites, and cover the field-level-security startup sweep.
- 374b1a4: Properties on user views (#4789, A14): a view can declare named, typed inputs, each of which adds one predicate on a field when a run gives it a value or it has a default. A property whose `AllowOverride` is false can be set only by server code. A view without properties runs, saves and caches exactly as before.
  - `@memberjunction/core`: `RunViewParams.Properties` (values a client may set) and `RunViewParams.ServerProperties` (server only; added to `SERVER_ONLY_RUN_VIEW_PARAMS`, so the REST view routes strip it). New `viewProperties` module: `ValidateUserViewProperties` (save-time checks), `ResolveViewPropertyValues` (value from server values, then client values, then the default; refuses unknown names, a client value for a locked property, a wrong type, and a required property with no value, each naming the property) and `BuildViewPropertyFilter` (typed literals through the platform dialect; `IN` takes a list). Both properties maps are part of the result-cache fingerprint and of `RunViewParams.Equals`. In the browser a run carrying properties is never merged with other callers' runs, never cached locally, and never sent through the cache-check transport (which carries dynamic runs only). `IsPropertyValueOfType` is exported from the context-token module.
  - `@memberjunction/core-entities`: `MJUserViewEntityExtended.Validate()` checks the view's `Properties`.
  - `@memberjunction/generic-database-provider`: a stored view's property predicates are ANDed after the view's own clause and `ExtraFilter`, screened, and field-security checked; row-level security applies on top unchanged. Before the cache lookup the provider works out the values (token defaults with the context user and the run's `TimeZone`, UTC when none), so the server cache keys on what the run uses; a run it would refuse skips the cache and is refused with its message.
  - `@memberjunction/server`: `RunViewByIDInput`, `RunViewByNameInput` and `RunViewGenericInput` accept `Properties` (JSON). No input accepts `ServerProperties`. `RunViewByID` / `RunViewByName` now return the provider's `ErrorMessage`.
  - `@memberjunction/graphql-dataprovider`: sends `Properties` on stored-view runs; throws for `Properties` on a dynamic run or any `ServerProperties`.
  - `@memberjunction/ng-entity-viewer`: a view with properties is run by its ID with the new `Properties` input, for every view type, paging, the count and the export; a read-only chip row lists each property (a locked one reads "set by server") and shows a refusal. The view config panel gets a Properties tab (add, edit and remove properties: name, type, description, default as a fixed value or a token with an offset, required, allow override, target field and operator), and the workspace saves them onto the view.
  - `@memberjunction/integration-test-suite`: IT136, `view-properties-client` (VP1–VP5, client transport).

- 2c590b0: `RunView`'s `UserSearchString` is a no-op again on an entity that declares no searchable field, and `EntityInfo` gains a cached `HasSearchFields`.

  `9cf55b750e` made an empty per-field predicate emit `(1=0)`, so a search term against **any** entity with no `IncludeInUserSearchAPI` field returned zero rows instead of being ignored. That blanks a generic grid whose search box sits over an entity nobody configured search fields for, and it broke the pinned integration check `runview-matrix.RVM9`.

  The `(1=0)` fallback is now gated on the entity actually declaring searchable fields, which preserves what that change was for — a term whose candidate fields all dropped out (denied by field-level security, or not sensible text-search targets) still returns zero rows rather than the whole table. An entity with no search surface at all goes back to ignoring the term.

  `EntityInfo.HasSearchFields` answers "does this entity have a search surface at all", computed once per `EntityInfo` and cached like `HasInactiveFields`, so a hot search path never rescans the field list. It is reset wherever `_Fields` is (re)assigned.

  That reset block also now clears `_hasInactiveFields`. `HasInactiveFields` was added three days after the block and never listed in it, so it served stale results after a `_Fields` reassignment — the exact staleness the block exists to prevent.

  Fixes #4581.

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

- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [ddcd666]
- Updated dependencies [622f166]
- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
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
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [8fd1c46]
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
- Updated dependencies [142d524]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [01fafc6]
- Updated dependencies [9b8a84e]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [6d5c6ad]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [be3dae0]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [7e72c86]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [8420f36]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [a28ce42]
- Updated dependencies [17a4137]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [bd83dec]
- Updated dependencies [81c5f3f]
- Updated dependencies [c4a4eb9]
- Updated dependencies [28395e0]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [d1b1958]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/aiengine@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/sql-dialect@6.2.0
  - @memberjunction/ai-vectors-memory@6.2.0
  - @memberjunction/encryption@6.2.0
  - @memberjunction/query-processor@6.2.0
  - @memberjunction/sql-parser@6.2.0
  - @memberjunction/geo-core@6.2.0
  - @memberjunction/queue@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.

### Patch Changes

- a6f8c1c: Fix a race condition between background metadata reloads (`ReloadMetadata` / `GetAllMetadata`), cascade deletes on parent entities (`CascadeDeletes = true`), and dataset caching that could leave stale pre-delete row counts in `LocalCacheManager` and `DatasetCache`.
- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/aiengine@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/ai-vectors-memory@6.2.0-edge.8
  - @memberjunction/encryption@6.2.0-edge.8
  - @memberjunction/queue@6.2.0-edge.8
  - @memberjunction/query-processor@6.2.0-edge.8
  - @memberjunction/geo-core@6.2.0-edge.8
  - @memberjunction/sql-dialect@6.2.0-edge.8
  - @memberjunction/sql-parser@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- 4c0eaec: Local embeddings move to `@huggingface/transformers` 4.3.1 and can switch models safely; EmbeddingGemma 2 is available as an opt-in model.
  - `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` names the local model every process embeds with (default: the highest-PowerRank active local model). Agent note, example, tag and query indexes leave out vectors from other models, a save re-embeds such a row, and the new "Re-embed Local Vectors" action moves them all.
  - Embedding calls take an optional `inputType` (`'query' | 'document'`); Cohere and Bedrock map it natively, and catalog prefixes come from `ModelConfiguration.Embedding`. `LocalEmbedding` batches, honors `dimensions`, truncates to the catalog's `MaxInputTokens`, and sizes ONNX Runtime's thread pool to the CPUs the process may use (in a 2-CPU container, queries were about 10× faster).
  - A failed embed now returns `null` from `AIEngine.EmbedText` instead of an empty vector.

  **Upgrade notes:**
  - After upgrading, run `mj ai actions run -n "Re-embed Local Vectors" --param "Force=true"`, then restart the MJ server processes. The new runtime changes all-mpnet-base-v2's vectors (about 0.95 cosine on Linux x64) under the same model ID, and long texts are now truncated at `MaxInputTokens` (256 tokens for all-MiniLM-L6-v2, matching sentence-transformers).
  - A `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` that names no active local model turns local embedding off, with an error. An inactive model is no longer picked as the default.
  - TagEngine embeds with the default local model whenever one exists, even if the "Tag Semantic Matching" prompt names a hosted model.
  - `LocalEmbedding` honors a vector index's `Dimensions`: a value above the model's size now fails instead of being ignored.
  - The GraphQL `EmbedText` mutation's `modelSize: 'medium'` now means the default local model.
  - `LocalEmbedding` no longer reads the `useQuantized` / `localURL` settings or `TRANSFORMERS_LOCAL_URL`; it always loads the 8-bit weights.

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

- e8b240f: `RunViewsWithCacheCheck` sends only the changed rows (`differential`) to a client whose cached copy of a change-tracked entity is older than the server's cached copy, instead of the full cached result. Entities without record-change tracking still get the full cached copy.
- 3bace5a: - **Optimistic concurrency & non-overlapping field merge (`ResolverBase.TestAndSetClientOldValuesToDBValues`)**: Reject conflicting overlapping concurrent field edits where `ClientNewValue !== DBValue` with `CONCURRENT_MODIFICATION_CONFLICT` after logging `SAVE_INCONSISTENCY` to `MJ: Error Logs`, allow idempotent concurrent writes to the same value, and preserve concurrent database modifications on non-overlapping fields instead of overwriting them with stale client values. The conflict comparison ignores representation drift: JSON strings are compared by canonical content, and `datetime` / `smalldatetime` values are compared at the column's resolution, so a cosmetic rewrite or a sub-tick timestamp difference is not a conflict. Encrypted fields the API never decrypts (`AllowDecryptInAPI === false`) are left out of the comparison, because a client only ever holds the sentinel or fresh ciphertext for them; an echoed sentinel or unchanged ciphertext in the new values is dropped rather than written. Conflict diagnostics replace every encrypted field's values with the sentinel before they reach the console, the error log or `MJ: Error Logs`.
  - **Multi-user WebSocket entity message routing (`ResolverBase.ListenForEntityMessages`)**: Track active sessions dynamically per entity type so status updates fan out to every active matching session rather than closing over only the first caller's `userPayload`/`pubSub`, while still emitting CloudEvents once per event.
  - **Ciphertext-preserving cache & zero decrypt-then-re-encrypt API reads**: Persist pre-decryption ciphertext in `LocalCacheManager` / Redis across `RunView`, `RunViews`, `RunViewsWithCacheCheck`, and `GetDatasetByName`, materialize decrypted rows on in-process cache hits, keep the ciphertext copy when an external entity's rows are narrowed by field-level security, guard against plaintext `BaseEntity` `save` cache writes, skip `Decrypt()` + `Encrypt()` for `AllowDecryptInAPI === false` fields on GraphQL reads (`PreserveRestrictedApiCiphertext`), and apply `ArrayFilterEncryptedFieldsForAPI` on `RunViewResolver.RunViewsWithCacheCheck` stale and differential responses.
  - **Update response carries every loaded field (`GraphQLDataProvider.Save`)**: the update mutation's selection set now requests all loaded non-binary fields, not only the dirty ones, so a concurrent change the server preserved on an untouched column reaches the client entity instead of leaving it stale until the next load. The input stays delta-only.
  - **Integration bundles for the three fixes (`@memberjunction/integration-test-suite`)**: IT158 optimistic concurrency across two GraphQL sessions, IT159 entity status push fan-out over two WebSocket sessions, IT160 encrypted field reads over GraphQL (miss and server-cache hit), and IT161 ciphertext at rest in the RunView cache. All four are mutation-gated members of the deterministic suite.
- f65fec7: Enable durable `WorkQueue` Database transport by default in `MJServer`, defer `NotifyPublished` and `KickTaskGraphDispatchers` onto `RunAfterCommit`, add `ExhaustionBehavior: 'DeadLetter' | 'Discard'` for ordered partitions, and enlist `DurableEntityActionRegistry` submissions atomically inside `entity.Save()`'s SQL transaction.
- bc0503a: Log, server-side, why a saved-query run was refused across all single and batch (`RunQueriesWithCacheCheck`) authorization gates. Three authorization paths end in the same caller-visible message (`User does not have permission to run query 'X' (ID: …)`) with nothing to tell them apart — the query's role list, SQL the field-security gate could not read, and a field-security violation. Only the field-security case logged anything previously, and only at `verboseOnly`. The refusal returned to the caller is unchanged; this adds the operator's copy, naming the reason, the query's required roles, and the count and names of roles loaded for the user.
- cf6aee6: PostgreSQL: a saved view's WhereClause now gets the same platform rewrite as `ExtraFilter` before it runs. The filter builder saves WhereClauses in SQL Server syntax (`[Field] LIKE '%x%'`), so every filtered saved view run server-side failed on PostgreSQL with `syntax error at or near "["`. That broke Save View as List, saved views as List Operations sources, and Refresh List From Source. The balance check now reads the rewritten clause, the text that actually runs. No change on SQL Server.
- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 7b543fb: Test-only: complete the fs mock in the embedded-record CodeGen suite so it passes under coverage, pin that `--no-ai` CodeGen runs still load persisted CHECK-constraint validators, share one history-recorder mock factory across the Open App orchestrator suites, and cover the field-level-security startup sweep.
- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [bd83dec]
- Updated dependencies [81c5f3f]
- Updated dependencies [c4a4eb9]
- Updated dependencies [28395e0]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [b0b2cc9]
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/aiengine@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/ai-vectors-memory@6.2.0-edge.7
  - @memberjunction/encryption@6.2.0-edge.7
  - @memberjunction/geo-core@6.2.0-edge.7
  - @memberjunction/sql-parser@6.2.0-edge.7
  - @memberjunction/query-processor@6.2.0-edge.7
  - @memberjunction/sql-dialect@6.2.0-edge.7
  - @memberjunction/queue@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

- 96c44bf: `mj sync push` writes SQL that works on any database, and handles deletes and `@file:` changes correctly.
  - A value that came from an `@lookup`, as a primary key or a foreign key, is captured as a subquery on its natural key instead of this database's ID, so Metadata_Sync migrations update the right row everywhere (#5626, #3619).
  - `--formatAsMigration` rewrites every schema declared in `schemaPlaceholders`, so Open App migrations call core procedures in the core schema (#3618).
  - Deletes run in true dependency order regardless of file order, and a row a cascade already removed is skipped with a warning (#4935).
  - `--incremental` notices when only an `@file:` target changed (#4190). Stored checksums predate this, so the first `--incremental` push after upgrading processes the whole tree once.
  - New `sqlLogging.escapeFlywaySyntax` escapes `${...}` in string data of a plain (non-migration) log; a migration-formatted log always escapes.
  - A seed whose primary key misses but whose natural key matches an existing row fails with a message naming that row; the CodeGen-granted permission seeds are now keyed by natural key (#4400).
  - Template parameter extraction never marks `_`-prefixed system variables as required (#5156).

### Patch Changes

- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- dae1d31: Omnibus Core, AI/MCP/Agent & Angular Performance & Resource Optimization (Waves 1–3):
  - **Wave 1 (Core Data Access, Server Resolvers & Caching)**:
    - `MJ-CORE-6`: Collapse multi-query `RunView` execution (`viewSQL`, `countSQL`, `aggregateSQL`) into a single `ExecuteSQLBatch` call in `GenericDatabaseProvider`.
    - `MJ-CORE-9`: Resolve `UserView` metadata through `UserViewEngine.Instance` in `ResolverBase` / `RunViewResolver`, pass pre-resolved `ViewEntity` into `RunViewParams`, and reuse a single `Metadata` instance across `ArrayFilterEncryptedFieldsForAPI`.
    - `MJ-CORE-5`: Parallelize `BaseEngine` dataset item entity hydration (`Promise.all`), maintain `_datasetItemMappings` for in-place `AutoRefresh` on dataset-loaded configs, enable `AutoRefresh: true` on `TemplateEngineBase`, and validate Nunjucks compiled template cache against `sourceText`.
  - **Wave 2 (AI, Agents, Prompts, Vectors, MCP & A2A)**:
    - `MJ-AI-5` / `MJ-AI-6`: Replace dynamic `await import('stream')` with static `Readable` import in `MCPServer`, cache compiled `ToolConfig` entries and Zod schemas across sessions (`GetOrBuildCompiledToolConfigs` / `ClearCompiledToolCache`), and route tool handlers through the active request's `SessionContext`.
    - `MJ-AI-7`: Default `EntityVectorSyncer` `delayTimeMS` to `0`, parallelize `saveEntityRecordDocument` with bounded concurrency (`10`), and use `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-8`: Thread `provider?: IMetadataProvider` through `RerankObservabilityOptions` and save observability PromptRuns with `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-9`: Support single-INSERT pre-completed `AIPromptRun` steps (`completed` option on `createStepEntity`) and coalesce streaming progress chunks at 35ms intervals.
    - `MJ-AI-10` / `MJ-AI-11`: Parallelize `AgentPreExecutionRAG` scope searches (`Promise.all`), isolate `AgentRunWatchdog` sweeps per run (`{ provider, contextUser }`), and pause the watchdog interval when zero runs are active.
    - `MJ-AI-12` / `MJ-AI-13`: Replace 500ms SSE polling in `A2AServer` with event-driven `TaskStore.Subscribe` / `Notify`, cache the discovery `AgentCard`, and wire `TaskStore.CancelTask` (`AbortController`) to `AgentOperations.executeAgent()`.
    - `MJ-AI-14`: Short-circuit `ActionEngineServer.SnapshotInputParams` in $O(1)$ when execution logging is disabled and reuse a single `ClassFactory` action instance per `RunAction` lifecycle.
  - **Wave 3 (Angular Change Detection, Leaks & Algorithmic Hotspots)**:
    - `MJ-NG-4`: Add `ChangeDetectionStrategy.OnPush` and explicit `ChangeDetectorRef.markForCheck()` across `JoinGridComponent`, `SearchSuggestComponent`, `ArtifactTypePluginViewerComponent`, `ActionFormComponent`, `AIPromptFormComponent`, and Explorer AI/Communication dashboards (`AutotaggingPipelineResourceComponent`, `ExecutionMonitoringComponent`, `ModelPromptPriorityMatrixComponent`, `TagsResourceComponent`, `CommunicationMonitorResourceComponent`, `CommunicationLogsResourceComponent`, `CommunicationRunsResourceComponent`).
    - `MJ-NG-5`: Fix timer/listener/subject leaks across `MJNotificationsService`, `MessageListComponent`, `UserNotificationsComponent`, `ActionFormComponent`, `AIPromptFormComponent`, `AutotaggingPipelineResourceComponent`, and `ExecutionMonitoringComponent`.
    - `MJ-NG-6`: Pre-index and memoize hot template/filter/render paths in `ConversationChatAreaComponent`, `WhiteboardBoardComponent`, `EntityDataGridComponent`, `DataExplorerDashboardComponent`, and `MCPDashboardComponent`.

- 8ec184d: Two defects on the shared read path, both in `GenericDatabaseProvider`: a round trip nobody reads, and a SQL statement the database rejects.

  **`MaxRows:1` no longer pays a second sequential `COUNT(*)`.** A row-limited read that comes back full may have been truncated, so the provider buys the real total with a follow-up count — that is what makes Explorer's "100 of 299" correct, and it is unchanged for every limit above 1. At a limit of exactly one row it can only ever confirm a number already in hand, and the callers that use that shape (record-map lookups, single-key resolves) never read `TotalRowCount`. Measured on a live tenant over a 120-second census: 1,000 record-map lookups fired 721 of these counts and 800 row lookups fired 600 — 1,321 extra round trips totalling 9,760 ms, 11.4% of all SQL time in the window. Observable change, confined to `MaxRows:1`: a hit now reports `TotalRowCount: 1` rather than the whole view's row count.

  **User search on a `FullTextSearchEnabled` entity with no `FullTextSearchFunction` returns results instead of a syntax error.** The branch was entered on the flag alone and the function name was interpolated with `?? ''`, emitting `... FROM "schema".""('term')` — rejected on every user search of such an entity, with no fallback. The two columns are independent (the flag can be set by hand, or by a metadata sync before CodeGen has minted the function), so a null/blank name now falls through to the per-field `LIKE` path, which needs no database object. Composed with the existing field-level-security condition, not substituted for it.

- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).
- c65f754: Implement 4-pillar MJServer / MJAPI horizontal and vertical scalability architecture:
  1. **Pluggable Cache Invalidation Broadcast Hierarchy**: Add `BaseCacheInvalidationBroadcastProvider`, default `SequencedRoleBucketBroadcastProvider`, `AzureWebPubSubBroadcastProvider`, `AWSIoTCoreBroadcastProvider`, `GCPPubSubBroadcastProvider`, `CacheInvalidationBroadcastManager`, `GetCacheInvalidationsSince` delta catch-up query, `NegotiateCacheBroadcastConnection` query, `X-MJ-Cache-Seq` / `X-MJ-Server-ID` HTTP response headers, and $O(1)$ per-session `PushStatusUpdates` topic routing (`CreateSessionRoutingPubSub`) with `WeakMap` single-parse JSON memoization.
  2. **Per-Request & Per-Field GraphQL Overhead Elimination**: Apply `VariablesLoggingMiddleware` only to root `Query`/`Mutation`/`Subscription` fields (`ApplyRootVariablesLoggingMiddleware`), use zero-copy prototype delegation (`Object.create(shared)`) in `ProviderBase.CreateSharedMetadataShell`, lazily allocate RxJS transaction subjects in `SQLServerDataProvider`, cache decoded `jwt.JwtPayload` claims in `AuthCache`, and add short-TTL validation caching + `LastUsedAt` write throttling in `APIKeyEngine`.
  3. **Single-Flight `RunView` Coalescing & Bounded Batch Concurrency**: Deduplicate concurrent identical in-flight `InternalRunView` executions on non-transactional providers with deep-cloned result isolation and cap concurrent queries in `InternalRunViews` to `MaxConcurrentViewsPerBatch` (`8`).
  4. **Multi-Replica Horizontal Scaling (`MJ_SERVER_ROLE`)**: Support `'all' | 'api' | 'worker'` server roles (`ResolveServerRole`, `ShouldServeInteractiveTraffic`, `ShouldRunBackgroundWorkers`) to split interactive GraphQL/REST replicas from background job workers.
- 49d0d3c: Server-set query parameters, `Context` in query templates, and fingerprint-bound approvals (#4789 A17). All opt-in: a query with no server-set parameter and no `Context`, run without `RequireApproved`, renders and runs exactly as before.
  - **Server-set parameters.** `QueryParameterInfo.IsServerSet` mirrors the new column. `RunQueryParams.ServerParameters` carries values only server code sets; a caller value (`Parameters`) for a server-set parameter, for a name that reaches a composed query's server-set parameter, or for `Context` is refused with an error naming it, and logged. A required server-set parameter with no server value refuses the run. Server values are left out of `AppliedParameters`, bound in materialized reads, and never read from a GraphQL request. `SERVER_ONLY_RUN_QUERY_PARAMS` / `StripServerOnlyRunQueryParams` name `TimeZone` and `ServerParameters`.
  - **`Context` in templates.** `{{ Context.UserID }}`, `UserEmail`, `UserName`, `Now`, `Today`, `StartOfWeek/Month/Quarter/Year`, worked out on the server from the context user, the clock and the run's `TimeZone` (UTC when unset), and only when the template reads them. Query extraction keeps no parameter row for `Context`.
  - **Approvals.** Queries (`Status`), user views, dashboards and components (`ApprovalStatus`): a save that moves the status to Approved records the context user, the time and a fingerprint of the definition as stored (`ComputeQueryFingerprintAsync` and siblings in `@memberjunction/core-entities`); client values for those columns are ignored. `Get*ApprovalStateAsync` reports `Current`, `Stale` or `NotApproved`. New `MJDashboardEntityServer`. `RunQueryParams.RequireApproved` refuses a run unless the query, and each query it composes, has a current approval.
  - **Caches.** The RunQuery result-cache fingerprint (the `CacheLocal` layer and the external-source cache) now covers `ServerParameters` and the `Context` values a query reads; a result that reads `Context.Now`, and a `RequireApproved` run, are never cached.
  - Integration bundle `query-approvals` (IT120).

- 0a348e2: `RunViewParams.SkipTotalRowCount` — an explicit caller opt-out of the extra COUNT round trip. A row-limited read that comes back exactly full runs the count SQL as a second, sequential query, and a paginated read counts up front; a caller that only consumes `Results` can now skip both. (`next` already skips the full-page count for a `MaxRows: 1` probe; this covers every other read that never reads `TotalRowCount`.) With the flag, `TotalRowCount` is the number of rows returned; `count_only` ignores it. Calls with the flag get their own RunView cache slot (`strc:1`), so a counted and an uncounted result are never served for each other. The integration engine's per-record match lookups set it explicitly.
- 374b1a4: Properties on user views (#4789, A14): a view can declare named, typed inputs, each of which adds one predicate on a field when a run gives it a value or it has a default. A property whose `AllowOverride` is false can be set only by server code. A view without properties runs, saves and caches exactly as before.
  - `@memberjunction/core`: `RunViewParams.Properties` (values a client may set) and `RunViewParams.ServerProperties` (server only; added to `SERVER_ONLY_RUN_VIEW_PARAMS`, so the REST view routes strip it). New `viewProperties` module: `ValidateUserViewProperties` (save-time checks), `ResolveViewPropertyValues` (value from server values, then client values, then the default; refuses unknown names, a client value for a locked property, a wrong type, and a required property with no value, each naming the property) and `BuildViewPropertyFilter` (typed literals through the platform dialect; `IN` takes a list). Both properties maps are part of the result-cache fingerprint and of `RunViewParams.Equals`. In the browser a run carrying properties is never merged with other callers' runs, never cached locally, and never sent through the cache-check transport (which carries dynamic runs only). `IsPropertyValueOfType` is exported from the context-token module.
  - `@memberjunction/core-entities`: `MJUserViewEntityExtended.Validate()` checks the view's `Properties`.
  - `@memberjunction/generic-database-provider`: a stored view's property predicates are ANDed after the view's own clause and `ExtraFilter`, screened, and field-security checked; row-level security applies on top unchanged. Before the cache lookup the provider works out the values (token defaults with the context user and the run's `TimeZone`, UTC when none), so the server cache keys on what the run uses; a run it would refuse skips the cache and is refused with its message.
  - `@memberjunction/server`: `RunViewByIDInput`, `RunViewByNameInput` and `RunViewGenericInput` accept `Properties` (JSON). No input accepts `ServerProperties`. `RunViewByID` / `RunViewByName` now return the provider's `ErrorMessage`.
  - `@memberjunction/graphql-dataprovider`: sends `Properties` on stored-view runs; throws for `Properties` on a dynamic run or any `ServerProperties`.
  - `@memberjunction/ng-entity-viewer`: a view with properties is run by its ID with the new `Properties` input, for every view type, paging, the count and the export; a read-only chip row lists each property (a locked one reads "set by server") and shows a refusal. The view config panel gets a Properties tab (add, edit and remove properties: name, type, description, default as a fixed value or a token with an offset, required, allow override, target field and operator), and the workspace saves them onto the view.
  - `@memberjunction/integration-test-suite`: IT136, `view-properties-client` (VP1–VP5, client transport).

- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [142d524]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/aiengine@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/sql-dialect@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ai-vectors-memory@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/query-processor@6.2.0-edge.6
  - @memberjunction/encryption@6.2.0-edge.6
  - @memberjunction/queue@6.2.0-edge.6
  - @memberjunction/geo-core@6.2.0-edge.6
  - @memberjunction/sql-parser@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- 3b0e8db: Abstract `SaveReturnMode` return-context resolution (`SaveReturnContext`, `ResolveSaveReturnContext`, `GetDatestampSelectColumnsSQL`) into `GenericDatabaseProvider` and expose the dialect-specific `ProjectSaveCallToDatestamps` hook implemented by both `SQLServerDataProvider` and `PostgreSQLDataProvider`.
- 39b35f1: Real-time task graph workflow UX, continuation synthesis with step outputs and artifacts, single-step delegation folding, per-user runnable agent directory & task graph validation, and a redesigned AI Agent Workflows & Tasks Command Center (#5878).
  - **Single-step task graph folding (`@memberjunction/ai-agents`).** `LoopAgentType.DetermineNextStep` automatically folds single-node `Tasks` emissions with no dependencies into an in-turn `Sub-Agent` step (`terminateAfter: false`) so single-agent delegations complete in a single conversation turn without spawning a background task graph, while preserving durable `Tasks` execution for multi-step (`2+` node) workflows. When an orchestrator with `ArtifactCreationMode = 'Never'` or `'System Only'` delegates a folded step to a specialist agent that produces artifacts, `AgentRunner.ProcessAgentArtifacts` resolves the specialist's `DefaultArtifactTypeID` and creation mode so deliverables are persisted and attached to the conversation message.
  - **Per-user runnable agent directory, pre-submission task graph validation, and sub-agent workflow propagation (`@memberjunction/ai-engine-base`, `@memberjunction/aiengine`, `@memberjunction/ai-core-plus`, `@memberjunction/ai-agents`, `@memberjunction/task-graph`, `@memberjunction/server`).** `AIEngineBase.GetUserRunnableAgentDirectory(user)` caches a per-user directory of active top-level agents permitted by `CanUserRunAgent`, invalidated on agent and permission changes. `BaseAgent` preloads `availableAgentCount` / `availableAgentDetails` into prompt templates, validates `Tasks` step targets before submission (converting unknown or restricted agent/action references into a self-correcting `Retry` step with the user's permitted agent list), propagates `conversationDetailId` and `Paused` workflow-awaiting state from sub-agents (`Workflow Planner`) to parent runs (`Sage`), includes `agentRun.Message` in sub-agent result markdown, and settles/reinvokes ancestor runs along `ParentRunID` in `TaskGraphDispatcher` and `TaskGraphContinuationDeliverer`.
  - **Live task graph telemetry, isolated step artifact persistence, and adaptive continuation delivery (`@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/conversations-runtime`).** `TaskGraphAgentRunner` resolves the originating `ConversationDetailID`, passes `inputArtifacts: []` to isolate task-graph step runs from earlier conversation turn artifacts, and forces `behavior: 'create-new'` when persisting step deliverables so sibling/prior artifacts are never overwritten as `v2`. `AgentRunner.ProcessAgentArtifacts` infers `Research Content` (`report.html`) and extracts `report.name` / `report.description` / `synthesis.executiveSummary` for report-producing specialist steps. `TaskGraphContinuationDeliverer` strips inherited upstream keys from merged `OutputPayload`s, updates the originating workflow message in-place when no intervening messages were sent (`origin.IsLatest`), or posts a bottom continuation reply linked via `ConversationDetail.ParentID` when intervening messages were sent while the workflow ran.
  - **First-class inline Workflow Execution Card, Workflow Context Header, & real-time chat reconciliation (`@memberjunction/ng-conversations`).** `ConversationChatAreaComponent` and `MessageItemComponent` reconcile live `TaskGraphProgress` frames in place, deduplicate parent container tasks from executable step rows, strip inherited upstream payload keys from step summaries, and render a relational `.workflow-continuation-banner` (`Completed workflow · <Name> · View workflow ↑`) on bottom continuation replies that scrolls to and highlights the originating workflow turn.
  - **AI Agent Workflows & Tasks Command Center (`@memberjunction/ng-conversations`, `@memberjunction/ng-tasks`, `@memberjunction/ng-explorer-core`).** Redesigned `TasksFullViewComponent` with a 5-metric KPI telemetry ribbon, instant search and status/agent filters, a **Workflow Cards** DAG view, a second-resolution **Execution Timeline & DAG** waterfall view, and a slide-over **Step Inspector Drawer** with one-click navigation back to the originating conversation.

- a9344ad: The Create row-level-security check now projects NULL fields into its candidate row, as the Update post-image check already does.

  `CheckCreateRLS` left NULL fields out of the synthetic row it tests the filter against, so a create filter that references a nullable column the new row leaves NULL failed with `Invalid column name` instead of evaluating. Example: a create filter `OwnerUserID = '{{UserID}}'` on `MJ: Projects` turned "save a shared folder" (OwnerUserID NULL) into a SQL error rather than a clean "Access denied", and a filter with an `OwnerUserID IS NULL` branch could never pass. NULLs are now emitted as typed `CAST(NULL AS <type>)`, and the now-unused `includeNulls` parameter on `BuildRLSSyntheticRowProjections` is removed.

- a0db1fb: `mj sync` keeps `@env:` references on pull, adds `pushWhen` and `@env:VAR?optional`, and fixes pull, push and validate defects.
  - **Pull keeps `@env:` references.** A file value written as `@env:VAR` keeps the reference after `mj sync pull` under `merge` and `overwrite`, also with `--multi-file`: in a field, inside JSON fields (and their `@file:` JSON side files), in `@lookup:` criteria and create fields, in `collections`/`embeds`/`extension` items, and in `primaryKey`. The resolved value (often a secret) is no longer written into the file. When `VAR` is set and differs from the database, pull warns without printing either value. Pull finds an existing record by the key variable's value. When a top-level record's key variable is not set, pull stops before it writes any file; for a child record's key, it stops with an error that names the file and the variable. Pull also stops before it writes any file when a record file in the folder cannot be read, so it never writes that file's records again as new files.
  - **`pushWhen`.** An entity folder's `.mj-sync.json` can set `"pushWhen": "@env:VAR"`. Push runs over the folder only when `VAR` is `true` or `1`; otherwise it skips and logs the folder and does not fail. `--format=json` lists skipped folders in `data.skippedDirectories`.
  - **`@env:VAR?optional`.** When `VAR` is not set, push leaves the field out of the save and warns, and still pushes the rest of the record.
  - **Fix:** `mj sync pull --merge-strategy`, `--preserve-fields` and `--exclude-fields` were accepted and ignored. They now override the folder's pull settings for the run.
  - **Fix:** `mj sync push --dir=<entity folder>` failed with "No entity directories found". It now pushes that folder, with root settings from the nearest parent root `.mj-sync.json`. `mj sync validate --dir=<entity folder>` now validates that folder (before, it validated only its subfolders).
  - **Fix:** `mergeStrategy: "skip"` rewrote files and counted them as updated. It now leaves them alone and counts them as skipped.
  - **Push does not print `@env:` values:** the verbose diff and the change report show `<hidden>` / `<from @env:VAR>`, and save errors show `<from @env:VAR>` for values of 6 or more characters. In a SQL Server SQL log, push leaves env-sourced fields out (`-- <Entity>.<Field>: not recorded, value comes from @env:VAR`); a replayed create then gets the column default, or fails if the column is NOT NULL with no default. Push warns, with names only, about what it cannot leave out (an env-sourced primary key, a value still in the log, other providers' logs). On create, a `primaryKey` written as `@env:VAR` stays in the file when the database saved the variable's value as the key. Push resolves an `@env:` `primaryKey` of a `collections` child and of a record to delete.
  - **`?optional` in `@lookup:`** is an error in validation and push.
  - **`mj sync watch`** chooses folders as push does, honors `pushWhen` and `?optional`, resolves an `@env:` primary key, matches field names without case as push does (and sets a virtual property such as `TemplateText` as written), and masks `@env:` values in its output. When one file fails, watch prints the error and goes on watching. Its SQL log leaves env-sourced fields out of the SQL statements, but the record-change data in that log can hold the old database value of an env-sourced field.
  - **Fix:** push and watch now apply `.mj-folder.json` defaults, from the sync root down to the record file's folder (a deeper folder wins; any `.mj-folder.json` wins over the entity's `.mj-sync.json` defaults). An unset `?optional` variable in a default skips that default. Validation no longer asks for `entityName` in `.mj-folder.json`.
  - **Fix:** `--update-existing` / `--create-new` (and their `--no-` forms) now reach the pull. `--multi-file` does not use them.
  - **Fix:** `--multi-file` reads an empty target file as no records. With `--since`/`--incremental` it removes the entries of soft-deleted records from the file, and no longer deletes the whole file when a deleted record's `Name` equals the file name.
  - **Fix:** with `--incremental`, a record whose lookup push deferred now gets its deferred fields saved. The record keeps its earlier checksum in the file, so each later `--incremental` push checks it again until the record changes. A deferred child finds its `@parent:` record from the main pass.
  - **Fix:** `mj sync validate` now honors the root `ignoreDirectories` and reads the record files the way push finds them (before, it found none from the usual working folder). Two entries for the same record that set a field to different values are an error that gives the `path:line` of each entry. A `@template:` value is an error, because push does not support it. Because validation now checks record files, `mj sync push --ci` can stop on errors that earlier versions did not find (unknown fields and top-level keys, a `__mj_` field or the primary key in `fields`, `@template:`, `?optional` in `@lookup:`, missing `@file:` targets, conflicting entries); fix the files or use `--no-validate`. A read-only field that push ignores, such as a joined display field that pull writes, is a warning that names `pull.ignoreVirtualFields` for a virtual field and `pull.excludeFields` for another field. Validation matches field names without case, as push does.
  - **`@memberjunction/generic-database-provider`:** `SqlLoggingOptions.TransformStatement` rewrites each statement before the SQL log session reads or prints it.
  - **Fix:** `mj sync watch` sees file changes again. It watches each entity folder and picks the record files push reads (`filePattern`, default `*.json`, dot files included, no `.mj-*.json` files) and `.md`/`.txt`/`.html`/`.liquid`/`.sql` files itself, because chokidar 5 does not support glob patterns. A change event for the content watch itself just wrote is ignored, so one edit gives one sync.
  - **Fix:** `--multi-file` pull also finds an existing record in the folder's other record files, so it keeps that record's `@env:` references instead of writing the database value.
  - **Fix:** pull leaves out a read-only field whose database value holds the value of an `@env:` reference in the record file (for example a key path built from an `@env:` key; a UUID matches without case), and removes such a field that the file already holds, with `merge` too.
  - **Fix:** push and watch leave the SQL-log SET line of a field skipped for an unset `?optional` variable out of the log, by name, so a full-row save does not log the field's database value.
  - **Fix:** push's error for an unset `@env:` variable names the record file with the line where the record starts, the entity and the field (for a composition child, its path such as `collections.Lines[0].fields.Name` and its entity; no line for a file that uses `@include`).

- 7e72c86: Phase 2 fresh efficiency and quality audit across Core Data Primitives, Task Graph Engine, AI Agent Runtime & PayloadManager, High-Volume Telemetry SaveReturnMode, and Angular Chat / Step Inspector UI:
  - **Core Data Primitives (`@memberjunction/core`, `@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/server`, `@memberjunction/templates-base-types`)**:
    - Restore lazy `_raw` `BaseEntity` hydration on `GetEntityObject()` + `LoadFromData()` (`20.87x` faster, `-100%` `EntityField` allocations on read-only `entity_object` views) while guarding subsequent `LoadFromData()` calls on already-loaded instances.
    - Support runtime `options.SaveReturnMode === 'datestamps_only'` projection in `SQLServerDataProvider.WrapSaveCallForResult`.
    - Eliminate duplicate `DiffObjects()` and `CreateUserDescriptionOfChanges()` calls in `GenericDatabaseProvider.Save()`.
    - Add precomputed `FieldMappingPlan` in `ResolverBase.ArrayMapFieldNamesToCodeNames` and `O(1)` `EntityInfo.FieldByCodeName()` lookup.
    - Deduplicate `entity.GetAll()` across `DatabaseProviderBase.Save()` and `BaseEntity.finalizeSave()` via `__mj_preMerged`, mark unpopulated virtual fields `NotLoaded = true` on new `datestamps_only` inserts, compute `ProviderBase.prepareSmartCacheCheckParams` fingerprint before widening `param.Fields`, and avoid double property reads in `NunjucksSandbox.guardMemberLookup`.
  - **Task Graph Engine (`@memberjunction/task-graph`)**:
    - Collapse `TaskGraphDispatcher.pollOnce` from `6 + 13G` to `3 + 2G` DB queries via a single `loadGraphState` per active graph per poll, gate `checkHumanTaskCompletion` with an in-memory `pendingHumanTasks` set, pass pre-hydrated `ClaimedTaskCandidate` into `executeClaimed` (`0` re-queries), parallelize `TaskGraphService.Submit` and `persistComputedLayout`, and complete `AgentSpecSync.LoadFromDatabase` round-trip hydration.
  - **AI Agent Runtime, Prompts & PayloadManager (`@memberjunction/ai-agents`, `@memberjunction/ai-prompts`)**:
    - Gate `BaseAgent.runPostRunCompaction` on `!IsVolatileResultMessage(msg)` and `!msg.toolCalls?.length`, reuse `_promptRunner`, queue compaction steps via `_stepSaveQueue`, and account for compaction steps in `_treeBudget`.
    - Remove synchronous `stepEntity.Save()` queue bypasses in `checkExecutionGuardrails` and `validateSuccessNextStep`, and route `AIPromptRunner.executePromptInParallel` parent completion save through `queuePromptRunCompletionUpdate`.
    - Fix `PayloadManager.mergeAllowedPaths` `arguments[2]` warning bug and cache compiled glob/wildcard `RegExp` and parsed path specs statically (`49,150x` fewer regex compilations).
    - Add `O(1)` reference + metadata snapshot fast path to `BaseAgent.capturePromptStepMessages` (`16.2x` faster) and memoize child template placeholder analysis.
  - **High-Volume Telemetry `SaveReturnMode: 'datestamps_only'` (`@memberjunction/ai-core-plus`, `@memberjunction/ai-agents`, `@memberjunction/ai-prompts`, `@memberjunction/actions`)**:
    - Pass `{ SaveReturnMode: 'datestamps_only' }` in `AgentRunStepSaveQueue`, `BaseAgent._agentRun.Save`, `BaseModelRunner._promptRunQueue`, and `ActionEngineServer._logQueue`.
  - **Angular Chat, Task Graph & Step Inspector (`@memberjunction/ng-conversations`, `@memberjunction/ng-ai-test-harness`, `@memberjunction/ng-core-entity-forms`)**:
    - Memoize `DisplayArtifacts`, `SupportingArtifacts`, and single-pass `buildWorkflowStepSummaries` in `MessageItemComponent`, memoize JSON parsing and graph layout positions in `AIAgentRunStepDetailComponent` and `MJAIAgentRunFormComponentExtended`, add `ShouldReplaceDetailAgentRun` guard and `RefreshRenderedMessage` in `ConversationMessageListComponent`, migrate `artifactPaneWidth` from `localStorage` to `UserInfoEngine`, and remove redundant `MJ: AI Agent Runs` query in `AIAgentRunDataHelper`.

- 006a5e7: A NULL `binary(n)` / `varbinary(n)` field no longer breaks the row-level-security synthetic row on SQL Server.

  The Create and Update post-image RLS checks project NULL fields as typed `CAST(NULL AS <type>)`, with the length taken from `MaxLength`. `MaxLength` is a character count and is 0 for the binary types, so a NULL `varbinary(16)` became `CAST(NULL AS VARBINARY(0))`, which SQL Server rejects, and the save failed with a SQL error. Binary types now keep their byte length (`field.Length`). `varbinary(MAX)` and PostgreSQL (`BYTEA`) were not affected.

- 8c120db: Cached RunQuery results now carry the definition of the query that produced them, so an edited query's old results are no longer served. A read under another definition misses; a client's cache check is answered stale when its slot came from another definition; on a shared cache a mismatch holds back writes instead of deleting the slot. The server where an edit was saved deletes the query's slots, and those of queries that compose it, once the edit settles. Slots are keyed by the resolved query, so requests by ID, by name or by both share one. Query extraction rewrites the shared cache slots once per save instead of once per row. The SQL Server cache-status check now reads the documented `TotalRows` column. A client talking to a server that predates the definition check (during a rolling deploy) retries its cache check without the definition, and tries it again a few minutes later.
- 17a4137: Security: the SQL screens now read quotes, identifiers and comments the way the database does. A new dialect-aware scanner, `ScanSQLForScreening` in `@memberjunction/global`, replaces the regex behind `StripSQLStringLiterals`. It understands T-SQL `[…]` identifiers, double-quoted identifiers, `''` escapes, PostgreSQL `E'…'` and dollar-quoted strings, and `--` and nested block comments. It rejects text it cannot classify, such as an unterminated literal. Before this change, a quote inside a bracket identifier, a comment, or a PostgreSQL string opened a literal the database never saw, so `ValidateUserProvidedSQLClause` and `SQLExpressionValidator` accepted a stacked statement hidden behind it. Providers now pass their dialect to the clause, aggregate and ad-hoc query screens. `SQLValidationOptions.Dialect` and the optional `dialect` argument of `ValidateFullQuery` and `StripSQLStringLiterals` let other callers do the same. Without a dialect, SQL must pass under both SQL Server and PostgreSQL rules. A full query must open with the unquoted keyword `SELECT` or `WITH`, compared in ASCII. The GetData resolver screens exactly the text it runs: it trims the query, and it no longer screens a copy in which literal `\n`, `\r` and `\t` sequences are rewritten. A query that passed only because of that rewriting, such as one whose first real line follows a `--` comment ending in a literal `\n`, is now refused.
- 2ca8690: Security: dataset reads no longer run caller SQL or ignore the caller's permissions. The `GetDatasetByName` and `GetDatasetStatusByName` GraphQL queries now screen every `ItemFilters[].Filter` with the same AST screen as a RunView `ExtraFilter` (one statement, read-only, subqueries only over entity base views the caller can read) and pass the session user to the provider; `GetMultipleDatasetStatusByName` passes it too. With a context user, `GenericDatabaseProvider` now requires read permission on each dataset item's entity, applies the user's read row filter to the item query and its status query, and keys the item's cache slot by that filter. A client filter that fails the provider denylist refuses its item. `MJ_Metadata` stays loadable by every authenticated principal. Dataset rows returned over GraphQL get the same encrypted-field API policy as other read paths.
- c7d1170: Security: client SQL fragments reach RunView only through the base-view clause screen. The screen moves from MJServer's `ResolverBase` into `@memberjunction/generic-database-provider` as `ClientClauseScreen`, and the provider exposes it as `ScreenClientClause`. It now also guards `RunViewsWithCacheCheck` (which also gets the `view:batch` API-key scope check), every ad-hoc list source by default (client-supplied, from the list and audience actions, or rebuilt from a stored list snapshot), the REST view routes (which also refuse a `ViewEntity` that was not loaded as an entity), and a saved view's stored WhereClause and sort (on save, and again when the view runs). The screen refuses a subquery over an entity the acting user reads under a row filter (role row-level security or an API-key row filter) or with denied fields, the queried entity included, because a subquery reads the base view without them; the ad-hoc SQL screen uses the same rule. Both screens read table references from a walk of the whole parse tree (subqueries in CASE branches, HAVING and window clauses included, and every FROM item even when an alias repeats), refuse SQL whose SELECT keywords the walk does not account for, refuse a table function in FROM unless it is an unqualified built-in that reads only its arguments, and skip only the parse wrapper's own FROM item. `SQLParser.IdentifierAliases` exposes the names a fallback parse renamed, so bracket-quoted CTE names still resolve. The fallback takes those names from a prefix the SQL does not contain and keeps each one a separate token, so every name in that map is one the parser renamed. `SQLParser.IsIdentifierAliasName` reports that name form, and both screens refuse client SQL that uses it. The ad-hoc SQL screen exempts a FROM item as a CTE reference only when it is unqualified (`dbo` counts as a schema), is in the scope of a WITH that declares the name (its own SELECT or an enclosing one; a CTE body sees the CTEs before it, itself on SQL Server, and every CTE of a PostgreSQL WITH RECURSIVE list), and matches by the dialect's identifier rules (case-insensitive on SQL Server; on PostgreSQL unquoted names fold to lower case and quoted names match exactly). The parse-tree walk takes time linear in the size of the parse tree, and the fallback renaming and the forbidden-function check take time linear in the size of the SQL. A schema-qualified table reference, `dbo` included, resolves only to an entity in that schema. Client clauses may no longer call the functions the dialect forbids in caller SQL (`CallerSQLForbiddenFunctions`), and that shared list now also covers `pg_sleep*` on PostgreSQL and `OPENXML` on SQL Server. The rubric comparison matrix and the conversations UI (the tasks view, task search and the agent artifact lookup) now read the IDs they filter by with their own RunView instead of a subquery over those views; the conversations Tasks tab rebuilds that filter on every load and refresh. On PostgreSQL the screen reads `[Name]` bracket identifiers as the PostgreSQL provider does. Every RunView caller also gets a bracket- and `E''`-aware check that refuses statement separators and comments in filter, sort and search fragments, and a view ID is spliced into SQL only when it is a GUID. A stacked statement hidden from the keyword denylist by a quote inside a bracket identifier no longer reaches the database on these paths.
- 79d4f27: Security (C9): a client filter fragment must now be one balanced SQL expression, read the way the database reads it, so it cannot close the parentheses the server wraps it in and take server-side row filters out of force. Text the lexer cannot read with certainty is refused.
  - **`IsBalancedSQLFragment` (sql-parser).** Reads a WHERE fragment with the dialect's lexer and refuses it when it closes a parenthesis it did not open, leaves one open, ends inside an unterminated string literal, quoted identifier or comment, contains `;`, or contains a comment (allowed only with the new `AllowComments` option, which the provider uses for admin-written custom view WhereClauses). On PostgreSQL it also refuses characters outside ASCII outside string literals and quoted identifiers, dollar-quoted strings and any other `$` outside a name, an escape string followed by another string literal, and a string placed directly after a name containing `@` or `#` (or a number ending in `e`).
  - **`SplitTopLevelAndTerms` (sql-parser).** Splits a fragment at its top-level ANDs (not inside parentheses, CASE … END or a BETWEEN, and on PostgreSQL not inside a SQL Server-style `[…]` name), or returns `null` when it has a top-level OR.
  - **`LexSQL` (sql-parser).** A `--` line comment now ends at a CR as well as an LF, as on SQL Server and PostgreSQL.
  - **MJServer boundary screen.** `assertClientClauseUsesEntityBaseViews` checks the fragment on its own before its wrapped parse, so `1=1) OR (1=1` is refused for `ExtraFilter`, `OrderBy` and `OverrideExcludeFilter` on `RunDynamicView`, `RunViews`, `RunViewByID` and `RunViewByName`. It also refuses a backslash inside a quoted string or identifier, because the screen's parser reads `\'` inside a plain literal as an escaped quote where SQL Server and PostgreSQL do not.
  - **Provider WHERE assembly.** `GenericDatabaseProvider` checks `ExtraFilter`, `OverrideExcludeFilter` and a stored view's rendered `WhereClause` with its own dialect before splicing them next to row-level security, API-key row filters and guest scope, on every RunView path including `RunViewsWithCacheCheck` and `GetRunViewsDatabaseStatus`. When the platform rewrite (`TransformExternalSQLClause`) changes an `ExtraFilter` made of top-level AND terms, the new `PrepareExtraFilterSQL` rewrites, checks and parenthesizes each term on its own, so a predicate a PreRunView hook ANDed on stays a separate term. New protected helpers: `AssertClauseBalanced`, `PrepareExtraFilterSQL`.
  - **Multi-tenancy hook.** `CreateTenantPreRunViewHook` refuses a filter that fails the check and builds `(<ExtraFilter>) AND (<tenant predicate>)`, with the tenant predicate in its own parentheses.

- 5f707d1: SQL Server entity saves and deletes now send their values as typed parameters instead of pasting them into the batch as literals. The statement keeps its DECLARE / SET / EXEC shape with `SET @Name$ = @p$0`, so its text is the same for every record of an entity (for a given set of fields) and SQL Server reuses one cached plan instead of compiling every save. Each parameter is typed from its column (`nvarchar(100)`, `uniqueidentifier`, `bit`, …); `decimal`, `numeric`, `money` and `smallmoney` are sent as their exact text, because the driver would round them through a double. Record Change values are typed from the Record Changes columns, so their text is stored as Unicode. The SQL log, migration captures, error messages and TransactionGroup items get the literal form: the same statement with the values written back in, as before. `SaveSQLResult`, `DeleteSQLResult`, `ExecuteSQLOptions` and `SaveSQLFragment` gain an optional `literalSQL` for that. Date and time values (`date`, `time`, `datetime`, `datetime2`, `datetimeoffset`, `smalldatetime`) are sent as their ISO-8601 text, so nothing depends on the server's time zone: the stored offset is `+00:00`, seconds round as before, and year-boundary values such as `0001-01-01` and `9999-12-31` still save on servers outside UTC. A number field whose value is not a finite number (an empty string, `abc`) fails the save, as it did before, instead of storing `0` or NULL. `sql_variant` values stay inline literals, so SQL Server still picks their base type from the value. If the startup `datetimeoffset` probe fails, it is retried after 30 seconds rather than on every call. `sysname` columns are sent as text; they used to be written unquoted and fail. The public `GetSaveSQL` returns the statement with its values written in.
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [d29b5c2]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [5f707d1]
- Updated dependencies [d1b1958]
- Updated dependencies [03c085c]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/aiengine@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/sql-parser@6.2.0-edge.5
  - @memberjunction/sql-dialect@6.2.0-edge.5
  - @memberjunction/ai-vectors-memory@6.2.0-edge.5
  - @memberjunction/encryption@6.2.0-edge.5
  - @memberjunction/queue@6.2.0-edge.5
  - @memberjunction/query-processor@6.2.0-edge.5
  - @memberjunction/geo-core@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- dde482c: A client's `BypassCache` now reaches the database on the smart-cache-check transport.

  `BaseEngine.Config(true)` in a browser could not escape a stale server cache slot. A `RunView` that
  asks for `BypassCache: true` alongside `CacheLocal: true` is routed down the smart-cache-check
  transport, and that transport never carried `BypassCache` — the client omitted it from its input map
  and the resolver omitted it from the params it handed the provider.

  The omission **inverted** the caller's intent rather than merely losing it. A bypassing param is
  ineligible for a cache status, so none is attached — and a missing `cacheStatus` is also how "the
  client has nothing cached yet" arrives, which is the server's cue to answer from its OWN cache
  without touching the database. So the strongest available "read true database state" landed on the
  one path most likely to avoid one, and a slot left stale by a missed invalidation could not be
  escaped from a client until the process restarted. The field's own documentation says the opposite
  ("the query always hits the database"), as does the GraphQL input type this transport already uses
  ("the pre-check cache lookup is skipped").

  The write half was already correct (`runViewCacheEligible` begins with `!param.BypassCache`), so a
  bypassing result was never stored — only the read was wrong, which is why it looked consistent from
  every individual vantage point.

  Fixed at all three sites: the client sends the field, the resolver forwards it, and a bypassing item
  skips the server-cache consult and goes to the database. No schema change was needed — the input type
  has always declared it.

  This is the third field found missing from the same pair of maps, after `Aggregates` (B40) and
  `DataSource`. The new resolver tests pin all three, so a fourth omission fails in CI rather than in a
  consumer's UI.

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

### Patch Changes

- fcf8e1c: A value encrypted with a key this install doesn't have now logs one warning per key instead of an error on every load.

  An app can ship values already encrypted with its own key, an MJ Encryption Key whose material only some installs are given (say, an environment variable). On an install without that key, every load of every such row logged `Failed to decrypt field …`, at MJAPI startup too, because the credential engine loads all credentials.
  - **`EncryptionKeyUnavailableError`** (code `ENCRYPTION_KEY_UNAVAILABLE`). `EncryptionEngine` throws it when reading a key fails and the key's source reports it doesn't hold the key (`KeyExists` is false), for example an unset environment variable. Any other failure is thrown as before. The check runs only after a failed read, so a remote key source costs nothing extra on the normal path.
  - **`IsEncryptionKeyUnavailable(err)`** checks the code rather than the class, so it still works when two copies of the package are loaded. **`ReportEncryptionKeyUnavailable(err)`** logs one warning per key per process, naming where the key is looked for.
  - **Decrypt on load** (`GenericDatabaseProvider`) and **API decryption** (`ResolverBase`) report an unavailable key once and leave the value as it was: still encrypted on load, the encrypted sentinel in an API response. Other decrypt failures are still logged as errors.

- e1942c7: Close stacked-SQL injection through RunView `Aggregates[].expression`. The provider no longer runs a caller's aggregate text. Each expression must be a single aggregate function call over the entity's columns, and the query runs the SQL that the new `CheckAggregateExpression` (in `@memberjunction/sql-parser`) rebuilds from the checked parse tree, with the dialect's quoting. Any other expression returns a per-aggregate error, and the rows and the other aggregates still load. Some expressions that used to run are now refused: arithmetic or functions around the aggregate call (`SUM(x) + 1`, `ROUND(AVG(x), 2)`, `SUM(x) / COUNT(*)`), `CONVERT` (use `CAST`), window clauses, PostgreSQL `FILTER (WHERE …)` and `EXTRACT`, a backslash inside a quoted string or identifier, and `COUNT_BIG(*)` and `TRY_CAST`, which the parser cannot read. The GraphQL boundary screen that guards ExtraFilter and OrderBy now also screens aggregate expressions. `SQLParser.HasStackedStatements` now reads tokens with the dialect's lexer, so a statement separator after a PostgreSQL `E'…'` string is no longer missed. A column reference in an aggregate resolves by `IdentifierMatches` (new in `@memberjunction/sql-dialect`), the rule the field-level security check reports with, so it resolves only to a column that check would report for that reference; a reference that rule does not match to a column is refused, even where the database would resolve it, and on an entity whose columns differ only by case a reference that is not the exact spelling of one of them is refused. A `LIKE … ESCAPE` clause is refused rather than dropped, a parenthesized `NOT (…)` keeps its grouping in the rebuilt SQL, and the lexer reads a PostgreSQL dollar-quote tag that contains non-ASCII letters.
- bdea87a: A recorded UPDATE now carries only the fields the save changed, so replaying a Metadata_Sync migration no longer resets the target row's other columns.

  Metadata_Sync migrations are SQL logs of `mj sync push`. The logged form of an update passed every column of the row as it stood in the recording database, even though the push had changed one field. Replayed on a deployment, it overwrote every setting that deployment had tuned on that MJ-owned row. `V202609221852__v6.2.x__Metadata_Sync.sql` changed only `AllowUserSearchAPI` on `MJ: Content Items`, and its replay also reset a consumer's `TrustServerCacheCompletely = 0`. With the cache back on, that consumer's content-vectorizing worker re-read a cached list of pending items and re-embedded the same batch for hours. The same migration rewrote 18 entity rows and 2 entity-field rows in full.
  - **New hook `GenericDatabaseProvider.RenderReplayUpdateSQL(binding, entity, changedFieldValues)`.** It mirrors the create-side `RenderReplaySaveSQL` (#4503) and receives only the parameters whose fields are dirty. The default returns `undefined`, so dialects without an override (PostgreSQL) log exactly what they logged before.
  - **SQL Server overrides it.** The logged update is `EXEC spUpdate<Entity>` with the changed fields plus the primary key. The update procs keep any column whose parameter is not passed (`ISNULL(@p, [Col])`), which is the same contract not-loaded fields already rely on.
    - A field changed to NULL keeps its `_Clear` companion.
    - The replay form reuses the save's variable suffix, so it never consumes an extra `TransactionGroup` ordinal.
    - A save whose changes touch no proc parameter is logged as a SQL comment, because there is nothing to replay.
    - An entity with a hand-written update proc (`spUpdateGenerated` off) keeps the full-row form, because nothing promises that proc keeps unpassed columns.
  - **A forced save keeps the full-row form.** A save with `IgnoreDirtyState` (MetadataSync's `alwaysPush`) asked to re-impose the whole row, so its recording still does.
  - **The executed SQL is unchanged.** Execution still passes every column. Only the log form changed, and only for loggers that write the record-change-free form (`logRecordChangeMetadata` not `true`).

  Behaviour note: a recording now re-imposes only the values that MJ changed. A value MJ did not change, even one that differs on a consumer, is no longer written by the replay. Migrations published before this change still contain full-row updates, so consumers that tune MJ-owned rows should keep re-applying those settings after migrating.

- 68a7e3b: A transaction opened on a shared database provider no longer captures unrelated callers (#4786).

  The transaction now belongs to the async scope that began it (tracked with `AsyncLocalStorage` in `GenericDatabaseProvider`): that scope and everything it starts run on the transaction; any other caller on the same provider instance — another request on the global `Metadata.Provider`, a background timer — runs on the pool. Previously every query issued through the instance while `_transaction` was set ran inside it, so an unrelated read ran on the transaction's connection, an unrelated write was rolled back with it, and reads that queued behind its COMMIT failed with "The ambient transaction ended before this query ran".
  - SQL Server (`ExecuteSQL`, `ExecuteSQLBatch`) and PostgreSQL (`ExecuteSQL`, `RunColocatedSQL`) route to the transaction only for callers in its scope; `ignoreAmbientTransaction` keeps working inside the scope.
  - Savepoint SQL always reaches the handle, whichever scope settles a frame.
  - `RunAfterCommit` / `CapturePostCommitToken` from a caller outside the transaction no longer tie that caller's work to a transaction it is not part of — that work runs now, detached, on the pool, outside every transaction on the instance. If such a task opens its own transaction while another is open on the instance, it joins that one as a savepoint (logged); use an independent instance for that. `PendingIdlePostCommitTaskCount` is deprecated and always 0.
  - A caller outside the scope that _begins_ a transaction while one is open still joins it as a savepoint, now logged once per transaction; it stays in that transaction until the owner ends it.
  - A begin that fails no longer leaves a pending claim behind that would make work forked from the same scope a member of that scope's next transaction.
  - A begin that runs synchronously inside un-awaited work or an event listener makes the launcher part of the transaction (see "Who is in the transaction" in the transactions guide).
  - Work launched inside the scope that runs after it ends runs on the pool, as before, and never joins a later transaction.

- b653746: A capped or paged set operation (`UNION` / `INTERSECT` / `EXCEPT`) that has to be wrapped as a derived table now keeps its ORDER BY valid and its own row cap in force (#3778).

  The derived-table form is used when the set operation's own cap is not a plain row count, for example `TOP` on more than one branch. The set operation's ORDER BY moves outside the derived table, which used to have two problems on SQL Server:
  - **The ORDER BY could not bind.** It was moved as written, so `ORDER BY a.Name` named a branch's table alias outside the scope where that alias exists, and the query failed with `The multi-part identifier "a.Name" could not be bound`. Qualifiers are now dropped (`ORDER BY Name`) so the clause names the derived table's output columns.
  - **The set operation's own `OFFSET … FETCH` was dropped.** The inside was cut at the ORDER BY, so the cap after it was lost and the query returned rows its own cap excludes. That cap is now applied by a second derived table around the set operation, ordered the same way. It cannot stay in the original text: SQL Server refuses the branches' `TOP` and the set operation's `OFFSET` in one subquery.

  The original #3778 case, an unparseable query ordered by an aliased column, was already fixed when the row cap moved to editing the statement in place. Two SQL Server cases are added to the `runquery-rendering` integration bundle.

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
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [64b6fa5]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [af6f892]
- Updated dependencies [7316ac3]
- Updated dependencies [6d5c6ad]
- Updated dependencies [be3dae0]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [a28ce42]
- Updated dependencies [e1942c7]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/aiengine@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/encryption@6.2.0-edge.4
  - @memberjunction/sql-dialect@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/sql-parser@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/queue@6.2.0-edge.4
  - @memberjunction/query-processor@6.2.0-edge.4
  - @memberjunction/geo-core@6.2.0-edge.4
  - @memberjunction/ai-vectors-memory@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- dfe40a4: Binary fields work end to end, and persisted embeddings gain a binary float32 copy that loads about 14× faster than the JSON one.

  **Binary fields (varbinary / binary / image on SQL Server, bytea on PostgreSQL).** Previously a binary column reached `BaseEntity` as whatever the driver returned. A Node `Buffer` then serialized over GraphQL as `{"type":"Buffer","data":[…]}`, and saves wrote the base64 text into the column. Now a binary field's value is a **base64 string** everywhere above the database: in `BaseEntity`, every cache, RunView results and the GraphQL wire. Providers convert at the boundary. SQL Server binds a `0x…` hex literal, PostgreSQL binds a `Buffer`, and rows read back become base64, including rows returned from a transaction group save. CodeGen now declares a length-less `varbinary` parameter as `varbinary(MAX)`; it used to emit `varbinary`, which T-SQL truncates to one byte. Generated getters document the encoding, and generated forms skip binary fields.
  - **`RunView` omits binary fields by default.** Set `IncludeBinaryFields: true`, or name a binary field in `Fields`, which sets it for you. The flag is part of the cache fingerprint, so the two shapes never share an entry. A single-record `Load()` always includes binary fields. Engine configs take `IncludeBinaryFields: true | 'DatabaseProviderOnly'`; the second loads binary fields only in server processes.
  - **Validation.** Saving a value that is not canonical base64 into a binary field fails `Validate()` with a message naming base64. A value whose decoded length exceeds a fixed-length column also fails.
  - **`@memberjunction/global` codecs.** `BytesToBase64` / `Base64ToBytes` / `TryBase64ToBytes` pick the fastest host implementation: native `Uint8Array.fromBase64`, then Node `Buffer`, then `atob`. On Node, validation is fused into the decode and is fuzz-tested to accept exactly what `IsValidBase64` accepts. `Float32VectorToBase64` / `Base64ToFloat32Vector` handle little-endian float32 vectors. `ReplaceByteArraysWithBase64` makes any raw query row JSON-safe.

  **Binary vector columns (migration `V202610021716`).** These nullable `varbinary(MAX)` companions of the JSON vector columns are added:
  - `EntityRecordDocument.VectorBinary`
  - `EmbeddingVectorBinary` on `AIAgentNote`, `AIAgentExample`, `Query` and `Tag`
  - `Component.FunctionalRequirementsVectorBinary` and `Component.TechnicalDesignVectorBinary`

  Every writer now fills both columns: `BaseEntity.GenerateEmbedding*` (new optional binary field parameter), the note, example, component, query and tag entity servers, `TagEngine`, and the entity vectorizer (`EntityVectorSyncer`). Readers prefer the binary column through the new `ReadStoredVector` and `DecodeVectorBinary` in `@memberjunction/ai-vectors-memory`, and fall back to JSON for rows written before the column existed or for invalid binary values. The readers are `SimpleVectorServiceProvider`, `SimpleVectorDatabase` (new `binaryVectorField` ProviderConfig key), `AIEngine`, `TagEngine`, `TagHealthJob`, `QueryEngineServer` and clustering. For 20,000 × 1,536 vectors, decoding takes 0.28 s, against 3.9 s to parse the JSON.

  Fixes found along the way:
  - Clustering no longer counts a binary-only row as having no vector.
  - A note, example or tag whose stored JSON vector is malformed is now dropped from the in-memory index instead of throwing.
  - A PostgreSQL transaction group post-processes each row with its entity's own provider rather than the process-global one.

- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

### Patch Changes

- 28c92e0: Saved queries, ad-hoc SQL and composed queries now render and run correctly on SQL Server and PostgreSQL in the shapes that previously failed or returned the wrong rows.
  - **Row caps and paging.** A query's own `TOP` / `LIMIT` / `OFFSET … FETCH` is kept: when the caller also passes `MaxRows`, the smaller wins and `TotalRowCount` follows. CTEs, `WITH RECURSIVE`, query hints, `SELECT DISTINCT`, set operations, `TOP PERCENT` / `WITH TIES` and SQL the parser cannot read are paged and capped by editing the statement in place, or as a derived table, instead of being rewritten from the syntax tree. Ad-hoc SQL with `MaxRows` is paged in the database instead of fetching every row. A requested cap that cannot be applied is logged; paging a `FOR JSON` / `FOR XML` query fails with an error that says so.
  - **Composition.** A dependency's trailing `;`, SQL Server `OPTION (…)` hints, template tags (`{% if %}` and similar) and doubled quotes in static values now compose correctly. The real composition token is resolved, not a copy in a comment or string literal. Composing into an outer `WITH` / `WITH RECURSIVE` produces one valid clause, and a dependency CTE that shares a name with one of the outer query's CTEs is renamed instead of declared twice. A query that references the same dependency twice saves one dependency row.
  - **PostgreSQL.** Pools get the `statement_timeout` and `idle_in_transaction_session_timeout` that match SQL Server's request timeout. Caller-supplied SQL runs in a rolled-back read-only transaction, and the read-only provider gets its own pool on the read-only login. Column references are read as names, and comment stripping no longer breaks dollar-quoted and `E''` strings.
  - **Caller-supplied SQL** must be a single read query. Ad-hoc SQL over GraphQL (`ExecuteAdhocQuery`) now runs through the read-only provider's own ad-hoc path, so it works on PostgreSQL too and pages the same way everywhere. `RunQueryParams.TimeoutSeconds` (ad-hoc SQL) and `ExecuteSQLOptions.timeoutMs` set a per-call limit that the database enforces: the request is cancelled on SQL Server, and `statement_timeout` applies on PostgreSQL. That limit can shorten the server's own limit but never lengthen it.
  - **What caller-supplied SQL may call.** Ad-hoc SQL, `TestQuerySQL` and query specs are refused when they call a function that runs SQL given as a string, or reads files or other databases (on PostgreSQL `query_to_xml` and its family, `ts_stat` and `ts_rewrite`, `dblink`, the server-file and large-object functions, and server-administration functions; on SQL Server `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE` and the trace and audit file readers). The list is the new `SQLDialect.CallerSQLForbiddenFunctions`. On PostgreSQL, advisory locks taken by such SQL are released before its connection returns to the pool, and MJAPI warns at startup when the read-only login can read base tables or server files.
  - **Dialects.** The rendering pipeline reads `SQLDialect` members (`SelectListPagingOrderBy`, `PagingRequiresOrderBy`, `QueryHintKeyword`, `SupportsEscapeStringLiterals`, `SupportsDollarQuotedStrings`, `StringLiteralPrefix`, `EscapeLikePattern`, `BooleanParameterValue`) instead of checking the platform name, so a new dialect declares its behaviour in one class.
  - **Text filters.** `sqlString` / `sqlIn` keep non-ASCII text on SQL Server, and the LIKE filters escape `[` (SQL Server) and `\` (PostgreSQL). SQL Server bracket-quoted identifiers escape `]`.
  - `RunQueryParams.MaxRows` documents that there is no default row limit, and that `MaxRows` limits the rows returned, not the work the database does.

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [ec97ad4]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/aiengine@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/ai-vectors-memory@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/sql-dialect@6.2.0-edge.3
  - @memberjunction/sql-parser@6.2.0-edge.3
  - @memberjunction/query-processor@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/queue@6.2.0-edge.3
  - @memberjunction/encryption@6.2.0-edge.3
  - @memberjunction/geo-core@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 7e57b48: Support `CloneContext` across the MemberJunction stack (§10.2, §10.3, §15):
  - Add `Clone` to `RecordChange.Source` CHECK constraint and add nullable `ChangeContext` nvarchar(max) column.
  - Declare `IRecordChangeCloneContext` and `IRecordChangeContext` JSONType interfaces with `@lookup` metadata.
  - In `@memberjunction/core`: Add `CloneContext` interface, `RecordChangeSource = 'Clone'`, and `CloneContext` methods on `BaseEntity`; add structured `ChangeContext` serialization on `DatabaseProviderBase.BuildRecordChangePayload`.
  - In database providers (`GenericDatabaseProvider`, `SQLServerDataProvider`, `PostgreSQLDataProvider`): propagate and persist `Source='Clone'` and `ChangeContext` across saves, deletes, and IS-A child/sibling updates. `ChangeContext` is written only when a change carries one, so tracked writes keep working on a PostgreSQL database that doesn't have the column yet.
  - Clone context is set only on the server, by the record-cloning engine. It is deliberately not part of the GraphQL mutation inputs: a client-supplied context would let any caller stamp fabricated clone lineage into Record Changes.
  - In `@memberjunction/server`: an update now applies only the client's field values, not the `OldValues___` / `RestoreContext___` blobs or fields the user may not read.
  - In `@memberjunction/server`: on an entity that doesn't track record changes, an update loaded the client's old values as sent, so date old values (epoch milliseconds on the wire) became Invalid Dates and unchanged date fields read as edited. They are now typed like the field, as the OldValues comparison already did.
  - In `@memberjunction/server`: an update to an `MJ: Record Changes` row always loads the stored row first, so its Comments-only rule compares against the real values rather than client-supplied old values.
- 369e229: Developer can create and update MJ: Row Level Security Filters. Sync push reloads metadata inside its transaction. An IS-A parent's delete returns, a new record does not load a missing child row, the GraphQL provider does not send a second delete, and a parent built by its child stays linked. The chat area accepts ReadOnly. A dialog manages its focus, names itself when it has no title, and leaves Tab inside a modal or an open dropdown or calendar above it. Tab that a dropdown or calendar hands back at the first or last stop wraps inside the dialog, and a dialog that does not trap focus does not let the dialog under it take the page's Tab. A host publishes an in-progress agent turn's live status through AgentRunStatusPublisher, including the completion when a background run fails before it has a run. A reply that finishes before the chat shows it completes without loading the conversation again.

### Patch Changes

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [8fd1c46]
- Updated dependencies [21f9e15]
- Updated dependencies [4248fb3]
- Updated dependencies [01fafc6]
- Updated dependencies [0adaf76]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/aiengine@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ai-vectors-memory@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/encryption@6.2.0-edge.2
  - @memberjunction/queue@6.2.0-edge.2
  - @memberjunction/query-processor@6.2.0-edge.2
  - @memberjunction/geo-core@6.2.0-edge.2
  - @memberjunction/sql-dialect@6.2.0-edge.2
  - @memberjunction/sql-parser@6.2.0-edge.2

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

- 351ba9f: fix(generic-database-provider): page on MaxRows alone, without requiring StartRow

  `QueryPagingEngine.ShouldPage` required both `MaxRows` and `StartRow`, so a caller asking only to _cap_ a result — rather than to walk pages — fell through to the "execute full query, apply in-memory pagination" fallback. The database returned every row, the whole set crossed the network, and it was trimmed in memory afterwards. A ceiling the database never sees is not a ceiling, and callers could not detect the difference: in that branch `TotalRowCount` is simply the length of the fully-materialized array, so it looks identical to a genuinely paged result. Observed against a live database, a `MaxRows=10` call returned `TotalRowCount: 479` with no `OFFSET`/`FETCH` issued at all.

  The requirement was a scoping decision rather than a rule — the original server-side-paging work framed the feature as pagination and kept the old path "for backward compatibility" for everything else. `RunView` has since settled the same question the other way: `BuildTotalRowCountSQL` treats rows as limited when `usingPagination || maxRowsForQuery > 0`, a fix made because the narrower condition missed every case where `MaxRows` was set without an explicit `StartRow`. This brings `RunQuery` in line with its sibling.

  `MaxRows` alone is now sufficient. An absent `StartRow` means page zero, resolved through the new `QueryPagingEngine.ResolveStartRow` so the sites acting on a true `ShouldPage` cannot read `params.StartRow!` and get `undefined`. A negative `StartRow` is still rejected, and `MaxRows` remains the deciding factor so a `StartRow` alone cannot turn an unbounded query into a truncated one.

  Behavioural consequences for callers that pass `MaxRows` without `StartRow`: they now receive SQL-level paging instead of a full fetch, so far less data moves, but an unordered query's "first N" remains arbitrary (`DefaultPagingOrderBy` is injected when none exists, so the SQL stays valid); those calls populate the paged cache rather than the full-result cache, shifting hit rates; and they now incur `CountSQL`, which re-runs the query's logic to count — paging saves transfer and memory, not database work.

- Updated dependencies [ddcd666]
- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [9b8a84e]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
  - @memberjunction/aiengine@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/query-processor@6.2.0-edge.1
  - @memberjunction/sql-dialect@6.2.0-edge.1
  - @memberjunction/sql-parser@6.2.0-edge.1
  - @memberjunction/queue@6.2.0-edge.1
  - @memberjunction/encryption@6.2.0-edge.1
  - @memberjunction/geo-core@6.2.0-edge.1
  - @memberjunction/ai-vectors-memory@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- 7be1684: fix: commit and rollback run inside the SQL Server provider's serial SQL queue, and the metadata dataset is read on the pool regardless of the ambient transaction

  `SQLServerDataProvider` drained its instance SQL queue and then committed, leaving a microtask window in which a query enqueued after the drain could still race the handle — `ENOTBEGUN` for a caller that fired without awaiting, and `EINVALIDSTATE` / `ECLOSE` when the framework's own debounced metadata refresh was the concurrent caller. Commit, rollback, and the rollback that abandons a handle after a failed commit are now items in the same strictly serial queue, so ordering is the queue's: everything enqueued before them has finished, everything after runs after. A query bound to a handle the provider owns is rejected with a message naming the cause — instead of reaching mssql as `ENOTBEGUN` on a finished handle — whenever that handle has committed, rolled back, or been doomed by a failed commit by the time the query reaches the front, including a query a caller issues on a handle it kept after the commit completed. A query on an explicit handle a caller passed in is never subject to that check. The provider no longer depends on `uuid`. Closes MJ#4454.

  `ExecuteSQLOptions` and `ExecuteSQLBatchOptions` gain `ignoreAmbientTransaction`, honored by both providers: the statement runs on the pool even while an ambient transaction is open. `GetDatasetByName` and `GetDatasetStatusByName` set it for `MJ_Metadata` only — that dataset is loaded by a timer-driven refresh that is not part of any caller's unit of work — while every other dataset keeps joining the ambient transaction so a caller that writes and then loads inside one transaction still sees its own rows. Closes MJ#4514.

- f48dffc: fix: a failed metadata dataset read no longer replaces loaded metadata with an empty set, and a member-change refresh waits for the ambient transaction

  `GetDatasetByName` treated a thrown data batch as an empty result: every uncached item reported Success with zero rows, the empty rows were written through to the cache, and for `MJ_Metadata` the provider installed a metadata cache with no entities, after which every `EntityByName` in the process failed until restart. A batch failure now fails the affected items and the dataset, carrying the error in `Status`, and caches nothing. `GetAllMetadata` additionally refuses an `Entities` item with no rows, keeping the metadata already loaded. The debounced refresh that runs after a write to a metadata-member entity is timer-driven and could fire while the same provider was committing an ambient transaction, putting the metadata batch on the transaction's connection alongside the COMMIT (tedious `EINVALIDSTATE` / `ECLOSE`, never retried); it now waits for the transaction to end and runs on the pool. Fixes MJ#4486; the residual commit window itself remains MJ#4454.

- 630bb88: Record creates in the SQL log as create-or-update guarded on the primary key (MemberJunction/MJ#4503). The consolidated Metadata_Sync migrations are recordings of `mj sync push`, and a push creates rows with the fixed primary keys from `metadata/**`; replaying an unguarded `spCreate` on a database where a push already created the row failed on the primary key, which is what stopped the CDP upgrade to 6.1.1. SQL Server's logged form of a create is now `IF NOT EXISTS (row with this PK) EXEC spCreate ELSE EXEC spUpdate` with the same named argument list, so a replay converges an existing row to the recorded content (release-owned metadata is overwritten, not skipped). Entities without a generated update proc get the guard with no ELSE branch. Executed SQL is unchanged.

  Two things to know. Convergence has one narrow exception: a NOT NULL column with a non-NULL default whose value is left unset on the recording (uniqueidentifier defaults such as `AIAgent.OwnerUserID`) keeps its existing value on the update branch instead of taking the default. And because the logged text of a create now contains both proc names, a SQL-logging filter pattern such as `*spUpdateX*` also matches that entity's creates; in-repo configs already pair the create and update patterns. The record-change-free form is now offered to the logger for every save, not only for entities that track record changes, so the guard reaches every recording; the logger tags a statement "(core SP call only)" only when the logged text differs from what ran.

- ee1f0d9: Add a provider post-commit queue: `DatabaseProviderBase.RunAfterCommit(task, description, token?)` plus `CapturePostCommitToken()`, which returns a `PostCommitToken` naming the transaction frames open at that moment. Inside a transaction a task waits for the outermost commit and is discarded on rollback, failed commit, abandoned (doomed) transaction, or `ResetTransactionState`; a savepoint rollback discards only the tasks registered inside that savepoint. Work dispatched fire-and-forget by a save registers after the transaction may already have settled, so the entity-action and AI-action dispatchers capture a token before their first `await` and pass it along: the task then follows the transaction that caused it rather than whatever is open when it registers. SQL Server's deferred Entity AI Action queueing uses this, and Durable After\* entity actions with no queue submitter (e.g. `mj sync push`) are handed to it instead of polling `TransactionDepth` on every tick — so they no longer busy-spin during a long transaction, and never fire for rows a rollback removed. A savepoint that rolled back keeps that fate after the outer transaction commits, so work caused inside it is still dropped. A token captured with no transaction open says so, and its task runs rather than being attached to an unrelated transaction that opened in the meantime. A task whose own transaction has committed waits for any unrelated transaction on that provider to end, so its writes are never enlisted in — or rolled back with — a transaction it has nothing to do with.
- 3d633ed: Introduce `TagSearchProvider`, fix search engine zombie leaks, exclude administrative entities from user search, and promote entity-sourced content items.
  - **Tag Search Provider**:
    - Adds `TagSearchProvider` registered under driver class `TagSearchProvider` (SourceType: `tag`, Priority: 3), which matches queries against the taxonomy graph (tags and synonyms) using `TagEngineBase` and retrieves the associated records from `MJ: Tagged Items` and `MJ: Content Item Tags`.
    - Weights retrieved records by multiplying the tag match confidence (0.0 to 1.0) by the tagged item's continuous relevance weight (`TaggedItem.Weight`), surfacing records tagged with a query concept even when the query term does not appear literally in the entity record's text fields.
    - Deduplicates multi-tag matches on the same record (highest score wins) and blends tag candidates with other search sources (vector, full-text, entity LIKE) via Reciprocal Rank Fusion (RRF).
  - **Search Engine Safeguards & 15% Zombie Leak Fix**:
    - In `GenericDatabaseProvider.createViewUserSearchSQL`, returns `'(1=0)'` when a search string is provided but no searchable fields exist (or all are non-text/restricted), preventing unconstrained `SELECT TOP N` queries with no `WHERE` clause.
    - In `EntitySearchProvider.convertResults`, drops records where `matchedFields === 0`, eliminating the 15% base floor score leak on non-matching rows.
    - In `metadata/entities/.entity-search-exclusions.json`, sets `AllowUserSearchAPI = 0` and `AutoUpdateAllowUserSearchAPI = 0` for taxonomy entities (`MJ: Tags`, `MJ: Tagged Items`, `MJ: Tag Synonyms`, `MJ: Tag Scopes`, `MJ: Tag Co Occurrences`), `MJ: Content Items`, and 13 internal/zombie entities (`MJ: Magic Link Invites`, `MJ: Magic Link Invite Allowed Domains`, `MJ: Magic Link Invite Allowed Paths`, `MJ: Magic Link Invite Applications`, `MJ: Magic Link Invite Roles`, `MJ: Magic Link Redemptions`, `MJ: Materialized Results`, `MJ: Materialized Result Queries`, `MJ: RSU Pending Works`, `MJ: AI Skill Search Scopes`, `MJ: Cluster Analysis Clusters`, `MJ: Employees`).
  - **Option B Entity-Sourced Content Item Promotion**:
    - In `SearchEnricher.ExcludeEntitySourcedContentItems`, when vector search surfaces a content item originating from an entity record (via `EntityRecordDocumentID` or `RawMetadata`), promotes the item to the underlying entity (`EntityName`, `RecordID`), preserving score, snippet, and icon while resolving entity record names.
    - Preserves genuine external unstructured content items (PDFs, URLs, markdown documents) as `MJ: Content Items`.
    - In `SearchEngine`, deduplicates results after content promotion so promoted entity records merge cleanly with direct entity matches.

- 2c590b0: `RunView`'s `UserSearchString` is a no-op again on an entity that declares no searchable field, and `EntityInfo` gains a cached `HasSearchFields`.

  `9cf55b750e` made an empty per-field predicate emit `(1=0)`, so a search term against **any** entity with no `IncludeInUserSearchAPI` field returned zero rows instead of being ignored. That blanks a generic grid whose search box sits over an entity nobody configured search fields for, and it broke the pinned integration check `runview-matrix.RVM9`.

  The `(1=0)` fallback is now gated on the entity actually declaring searchable fields, which preserves what that change was for — a term whose candidate fields all dropped out (denied by field-level security, or not sensible text-search targets) still returns zero rows rather than the whole table. An entity with no search surface at all goes back to ignoring the term.

  `EntityInfo.HasSearchFields` answers "does this entity have a search surface at all", computed once per `EntityInfo` and cached like `HasInactiveFields`, so a hot search path never rescans the field list. It is reset wherever `_Fields` is (re)assigned.

  That reset block also now clears `_hasInactiveFields`. `HasInactiveFields` was added three days after the block and never listed in it, so it served stale results after a `_Fields` reassignment — the exact staleness the block exists to prevent.

  Fixes #4581.

- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [2c590b0]
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/aiengine@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/sql-parser@6.2.0-edge.0
  - @memberjunction/encryption@6.2.0-edge.0
  - @memberjunction/queue@6.2.0-edge.0
  - @memberjunction/query-processor@6.2.0-edge.0
  - @memberjunction/geo-core@6.2.0-edge.0
  - @memberjunction/ai-vectors-memory@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/sql-dialect@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 394d276: Add **entity companions** and **composite graph saves** to `BaseEntity`, and replace the two transaction mechanisms that were blind to each other with one provider-arbitrated primitive.

  ### Composites

  A parent and its related records can now load, validate and persist as one unit, from one call, on both tiers. Declare a collection on a shared (client + server) entity subclass:

  ```typescript
  public readonly Lines = this.DeclareRelatedRecords<OrderLineEntity>({
      Name: 'Lines',
      RelatedEntity: 'MJ_BizApps_Orders: Order Lines',
      RelatedEntityJoinField: 'OrderHeaderID',
      OrderBy: 'LineNumber ASC',
      Load: 'explicit',                            // 'explicit' | 'immediate' | 'lazy' | 'never'
      OnRemove: 'delete',                          // 'delete' | 'orphan' | 'refuse'
      Sequence: { Field: 'LineNumber', From: 1 },
  });
  ```

  On the server the graph executes locally inside one transaction; from the browser the whole unit of work is routed to the server via the new `MJ.SaveEntityGraph` remote operation, which rebuilds the records as their server-side subclasses and runs the _same_ executor. One cascade implementation, two placements — and **zero changes to any generated GraphQL type**. Every node is persisted through its own `Save()`/`Delete()`, so Record Changes, entity actions, validation, `PreSave` hooks, per-record events and cache invalidation all fire normally; the root additionally raises `graph_save_started` / `graph_save`.

  The option shape mirrors `EntityRelationship` metadata (`RelatedEntity`, `RelatedEntityJoinField`) so the same declaration can be code-generated later — see the schema change below.

  New public API: `EntityCompanion`, `RelatedRecordCollection<T>`, `EntitySavePlan`, `EntityTransactionScope`, `RunInEntityTransaction()`, `SaveEntityGraphOperation`, `LoadRelatedRecordsBatched()`, and on `BaseEntity` — `DeclareRelatedRecords()`, `RegisterCompanion()`, `GetCompanion()`, `Companions`, `HasCompanions`, `SerializeCompanions()`, `DeserializeCompanions()`. `RunViewParams` gains `IncludeRelatedRecords` for batched loading (1+K queries instead of N+1).

  ### Schema

  Adds nullable `EntityRelationship.RelatedRecordCollection` (JSONType `IRelatedRecordCollectionConfig`) — the policy half of a `DeclareRelatedRecords(...)` declaration, so CodeGen can eventually emit these instead of every application hand-writing them. `RelatedEntity` / `RelatedEntityJoinField` are read from the row's existing columns and deliberately not duplicated in the JSON. NULL — every existing row — means "not a declared collection", i.e. exactly current behaviour. CodeGen emission is a follow-up; nothing reads the column yet.

  ### Transaction unification

  `DatabaseProviderBase` gains `BeginEntityTransaction()` / `SupportsEntityTransactions`, delegating to the existing depth-counted `BeginTransaction()` — so it starts a physical transaction _or joins one already in flight_ as a savepoint. Participants never ask who else is in a transaction. IS-A chains now use it.

  This fixes a torn-write defect: `BeginISATransaction()` opened a brand-new physical transaction on the pool with **no depth awareness**, while `BeginTransaction()` (used by every hand-written application cascade) is depth-counted. An IS-A entity saved inside an application transaction therefore wrote into two independent transactions; rolling one back left the other committed, with no error raised.

  ### 🚨 BREAKING

  Removed outright rather than deprecated, since 6.x LTS has not shipped:
  - `IMetadataProvider.BeginISATransaction` / `CommitISATransaction` / `RollbackISATransaction`, and their `SQLServerDataProvider` implementations. **Migration:** use `BeginEntityTransaction()`, or `RunInEntityTransaction(provider, work)` which handles commit/rollback for you.
  - `BaseEntity.ProviderTransaction` and `BaseEntity.PropagateTransactionToParents()`. Nothing set them after the unification, and the provider reads that consumed them were already dead: every `ExecuteSQL` call without an explicit `connectionSource` picks up the provider's ambient transaction, which is what the unified scope opens. **Migration:** none needed for code that goes through `Save()`/`Delete()`; code that hand-routed a record onto a specific transaction handle should open a scope instead.

  ### Behaviour changes for adopters

  No effect on entities without companions:
  - `Dirty` now rolls up companions. A clean parent with new children previously reported `Dirty === false`, took the not-dirty early return, and silently persisted nothing while reporting success.
  - Companion validation runs regardless of `DefaultSkipAsyncValidation`. That flag governs an entity's own async rules; applying it to cross-child invariants silently disabled them — which is how `OrderEntityServer.ValidateAsync` became dead code on every save.

  Additive and opt-in otherwise — single-record saves take the identical code path they did before.

  See `guides/TRANSACTIONS_AND_BATCHING_GUIDE.md` for when to use provider transactions vs Transaction Groups vs entity graphs.

- 59def38: The entity-action substrate finishes what its schema has been promising. Seven pieces, all of which
  share a failure shape: a column, a flag or a field that read as configured and did nothing.

  **Action Filters now actually prevent execution.** `RunAction`'s filter-refusal branch built its
  result, logged it, and then fell through to run the action anyway — there was no `return`. Every
  Action Filter has therefore recorded that it prevented something while preventing nothing, since the
  mechanism shipped. The refusal row is why it went unnoticed: the observable said "prevented" and the
  side effect happened regardless, so #3606's claim that filters fail closed described evaluation,
  which landed, rather than enforcement, which did not. **Anyone relying on an Action Filter to gate an
  action has been getting the action anyway; after this it stops, which is the configured behaviour but
  a visible change.** A prevented run still writes a log row, deliberately — an operator should be able
  to see that a filter refused rather than wonder why nothing happened — so its `Message` is now an
  exported constant, since that is the only thing distinguishing a prevented run from an executed one.

  **Transition filters.** An entity action could see a record's current state and nothing else, so
  "when Status _becomes_ Approved" was indistinguishable from "when Status _is_ Approved" — which is
  true on every subsequent save too. `EntityChangeContext` now carries both sides of the save to where
  filters run, built from `EntityField.OldValue`, which `BaseEntity` has tracked all along and simply
  never carried anywhere. Filter code gets `DidFieldChange`, `DidFieldChangeToValue`, `OldValues` and
  `NewValues` on `ActionFilterContext`. A create reports no changes, because a record whose Status
  started at Approved did not _become_ anything. Comparison is loose across the string boundary
  metadata forces, so a configured `'1'` matches a numeric `1` rather than silently never matching.

  The capture happens as the first statement of `HandleEntityActions`, deliberately before its first
  `await`: After-hooks are fire-and-forget, and the moment that method yields, the save completes and
  reloads the entity, resetting every `OldValue`. Reading `IsCreate` from that same synchronous
  snapshot also closes a latent bug — `entity.IsSaved` was previously read _after_ an await, so a
  create whose save finalized in that window dispatched as `AfterUpdate`.

  **Two filter-substrate fixes fall out of using it for real.** `EntityActionFilter.Status` was never
  consulted, so a `Disabled` binding still gated — and filters fail closed, so that was not an inert
  row but a permanent block whose only symptom is a trigger that quietly stopped firing. And a binding
  pointing at an unresolvable filter used to reach the evaluator as `undefined` and throw there:
  fail-closed by accident, with no usable reason logged. It now returns a failed result naming the
  filter.

  **Workflow triggers accept a filter.** `ValidateWorkflowSpec` refused `WorkflowEntityEventTrigger.filter`
  outright because the contract to honor it did not exist. It now reconciles onto an owned
  `ActionFilter` bound through `EntityActionFilter` — the additive path — and validates that the
  expression parses, because filters fail closed and a syntax error is not a loud failure, it is a
  trigger that silently never fires.

  **Record Process on-change triggers.** `OnChangeEnabled` has described itself as running "per-record
  on save via an owned Entity Action" since the column shipped, and `OnChangeFilter` promised to
  "compile into the owned Entity Action Filter". Neither owned anything. Saving a Record Process now
  reconciles that binding, matching ownership on the `RecordProcessID` param — `Run Record Process` is
  one shared action, so matching on entity + action alone would let a second process silently repoint
  the first one's trigger. `OnChangeFilter` compiles through the same builder workflow triggers use, so
  one expression vocabulary covers both surfaces.

  **Durable `After*` dispatch (D14).** After-hooks are fire-and-forget, so a process dying mid-flight
  loses the action with nothing to retry it. `EntityAction.RunMode = 'Durable'` routes the dispatch to
  the task-graph substrate as a single-node durable graph — the claim protocol, restart recovery and
  orphan reclaim that already exist there — rather than adding a third async substrate. Opt-in per
  binding, because it costs a Task row, a dispatcher hop, and params persisted at rest. When no
  submitter is registered or submission fails, the work runs **inline**: `Durable` asks for the work to
  be harder to lose, so dropping it would make opting in less reliable than leaving it off. New
  `Task.ActionID` widens the assignment exclusivity to three ways, and `TaskGraphSpecNode.actionName`
  joins `agentName`/`assignToUser`.

  Durability replaces _execution_, not _dispatch_: `RunActionParams.DeferExecution` is called by
  `RunAction` in place of running the action, after validation and filters have passed, so a durable
  binding is gated by exactly what an inline one is gated by. Submitting at dispatch time instead —
  which is where this first landed — would have fired a scoped durable trigger for every record of the
  entity and a filtered one on every save.

  **Execution-log retention.** `Action.RetentionPeriod` and `ActionExecutionLog.RetentionPeriod` shipped
  with descriptions and no reader anywhere in the codebase; the log grew forever while the schema
  claimed otherwise. Retention is now stamped onto each row when the run starts — decided at write
  time, so editing an action's retention is a going-forward change rather than a retroactive deletion —
  and a new opt-in `Action Log Retention` scheduled job purges expired rows oldest-first, bounded per
  run, reporting when it stopped at its ceiling rather than because it was finished.

  **The `Validate` invocation hole.** `EntityActionInvocationValidate` overrode single-record invocation
  with a near-copy that had drifted into a strict subset: no scope resolution (so a binding narrowed to
  one record ran `Validate` against every record of the entity) and no provenance (so a whole-record
  parameter was logged raw, ignoring the binding's `LogValue` rows). The override is deleted; the class
  inherits, which is what keeps both facts true for `Validate` permanently rather than until the copies
  drift again.

  **The `RunEntityAction` null contract.** `null` means the action did not run — the binding is scoped
  and this record falls outside it. `HandleEntityActions` guarded for it; the GraphQL resolver did not,
  so an out-of-scope binding surfaced to clients as a server error. The signature now says so and the
  resolver reports it as the ordinary outcome it is.

- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

- 7300953: Query & Entity Materialization — snapshot a stored Query's result (or an entity's base view) into a physical table that IS its own read-only entity, refreshed on a schedule with an atomic wrapper-view swap. Base-view (entity) materialization is cross-engine (SQL Server + PostgreSQL); query materialization runs on SQL Server today and becomes cross-engine once the pre-existing `spCreateVirtualEntity` support proc is ported to PostgreSQL (tracked with the broader PG parity effort). The refresh SQL and read path are cross-engine on both.
  - **New `@memberjunction/materialization`** package: the refresh engine (`MaterializationRefresher`) — full-rebuild (shadow table + atomic view swap), `DirtyGroupRecompute` and MERGE-upsert `Incremental` strategies for keyed aggregations, combined-key `SHA2_256` surrogate hashing, and the advisory `MaterializationFreshness` mixed-freshness inspector.
  - **CodeGen** (`codegen-lib`): materializes flagged stored Queries + entity base views (cross-engine DDL, wrapper view, read-only Virtual Entity minting, migration-reuse detection); parameterization (row-filter → materialize-broad + read-time predicate); aggregation-key auto-detection; RLS-downgrade gate; and `DriftHold` flag-and-hold drift detection.
  - **Read path**: `RunViewParams.DataSource: 'Live' | 'Materialized'` (`core`) routed by `GenericDatabaseProvider.GetEffectiveBaseView`, plumbed through the GraphQL layer (`server`, `graphql-dataprovider`).
  - **Scheduling** (`scheduling-engine`): `MaterializationRefreshScheduledJobDriver` sweeps due materializations (skips `Disabled`/`DriftHold`).
  - **`core-entities` / `ng-core-entity-forms`**: generated `MJ: Materialized Results` + `MJ: Materialized Result Queries` (join) entities + `Query.IsMaterialized` + forms. The MR↔Query link lives in the `MaterializedResultQuery` join table — there is no `MaterializedResult.SourceQueryID` / `Query.MaterializedResultID` FK — avoiding the circular dependency of the direct-FK design.

  See `plans/query-entity-materialization.md` for the full design.

- 7300953: Query Materialization — Phase 2: parameterized RowFilterBroad read-time injection. A caller can now run a materialized parameterized stored Query with `RunQueryParams.DataSource: 'Materialized'` and the provider serves it from the broad materialized table with the query's row-filter parameters injected as **bound** read-time predicates, falling back to the live query on any uncertainty (serving live is always correct).
  - **`codegen-lib`**: the render-and-diff verifier now captures each row-filter predicate's operator + value shape (normalized to `column <op> value`, flipping `value < column`); `qualifyParameterizedQuery` builds a structured `ReadFilterSpec` and gates it to a safe operator whitelist (`=, !=, <>, <, >, <=, >=, IN, NOT IN` — `LIKE`/`IS`/`BETWEEN` stay live-only); `manage-metadata` persists the spec and enables Bucket-1 materialization. New migration adds `MaterializedResult.ReadFilterSpec` (+ the CodeGen-regenerated view/procs/EntityField).
  - **`core`**: `RunQueryParams.DataSource: 'Live' | 'Materialized'` (mirrors `RunViewParams`).
  - **`generic-database-provider`**: `InternalRunQuery` redirects a `DataSource:'Materialized'` read to `SELECT … FROM <materialized view> WHERE <spec predicates>` with values **bound** (never interpolated), and falls back to live on any doubt — not opted in, not fresh/Active, a parameter absent from the spec, an unsafe operator, or an execution error.
  - **`server` / `graphql-dataprovider`**: `DataSource` threaded through the RunQuery GraphQL surface (singular, batch, cache-check, and SystemUser paths).

  Proven by a differential reconstruction proof (13/13, real SQL Server) and a full provider-level `RunQuery` E2E (16/16). See `plans/query-entity-materialization-phase2.md`. Stacks on the Phase 1 materialization PR (merges after it).

- 394d276: Phase 7 of the unified workflow DAG engine program (plan: PR #3456) — Track D, the trigger layer. Everything here closes a gap where something _claimed_ to work and did not.

  **Entity-change triggers only bind where an agent can safely run.** A `WorkflowSpec` trigger passed its `invocationType` straight through, and `Validate` / `BeforeCreate` / `BeforeUpdate` / `BeforeDelete` are real invocation names — so a workflow could bind an unbounded agent run _inside_ a user's save, in the held transaction, with the power to abort it. Validation now refuses anything but the `After*` forms, and the shorthand an author writes (`Update`) resolves to `AfterUpdate` rather than drifting from the name the platform actually fires. That drift was live: the contract documented `Create | Update | Delete`, none of which the platform matches, so the first trigger ever saved through it failed to resolve.

  **Trigger scope stopped being decorative.** `scopeEntityName` / `scopeRecordID` were declared, documented, accepted by validation — and then referenced nowhere in reconciliation. A workflow the author scoped to one record fired on _every_ record of the entity while the UI showed it as scoped. They now reconcile onto the binding's own `ScopeEntityID` / `ScopeRecordID`, which the engine's scope resolver already honored. `filter` is **refused** rather than accepted-and-ignored: narrowing by predicate needs the before/after values of a change, a contract that does not exist yet, and a workflow runs an agent — over-firing costs real money. Accepting it later is additive; the reverse would break specs already published against it.

  **An entity may bind the same action more than once (`UQ_EntityAction_ActionID_EntityID` dropped).** The v5.37.x junction sweep added that constraint under a stated scope of _"pure junction tables — two foreign-key columns plus ID/Sequence/timestamps, with no other meaningful data columns."_ `EntityAction` never met it: even then it carried `Status`, `Sequence` and `LoggingMode` and owned three child collections. Three months later #3408 added `ScopeEntityID`/`ScopeRecordID` so a binding could attach to "this Deal Type" — a feature the constraint makes unusable, since one binding per (entity, action) means one scope, so "every Deal" and "this Deal Type" cannot coexist. It also forced a single param set, filter set and scope to be shared across _every_ event an action responds to, making "on create run agent X, on update run agent Y" unexpressible. `V202608080100__v6.1.x__Drop_EntityAction_Uniqueness` removes it with no replacement; a narrower index would still refuse two unscoped bindings differing only by invocation type. Nothing in the runtime assumed uniqueness — every accessor already returns a collection and `HandleEntityActions` already iterates — so this is schema-only. Each workflow now owns its own binding, matched on the agent it dispatches to plus its scope; reusing a shared row would have rewritten `AgentID` and silently repointed one workflow's trigger at another's agent.

  **A self-trigger guard, because enrich-and-write-back is the normal shape.** "When a ticket changes, summarize it and store the summary" saves the ticket, which re-fires the action, forever. `EntityActionDispatchGuard` keys every automatic dispatch by `(entity action, entity, record)` and tracks origin through the async call tree with `AsyncLocalStorage`, so re-entry is detected however deep inside an agent run the write-back happens — no call site threads anything. Re-entry is **suppressed**, not deferred: queuing it would turn an infinite loop into an infinite sequence. A merely _overlapping_ save is a different problem with the same key, so it **coalesces** — latest wins, one pending rerun, and a burst of ten saves collapses to two runs instead of ten. Only after-hooks are guarded; `Validate` and `Before*` participate in the save and must neither be skipped nor deferred. Work that has detached from the async context (a durable task graph, a queued job) declares its origin explicitly through the new `EntitySaveOptions.OriginatingEntityActionIDs`.

  **Scheduled-job notifications actually send.** `NotificationManager` logged `"Would send notification to user …"` while `NotificationEngine` sat one package away. It now delivers for real, and composes the two people who have a say: the job's `NotifyViaEmail` / `NotifyViaInApp` toggles are a **ceiling**, the recipient's preferences decide within it. Neither existing knob expressed that — `forceDeliveryChannels` would let a job override a recipient's opt-out, and omitting the toggles would let a type default fire a channel the job never asked for. `SendNotificationParams.allowedDeliveryChannels` is the new primitive; it can only subtract, which is what makes it safe to expose.

  **"Execute Scheduled Job Now" runs the job.** It used to insert a `Status='Running'` run row and report success. Nothing consumed those rows — the poller selects jobs by _schedule_, never by pending run record — so the action left a row that said Running forever and ran nothing. It now executes through `SchedulingEngine`, and a failed job is a failed action rather than a successful insert. `Wait=false` starts it without blocking.

  **The dispatcher has somewhere to deliver.** `StartTaskGraphDispatcher` constructed it with no continuation deliverer at all, so a finished graph logged its outcome, marked itself delivered, and said nothing to the conversation that asked for it. `TaskGraphContinuationDeliverer` posts the roll-up with per-step detail. `Reinvoke` stays unimplemented on purpose: a safe one needs the new agent run to remember it was a continuation at depth N so `MAX_REINVOKE_DEPTH` can stop the chain, and nothing durable records that — a cap that never trips is worse than degrading to a message.

  **IT71 grows to 16 checks.** TG14 drives the save-to-binding round trip that Phase 6 owed; TG15 pins that a scoped trigger actually narrows; TG16 pins that two workflows on one entity keep separate bindings pointing at their own agents, and that re-saving finds its own row rather than adding a third. TG14 caught a second real bug on its first run — the invocation-type mismatch above — and TG16 is what surfaced the unique constraint.

### Patch Changes

- 489aecd: Make SQL Server save-call SQL variable suffixes a deterministic PK hash instead of a random uuid slice, so MetadataSync recaptures of an unchanged tree are byte-identical (loom #12 WP3). The suffix is the first 12 hex of sha1(`schema.table|pk`) with key values normalized (UUIDs lower-cased, Dates as ISO-8601), plus `_n` when the same hash repeats inside one TransactionGroup. The allocator lives on GenericDatabaseProvider (shared GenerateSaveSQL orchestrator); SQLServerDataProvider.RenderSaveCallBinding consumes it. `SQLServerTransactionGroup.scopeItemVariables` now scopes every name in a comma-separated DECLARE list (previously only the first), so batched submits no longer rely on per-item suffixes to keep locals distinct.
- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- 841e6ea: Harden several SQL text-building paths that substituted values into query strings without parameterization or escaping.

  **`@memberjunction/server`** — `ReportResolver.CreateReportFromConversationDetailID` built its `WHERE` clause via direct string interpolation of the `ConversationDetailID` argument. It now binds the value through `mssql`'s parameterized `request.input(...)` as a `UniqueIdentifier`, consistent with the parameterization pattern already used elsewhere in the package, and gets GUID-format validation as a side effect.

  **`@memberjunction/generic-database-provider`** — `GenericDatabaseProvider.CheckRecordRLS` built its primary-key `WHERE` clause without escaping embedded quotes in the key value, unlike the sibling `Load()` path a few lines above, which already escapes. The RLS-check path now mirrors `Load()`'s escaping so a primary key value containing a quote can't alter the query's structure.

  **`@memberjunction/core`** — `RowLevelSecurityFilterInfo.MarkupFilterText` did two things that could weaken a row-level security filter: it let `undefined` user-property values through as the literal string `"undefined"`, and it never escaped quotes in substituted values. Both are fixed — `undefined` now falls through to the existing unresolved-token handling (same as `null` and object-typed values already did), and substituted values now have embedded single quotes doubled.

  Behavior note for deployments with existing role-based RLS filters: equality-style filters (`Col = '{{UserX}}'`) are unaffected. Filters written in negation form (`<>`, `NOT IN`, `NOT LIKE`) against a user property that can be `undefined` previously matched more rows than intended (a permissive gap) and will now correctly match fewer — reviewed as: users may see fewer rows than before the upgrade, which is the deliberate direction of this fix, not a new restriction to work around.

  **`@memberjunction/ng-react`** — `RuntimeUtilities.provider` was initialized directly from the global `Metadata.Provider` at class-field scope. The value was always overwritten before use by `buildUtilities()`'s existing `provider ?? Metadata.Provider` fallback, so this is a no-behavior-change cleanup that stops the class body from touching the global provider directly.

- 8288711: Fix process-wide server cache corruption, and make the cache structurally unable to be
  corrupted by consumers.

  **Take this bump urgently if you run MJAPI.** `ResolverBase` mapped GraphQL transport field
  names onto the data provider's own result rows, which the server cache holds _by reference_.
  Preparing one GraphQL response therefore rewrote `__mj_CreatedAt` to the wire alias
  `_mj__CreatedAt` **inside the live cache**, and every later read served the corrupted shape —
  failing in `BaseEntity.SetMany` with `Field _mj__CreatedAt does not exist on <Entity>`. The
  cache is process-wide, so a single response poisoned every subsequent request across all
  workers. Fixed by mapping onto copies.

  Fixing it at the reader alone left the whole class of bug open — nothing in the type system or
  the API surface said "this array is shared, do not mutate," and the exposure runs in both
  directions (a cache _hit_ returns the stored array; a cache _miss_ stores the array it is about
  to return). So the cache now defends itself:
  - **`ILocalStorageProvider` gains an optional `readonly SharesReferences?: boolean`**, declaring
    whether a provider hands back live references (the in-memory providers) or serialized copies
    (IndexedDB, localStorage, Redis, MMKV). **Fully backward compatible**: existing implementations
    keep compiling, and omitting the property is not an opt-out — `LocalCacheManager` measures any
    provider that does not declare one (store a sentinel, read it back, compare identity), so a
    provider written before this contract still gets the correct protection instead of silently
    losing it to a falsy default.
  - **`LocalCacheManager` deep-freezes row data at write time** — rows, their nested values, and
    the array itself — but only when the provider shares references. Mutations then throw a
    `TypeError` at the offending line instead of silently corrupting shared state, and cache
    **hits cost nothing extra** (the freeze is a one-time per-write cost). Applied at both write
    funnels: `SetRunViewResult` / `SetRunQueryResult` and `storeCachedResults`, the in-place
    slot-maintenance path that bypasses the first. The freeze lands immediately after the only
    gate that can decline a write (the synchronous oversized-entry check) and **before** the
    awaited eviction steps — callers do not always await these methods, so any yield point
    before the freeze is a window in which shared rows are handed out still mutable. Browser
    clients are untouched (IndexedDB / localStorage serialize), but **Node-side clients — the
    CLI, MetadataSync, and anything else on an in-memory provider — do get the freeze**, so
    "client behavior is unchanged" holds only for the browser. The freeze decision also follows
    the provider across `SetStorageProvider`: MJAPI initializes on the in-memory provider during
    engine loading and swaps to Redis afterward, two providers with opposite semantics in one
    process. The deep-freeze skips **binary payloads**
    (`Buffer`/TypedArray/`ArrayBuffer`, e.g. `varbinary` columns — `Object.freeze` throws on
    non-empty views by spec), freezes parent-first so cycles terminate, and a freeze failure of
    any kind degrades to a logged, unfrozen store — it can never fail a `RunView`/`RunQuery`.
  - **Dataset cache slots get their own key namespace.** `GetDatasetByName` keyed its
    write-through cache with the same fingerprint builder ordinary reads use, passing only
    `{ EntityName, ExtraFilter }` — and every shipped dataset item has a NULL `WhereClause`, so a
    dataset item and a plain unfiltered `RunView` of the same entity produced an IDENTICAL key and
    silently shared one slot. That leaked the `MJ_Metadata` scaffolding exemption below to ordinary
    callers of `MJ: Entities` / `MJ: Entity Fields` (the most-read entities in the process, served
    unfrozen), and in the other direction let an ordinary read repopulate an evicted slot FROZEN so
    the next metadata refresh threw. `GenerateRunViewFingerprint` now takes an optional dataset
    segment, appended only when supplied — ordinary reads keep their exact pre-existing key, so no
    existing cache entry is invalidated.
  - **`CacheWriteOptions.ProviderInternalScaffolding`** exempts slots whose only consumer is the
    provider that wrote them — scoped to the **`MJ_Metadata` dataset only** at its single write
    site. Metadata bootstrap needs this: the provider's own assembly (`PostProcessEntityMetadata`,
    plus `GetAllMetadata`'s Applications assembly) hydrates its object graph by mutating those
    rows in place. Every **other** dataset's cached rows are frozen shared state like any RunView
    result, because `GetDatasetByName` serves them to arbitrary consumers (`BaseEngine.Load` hands
    the live arrays to every engine subclass). The flag is persisted and carried forward through
    slot maintenance so a later save cannot re-freeze the slot.

  Pre-existing consumer bugs surfaced by the freeze and fixed:
  - **`BaseEntity.Get()` wrote to its own source row.** The raw-mode fast path keeps the caller's
    row by reference and `Get()` wrote back into it to memoize a converted `Date` or an rtrimmed
    fixed-width string — so on a cache-served row, _reading_ a `datetime` or `CHAR(n)` field threw.
    This broke AI cost calculation on `MJ: AI Model Costs.Currency`. `Get()` now memoizes into a
    per-instance side table and never writes to the row at all. Gating the write on a once-sampled
    `Object.isFrozen` was not sufficient: the freeze is asynchronous relative to the consumer (cache
    writes are not always awaited), so the sample could be stale by the first read and the write
    still threw. Keeping the memo off the row makes freeze timing irrelevant AND restores the
    optimization for frozen rows, which the isFrozen-guard version had given up.
  - **`ResolverBase.MapFieldNamesToCodeNames` renamed fields on its argument.** Callers pass rows
    straight from `findBy`/`RunView` — the cache's own objects — so with the freeze in place
    `UserByEmail`, `UserByID`, `UserByEmployeeID` and every CodeGen-generated single-record resolver
    over a cached entity threw `Cannot add property _mj__CreatedAt, object is not extensible`
    (reproduced live against a running MJAPI). Before the freeze it did something quieter and worse:
    it rewrote the cached row's keys. It now returns a copy, which fixes every call site at once;
    `ArrayMapFieldNamesToCodeNames` likewise returns a new array of new objects.
  - **`GenericDatabaseProvider.serveFromServerCache` and the smart-cache legs** duplicated
    `CachedRunViewResult` as four inline structural types, which had already caused one silent
    field drop; they now share the canonical type.
  - **The singular server RunView path silently dropped a `PostRunView` hook's returned
    replacement result** (`PostRunView` reassigned a local; `RunView` returned the pre-hook
    reference), while the client and batch paths honored it. The freeze un-masked this: with
    in-place row mutation now throwing, no signature-conformant result-modifying hook worked on
    that path at all. `PostRunView` now copies a hook-supplied replacement onto the result object
    it was handed, so the change reaches the caller — its `Promise<void>` signature is unchanged,
    so external subclasses that override it keep compiling. Hook docs (`PostRunViewHook`,
    `BaseServerMiddleware.PostRunView`) now state that rows may be frozen shared cache state:
    modify by mapping onto copies (`results.Results = results.Results.map(r => ({ ...r, ... }))`)
    or return a new result — never mutate rows in place.
  - **Cache-served reads skipped the `PostRunView` hook chain entirely.** `PostRunView` is the
    OUTPUT half of the data-hook enforcement seam (masking / audit) and hooks receive
    `contextUser`, so masking is per-user while a cache slot is shared — there is no correct way
    to apply it once at write time for a reader who has not arrived yet. Three of the four server
    paths already ran the chain (miss, mixed batch, client smart-cache); the singular cache hit and
    the all-cached batch returned early, so masking depended on whether a _sibling_ view in the same
    batch happened to miss. This looked correct before only by accident: the cache write precedes
    the hooks, so an in-place masking hook wrote through into the cached rows — which both made
    later hits appear masked and baked one user's masking decision into a shared slot. Both hit
    paths now run the chain against the per-hit result wrapper, so a hook's replacement reaches the
    caller and can never write back into the cache. The zero-hook path (the default — no shipped
    middleware overrides `PostRunView`) costs ~80ns, down from ~2.4µs: `GetDataHooks` now memoizes
    the resolved global object store, whose `GetGlobalObjectStore()` probe throws and catches a
    `ReferenceError` on every call under Node (~1.4µs), and the hit paths check for registered hooks
    before awaiting the chain.

  The cache result types stay ordinary mutable arrays, documented as shared-and-frozen: the runtime
  freeze is the enforcement, and a `readonly` marker would have broken existing downstream readers
  without adding protection. **This release contains no breaking changes** — every public signature
  it touches is additive or unchanged.

  Consumer-facing contract, documented in `guides/CACHING_AND_PUBSUB_GUIDE.md`: **treat rows from
  `RunView`/`RunViews`/`RunQuery` as read-only** unless you produced them. Copy before mutating —
  `rows.map(r => ({ ...r }))`, `[...rows].sort(...)`. Narrow-`Fields` requests and
  `ResultType: 'entity_object'` results are unaffected (both get per-caller objects).

- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- f544a93: Event-driven metadata refresh from dataset membership, and an authoritative dataset-status oracle.

  **The problem.** A server process never refreshed its own in-memory metadata after a permission-bearing save it itself processed: the only trigger was the periodic `RefreshIfNeeded()` poller, and its staleness check (`GetDatasetStatusByName` Phase 1) derived each MJ_Metadata item's "remote" timestamp from the server's **own cached dataset slots** — a closed loop. A tightened field-security rule was therefore not enforced over the wire until process restart. Clients had no event-driven metadata refresh at all — a browser loaded metadata once per page load.

  **The fix, in three parts:**
  1. **Dataset-membership-driven refresh (`ProviderBase`).** When a provider loads the MJ_Metadata dataset, it records which entities compose it (`registerMetadataDatasetMembership`; persisted beside the metadata snapshot for warm boots). The existing static write-invalidation fan-out now also routes save/delete/remote-invalidate events to `handleMetadataMemberEntityEvent`: a write to any member entity schedules a refresh of the provider that owns that metadata, gated by a fail-open backend-identity check for multi-provider processes. Membership is the dataset definition itself — adding a `DatasetItem` row extends coverage with no code change, and no entity names are hardcoded anywhere. Scheduling and refresh policy are per-tier: **database providers** debounce briefly (500ms, burst-coalescing, so the enclosing transaction commits first) and hard-`Refresh()` — the writer must not trust any cache for the re-read; **`GraphQLDataProvider`** coalesces into a long randomized window (15–45s, since every browser receives every write broadcast and MJ_Metadata's members include routinely-written entities like dashboards and queries — the window caps each browser at one staleness check and at most one metadata pull per window, jittered so sessions never stampede together) and then runs the staleness check, re-pulling the graph only when genuinely stale. Single-flight guards the reload itself: a refresh request arriving mid-reload queues exactly one follow-up instead of racing a concurrent reload whose older snapshot could win the swap.
  2. **The staleness oracle is authoritative.** `GetDatasetStatusByName` no longer derives status from cached dataset slots — status is always the batched SQL MAX/COUNT per item (the cache remains fully in play for the _data_ reads in `GetDatasetByName`), and the status query now composes the stored item `WhereClause` with the runtime filter, matching the data read (previously the SQL path ignored the stored clause).
  3. **Throttle bypass for event-driven checks.** `CheckToSeeIfRefreshNeeded`/`RefreshIfNeeded` accept an optional `bypassMinCheckInterval`; event-driven callers hold positive evidence a member entity was written, and the 30s min-check throttle would otherwise silently drop the second of two permission changes made inside one window.

  Permission changes are now enforced by the server that processed them within ~1–2 seconds (one full metadata reload per debounced burst, in the background — requests keep serving the old graph until the atomic swap) instead of not until process restart. Other server instances converge on their periodic tick, which the oracle fix makes genuinely reliable. Connected browsers converge within the client coalescing window — display freshness only; enforcement is server-side either way.

- 9f73528: Nested transactions live on GenericDatabaseProvider. Depth 1 is a physical BEGIN; depth 2+ is a dialect savepoint. A savepoint error on a published handle (`ENOTBEGUN`/`EABORT`/`25P01`) throws `DoomedTransactionError` instead of opening a second physical TX (torn write). Nested begin with no physical TX is corruption. Physical hooks are abstract; `AbandonPhysicalTransaction` unpublishes on EABORT; `AfterPhysicalCommit` runs after the mutex. `TransactionDepth` moved to `@memberjunction/core` with deprecated camelCase aliases (`transactionDepth`, `savepointStack`, `inTransaction`, `inNestedTransaction`) for one release. `ResetTransactionState()` replaces poking private fields. Upgraders: read `TransactionDepth` (not a duck-typed `transactionDepth` that would be undefined).
- 44fca09: Applying a `MaxRows` cap no longer rewrites the caller's SQL on PostgreSQL.

  `QueryPagingEngine.applyMaxRowsViaAST` injected the row cap by calling `SetOuterCap` and then re-emitting the entire statement with `SQLParser.ToSQL()`. That is an AST round-trip, and `node-sql-parser` normalizes as it generates — keywords come back upper-cased and identifiers re-quoted. Appending one clause should not rewrite the statement around it.

  On SQL Server the normalization is invisible. On PostgreSQL it is a correctness bug, because the provider's identifier auto-quoter runs afterwards over the now-upper-cased statement and quotes any keyword missing from its allowlist:

  ```
  caller wrote:   ORDER BY x ASC nulls last
  ToSQL emitted:  ORDER BY x ASC NULLS LAST
  auto-quoted to: ORDER BY x ASC "NULLS" "LAST"
  PostgreSQL:     syntax error at or near ""NULLS""
  ```

  The round-trip also rewrote `cp."recordKey"` to `"cp"."recordKey"` and `::integer` to `::INTEGER`.

  Found in production alongside the auto-quoter keyword gaps fixed in `@memberjunction/sql-dialect`. The two are independent halves of the same failure: completing the keyword list makes the upper-cased output harmless, while this makes the output stop changing in the first place — which matters for every caller whose SQL has to survive a cap, not only those using a keyword the allowlist happened to miss.

  Where a trailing `LIMIT N` is provably equivalent to the AST injection — a plain `SELECT` with no existing cap, on a dialect that caps with a suffix, and with no `OFFSET` / `FETCH` / `FOR UPDATE`-style clause that must follow `LIMIT` — the cap is now appended as text and the statement is left byte-identical. Every other shape falls through to the existing AST path unchanged, so this narrows the blast radius without altering any result.

  Deliberately **not** switched to the existing `outerWrap` fallback, which is also text-preserving. Wrapping puts the cap above a subquery's `ORDER BY`, where PostgreSQL does not guarantee the inner ordering survives, so a "top 100 by rank" query could return an arbitrary 100. Inline injection is the semantically correct path and stays the default.

  SQL Server is unaffected: `TOP N` is a prefix that has to sit between `SELECT` and the select list, a position no append can reach, so it continues to use the AST path.

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- e26c866: Fix keyset (`AfterKey`) pagination returning duplicate rows and silently skipping others.

  A keyset walk was ordered inconsistently across its own pages. Page 1 has no cursor yet, so `usingKeyset` is false and the query fell through to the plain row-limited path — which emitted `SELECT TOP N …` with **no `ORDER BY` at all**, letting the engine return an arbitrary N rows. Page 2 onward then forced `ORDER BY <pk>` plus the seek predicate `<pk> > @afterKey`. Because the two orderings disagreed, rows from page 1 were re-returned on page 2, and rows the arbitrary first page happened to include could be skipped by the walk entirely.

  The fix gives every row-limited query the determinism that OFFSET pagination already had: when `MaxRows` (or the entity's `UserViewMaxRows`) limits the result and the caller supplied no `OrderBy`, the query now orders by the primary key. `TOP N` / `LIMIT N` without an `ORDER BY` is undefined by definition, so this is a general correctness fix rather than a keyset-specific patch — and it makes page 1 of a keyset walk agree with every page after it, since both order by the same PK.

  Verified against real data: a four-page keyset walk over a 32-row universe previously duplicated 4 of the 8 rows on page 2; it now returns all 32 rows exactly once, with none missed. This is the defect behind the long-standing `IT25 - View Execution (client-first)` / `view-execution.V10` integration failure.

  **Behavior note**: this changes _which_ N rows an unordered `MaxRows` query returns. That set was previously undefined and could vary between runs, so no correct caller can have depended on it — but callers that were incidentally observing storage order will now see primary-key order. It also introduces a sort for entities whose primary key is not the clustered index.

- cda0187: Threshold-mode SQL logging (Explorer SQL logging sessions, `mj sync watch`) now emits the batch separator before any statement that would redeclare a variable already declared in the current batch. Save-call variable suffixes are deterministic per record since #4257, so an edit followed by a correction of one record produced two identical `DECLARE` lists in one batch, which SQL Server rejects on replay ("The variable name … has already been declared"). Names are compared case-insensitively and the set resets at each separator; the count-based separator and legacy per-statement mode are unchanged.
- f2f1491: Transaction commit and rollback no longer race a queued query, and a failed commit no longer leaks the transaction.

  Every transactional query on a `SQLServerDataProvider` instance is serialized through its SQL queue, but `CommitPhysicalTransaction` and `RollbackPhysicalTransaction` bypassed it. They approximated "queue drained" by polling a private mssql field for up to 2 seconds, then **gave up silently and committed anyway** — which mssql rejects with `Can't commit transaction. There is a request in progress.` A `finally` then nulled the handle before the base class's abandon could roll it back, so the server-side transaction was left open and the caller's own rollback reported `No active transaction to rollback` on top of the real error. Under runner load that was roughly one in five integration runs failing inside `mj sync push`, across unrelated branches.
  - **`drainSQLQueue()`** waits deterministically for every enqueued transactional query to finish — awaiting the most recently enqueued promise and looping until nothing new arrived — and commit/rollback call it first. No timeout, no private field.
  - **`waitForActiveRequest` now throws** on timeout instead of falling through, naming the actual cause: a request that bypassed the queue.
  - **A failed commit keeps the handle** so `AbandonPhysicalTransaction` can roll the doomed transaction back; it is cleared only on success.
  - **`GenericDatabaseProvider`** treats a rollback issued after a failed outermost commit as already done rather than a second failure, since the abandon already rolled the handle back. The flag resets when the next physical transaction begins.

  See #4447 for the failure analysis and #4454 for the follow-up that routes commit through the queue.

- 905820a: Sync-scoped write-side-effect suppression. Record Changes and geocoding are per-write side effects, but the only way to relieve a high-volume writer of them was turning the entity flags off — which also turns them off for every human and API writer of the same entities, permanently. New `EntitySaveOptions.SkipRecordChanges` / `SkipGeoCoding` (and `EntityDeleteOptions.SkipRecordChanges`) scope the suppression to the individual save: providers omit the audit-row wrap and the geocode side trip for saves that carry the options, and only those. The sync engine sets them on its own writes when the connection asks via `Configuration.writeSideEffects === 'suppressed'` — fail-closed: absent or malformed configuration keeps the side effects on, and a save outside a suppressing sync run can never carry them. Materially identical to flags-off for the sync's writes; invisible to every other writer. The delete option is mirrored onto the GraphQL `DeleteOptionsInput` because the schema-sync gate requires every `EntityDeleteOptions` field to appear there, but it is **not honoured over the wire**: every wire entry point sanitizes it back to false and logs the attempt, because suppressing an audit row is a higher privilege than `entity:delete` — the only authorization a delete mutation performs. That keeps delete at exact parity with save, whose options have no GraphQL input type at all.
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

- 88f8898: Fix Explorer view/grid search returning 0 rows — or refusing outright — for ordinary search terms (#4392).

  `UserSearchString` is not a SQL clause: it is the free text a person typed into a search box. It normally never reaches SQL as a fragment — `GenericDatabaseProvider.createViewUserSearchSQL` builds every predicate itself from `IncludeInUserSearchAPI` metadata and lands the text only inside a string literal, with single quotes doubled and LIKE metacharacters escaped under an explicit `ESCAPE`. Two screens intended for genuine SQL fragments were nonetheless applied to it, and each rejected real searches:
  - **`ResolverBase.screenClientViewClauses`** ran it through the GraphQL-boundary base-view AST screen, which wraps its argument as `SELECT 1 FROM x WHERE (<clause>)` and fails closed when that does not parse. `Marcus Chen` parsed as nothing and `O'Leary` as an unterminated literal, so both were refused; only terms that happened to be valid SQL survived — which made essentially every person-name search return 0 rows.
  - **`GenericDatabaseProvider`** ran it through the `ValidateUserProvidedSQLClause` keyword denylist on the view and count paths. Word-boundary-matched against free text, that refused `Union Pacific`, `Update Request` and `drop shipment`, along with any term containing `;`, `--`, `/*` or `xp_` — and the error reached the grid with a null message, so the search box simply looked broken.

  Both screens are removed from this one input. Every genuine clause fragment is screened exactly as before: `ExtraFilter`, `OrderBy` and `OverrideExcludeFilter` keep the boundary AST screen, and they plus the rendered WHERE clause keep the provider denylist.

  **One exception, deliberately retained.** A field carrying `UserSearchParamFormatAPI` splices the term into an admin-authored format that may place `{0}` _outside_ quotes (` = {0}` on a numeric field is a supported configuration). There the term is not confined to a literal, so `createViewUserSearchSQL` re-applies `ValidateUserProvidedSQLClause` — but only when such a field will actually participate in the search, which means a field excluded by field-level security does not trigger it. Entities without such a field are unaffected.

  **Full-text search behavior change.** For `FullTextSearchEnabled` entities, the boolean-operator detection in the full-text branch is now word-boundary based rather than substring based. Previously `OR` matched inside "c**or**porate" and `AND` inside "st**and**ard", so ordinary two-word searches were emitted with `%` joins (`Corporate%Office`) — not valid full-text syntax. They are now joined correctly (`Corporate AND Office`). Multi-word terms only began reaching this branch once the boundary screen stopped refusing them, so without this the fix would not have applied to full-text entities. Deployments relying on the previous `%`-joined output should re-check their full-text searches.

  Covered by regression tests at the GraphQL boundary (`ResolverBase.filterEscaping.test.ts`), in the generated search SQL including the custom-format and field-level-security interactions (`createViewUserSearchSQL.test.ts`), and end-to-end over the real client transport (integration check `runview-matrix.RVM19`).

- Updated dependencies [394d276]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [806e7f2]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [1fdd5d0]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [b46330e]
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
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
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
- Updated dependencies [d8adda1]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/actions@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/aiengine@6.1.0
  - @memberjunction/sql-parser@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/sql-dialect@6.1.0
  - @memberjunction/geo-core@6.1.0
  - @memberjunction/queue@6.1.0
  - @memberjunction/ai-vectors-memory@6.1.0
  - @memberjunction/encryption@6.1.0
  - @memberjunction/query-processor@6.1.0

## 6.1.0-edge.7

### Minor Changes

- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

### Patch Changes

- 44fca09: Applying a `MaxRows` cap no longer rewrites the caller's SQL on PostgreSQL.

  `QueryPagingEngine.applyMaxRowsViaAST` injected the row cap by calling `SetOuterCap` and then re-emitting the entire statement with `SQLParser.ToSQL()`. That is an AST round-trip, and `node-sql-parser` normalizes as it generates — keywords come back upper-cased and identifiers re-quoted. Appending one clause should not rewrite the statement around it.

  On SQL Server the normalization is invisible. On PostgreSQL it is a correctness bug, because the provider's identifier auto-quoter runs afterwards over the now-upper-cased statement and quotes any keyword missing from its allowlist:

  ```
  caller wrote:   ORDER BY x ASC nulls last
  ToSQL emitted:  ORDER BY x ASC NULLS LAST
  auto-quoted to: ORDER BY x ASC "NULLS" "LAST"
  PostgreSQL:     syntax error at or near ""NULLS""
  ```

  The round-trip also rewrote `cp."recordKey"` to `"cp"."recordKey"` and `::integer` to `::INTEGER`.

  Found in production alongside the auto-quoter keyword gaps fixed in `@memberjunction/sql-dialect`. The two are independent halves of the same failure: completing the keyword list makes the upper-cased output harmless, while this makes the output stop changing in the first place — which matters for every caller whose SQL has to survive a cap, not only those using a keyword the allowlist happened to miss.

  Where a trailing `LIMIT N` is provably equivalent to the AST injection — a plain `SELECT` with no existing cap, on a dialect that caps with a suffix, and with no `OFFSET` / `FETCH` / `FOR UPDATE`-style clause that must follow `LIMIT` — the cap is now appended as text and the statement is left byte-identical. Every other shape falls through to the existing AST path unchanged, so this narrows the blast radius without altering any result.

  Deliberately **not** switched to the existing `outerWrap` fallback, which is also text-preserving. Wrapping puts the cap above a subquery's `ORDER BY`, where PostgreSQL does not guarantee the inner ordering survives, so a "top 100 by rank" query could return an arbitrary 100. Inline injection is the semantically correct path and stays the default.

  SQL Server is unaffected: `TOP N` is a prefix that has to sit between `SELECT` and the select list, a position no append can reach, so it continues to use the AST path.

- 88f8898: Fix Explorer view/grid search returning 0 rows — or refusing outright — for ordinary search terms (#4392).

  `UserSearchString` is not a SQL clause: it is the free text a person typed into a search box. It normally never reaches SQL as a fragment — `GenericDatabaseProvider.createViewUserSearchSQL` builds every predicate itself from `IncludeInUserSearchAPI` metadata and lands the text only inside a string literal, with single quotes doubled and LIKE metacharacters escaped under an explicit `ESCAPE`. Two screens intended for genuine SQL fragments were nonetheless applied to it, and each rejected real searches:
  - **`ResolverBase.screenClientViewClauses`** ran it through the GraphQL-boundary base-view AST screen, which wraps its argument as `SELECT 1 FROM x WHERE (<clause>)` and fails closed when that does not parse. `Marcus Chen` parsed as nothing and `O'Leary` as an unterminated literal, so both were refused; only terms that happened to be valid SQL survived — which made essentially every person-name search return 0 rows.
  - **`GenericDatabaseProvider`** ran it through the `ValidateUserProvidedSQLClause` keyword denylist on the view and count paths. Word-boundary-matched against free text, that refused `Union Pacific`, `Update Request` and `drop shipment`, along with any term containing `;`, `--`, `/*` or `xp_` — and the error reached the grid with a null message, so the search box simply looked broken.

  Both screens are removed from this one input. Every genuine clause fragment is screened exactly as before: `ExtraFilter`, `OrderBy` and `OverrideExcludeFilter` keep the boundary AST screen, and they plus the rendered WHERE clause keep the provider denylist.

  **One exception, deliberately retained.** A field carrying `UserSearchParamFormatAPI` splices the term into an admin-authored format that may place `{0}` _outside_ quotes (` = {0}` on a numeric field is a supported configuration). There the term is not confined to a literal, so `createViewUserSearchSQL` re-applies `ValidateUserProvidedSQLClause` — but only when such a field will actually participate in the search, which means a field excluded by field-level security does not trigger it. Entities without such a field are unaffected.

  **Full-text search behavior change.** For `FullTextSearchEnabled` entities, the boolean-operator detection in the full-text branch is now word-boundary based rather than substring based. Previously `OR` matched inside "c**or**porate" and `AND` inside "st**and**ard", so ordinary two-word searches were emitted with `%` joins (`Corporate%Office`) — not valid full-text syntax. They are now joined correctly (`Corporate AND Office`). Multi-word terms only began reaching this branch once the boundary screen stopped refusing them, so without this the fix would not have applied to full-text entities. Deployments relying on the previous `%`-joined output should re-check their full-text searches.

  Covered by regression tests at the GraphQL boundary (`ResolverBase.filterEscaping.test.ts`), in the generated search SQL including the custom-format and field-level-security interactions (`createViewUserSearchSQL.test.ts`), and end-to-end over the real client transport (integration check `runview-matrix.RVM19`).

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/aiengine@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/sql-dialect@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/encryption@6.1.0-edge.7
  - @memberjunction/queue@6.1.0-edge.7
  - @memberjunction/query-processor@6.1.0-edge.7
  - @memberjunction/geo-core@6.1.0-edge.7
  - @memberjunction/ai-vectors-memory@6.1.0-edge.7
  - @memberjunction/sql-parser@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- 489aecd: Make SQL Server save-call SQL variable suffixes a deterministic PK hash instead of a random uuid slice, so MetadataSync recaptures of an unchanged tree are byte-identical (loom #12 WP3). The suffix is the first 12 hex of sha1(`schema.table|pk`) with key values normalized (UUIDs lower-cased, Dates as ISO-8601), plus `_n` when the same hash repeats inside one TransactionGroup. The allocator lives on GenericDatabaseProvider (shared GenerateSaveSQL orchestrator); SQLServerDataProvider.RenderSaveCallBinding consumes it. `SQLServerTransactionGroup.scopeItemVariables` now scopes every name in a comma-separated DECLARE list (previously only the first), so batched submits no longer rely on per-item suffixes to keep locals distinct.
- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- f544a93: Event-driven metadata refresh from dataset membership, and an authoritative dataset-status oracle.

  **The problem.** A server process never refreshed its own in-memory metadata after a permission-bearing save it itself processed: the only trigger was the periodic `RefreshIfNeeded()` poller, and its staleness check (`GetDatasetStatusByName` Phase 1) derived each MJ_Metadata item's "remote" timestamp from the server's **own cached dataset slots** — a closed loop. A tightened field-security rule was therefore not enforced over the wire until process restart. Clients had no event-driven metadata refresh at all — a browser loaded metadata once per page load.

  **The fix, in three parts:**
  1. **Dataset-membership-driven refresh (`ProviderBase`).** When a provider loads the MJ_Metadata dataset, it records which entities compose it (`registerMetadataDatasetMembership`; persisted beside the metadata snapshot for warm boots). The existing static write-invalidation fan-out now also routes save/delete/remote-invalidate events to `handleMetadataMemberEntityEvent`: a write to any member entity schedules a refresh of the provider that owns that metadata, gated by a fail-open backend-identity check for multi-provider processes. Membership is the dataset definition itself — adding a `DatasetItem` row extends coverage with no code change, and no entity names are hardcoded anywhere. Scheduling and refresh policy are per-tier: **database providers** debounce briefly (500ms, burst-coalescing, so the enclosing transaction commits first) and hard-`Refresh()` — the writer must not trust any cache for the re-read; **`GraphQLDataProvider`** coalesces into a long randomized window (15–45s, since every browser receives every write broadcast and MJ_Metadata's members include routinely-written entities like dashboards and queries — the window caps each browser at one staleness check and at most one metadata pull per window, jittered so sessions never stampede together) and then runs the staleness check, re-pulling the graph only when genuinely stale. Single-flight guards the reload itself: a refresh request arriving mid-reload queues exactly one follow-up instead of racing a concurrent reload whose older snapshot could win the swap.
  2. **The staleness oracle is authoritative.** `GetDatasetStatusByName` no longer derives status from cached dataset slots — status is always the batched SQL MAX/COUNT per item (the cache remains fully in play for the _data_ reads in `GetDatasetByName`), and the status query now composes the stored item `WhereClause` with the runtime filter, matching the data read (previously the SQL path ignored the stored clause).
  3. **Throttle bypass for event-driven checks.** `CheckToSeeIfRefreshNeeded`/`RefreshIfNeeded` accept an optional `bypassMinCheckInterval`; event-driven callers hold positive evidence a member entity was written, and the 30s min-check throttle would otherwise silently drop the second of two permission changes made inside one window.

  Permission changes are now enforced by the server that processed them within ~1–2 seconds (one full metadata reload per debounced burst, in the background — requests keep serving the old graph until the atomic swap) instead of not until process restart. Other server instances converge on their periodic tick, which the oracle fix makes genuinely reliable. Connected browsers converge within the client coalescing window — display freshness only; enforcement is server-side either way.

- 9f73528: Nested transactions live on GenericDatabaseProvider. Depth 1 is a physical BEGIN; depth 2+ is a dialect savepoint. A savepoint error on a published handle (`ENOTBEGUN`/`EABORT`/`25P01`) throws `DoomedTransactionError` instead of opening a second physical TX (torn write). Nested begin with no physical TX is corruption. Physical hooks are abstract; `AbandonPhysicalTransaction` unpublishes on EABORT; `AfterPhysicalCommit` runs after the mutex. `TransactionDepth` moved to `@memberjunction/core` with deprecated camelCase aliases (`transactionDepth`, `savepointStack`, `inTransaction`, `inNestedTransaction`) for one release. `ResetTransactionState()` replaces poking private fields. Upgraders: read `TransactionDepth` (not a duck-typed `transactionDepth` that would be undefined).
- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- cda0187: Threshold-mode SQL logging (Explorer SQL logging sessions, `mj sync watch`) now emits the batch separator before any statement that would redeclare a variable already declared in the current batch. Save-call variable suffixes are deterministic per record since #4257, so an edit followed by a correction of one record produced two identical `DECLARE` lists in one batch, which SQL Server rejects on replay ("The variable name … has already been declared"). Names are compared case-insensitively and the set resets at each separator; the count-based separator and legacy per-statement mode are unchanged.
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [806e7f2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/aiengine@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/geo-core@6.1.0-edge.6
  - @memberjunction/sql-parser@6.1.0-edge.6
  - @memberjunction/sql-dialect@6.1.0-edge.6
  - @memberjunction/ai-vectors-memory@6.1.0-edge.6
  - @memberjunction/queue@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/encryption@6.1.0-edge.6
  - @memberjunction/query-processor@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 905820a: Sync-scoped write-side-effect suppression. Record Changes and geocoding are per-write side effects, but the only way to relieve a high-volume writer of them was turning the entity flags off — which also turns them off for every human and API writer of the same entities, permanently. New `EntitySaveOptions.SkipRecordChanges` / `SkipGeoCoding` (and `EntityDeleteOptions.SkipRecordChanges`) scope the suppression to the individual save: providers omit the audit-row wrap and the geocode side trip for saves that carry the options, and only those. The sync engine sets them on its own writes when the connection asks via `Configuration.writeSideEffects === 'suppressed'` — fail-closed: absent or malformed configuration keeps the side effects on, and a save outside a suppressing sync run can never carry them. Materially identical to flags-off for the sync's writes; invisible to every other writer. The delete option is mirrored onto the GraphQL `DeleteOptionsInput` because the schema-sync gate requires every `EntityDeleteOptions` field to appear there, but it is **not honoured over the wire**: every wire entry point sanitizes it back to false and logs the attempt, because suppressing an audit row is a higher privilege than `entity:delete` — the only authorization a delete mutation performs. That keeps delete at exact parity with save, whose options have no GraphQL input type at all.
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [4eb87c5]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/aiengine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/sql-dialect@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/queue@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/encryption@6.1.0-edge.5
  - @memberjunction/query-processor@6.1.0-edge.5
  - @memberjunction/geo-core@6.1.0-edge.5
  - @memberjunction/ai-vectors-memory@6.1.0-edge.5
  - @memberjunction/sql-parser@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/aiengine@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/geo-core@6.1.0-edge.4
  - @memberjunction/sql-dialect@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/queue@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/encryption@6.1.0-edge.4
  - @memberjunction/query-processor@6.1.0-edge.4
  - @memberjunction/ai-vectors-memory@6.1.0-edge.4
  - @memberjunction/sql-parser@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 7300953: Query & Entity Materialization — snapshot a stored Query's result (or an entity's base view) into a physical table that IS its own read-only entity, refreshed on a schedule with an atomic wrapper-view swap. Base-view (entity) materialization is cross-engine (SQL Server + PostgreSQL); query materialization runs on SQL Server today and becomes cross-engine once the pre-existing `spCreateVirtualEntity` support proc is ported to PostgreSQL (tracked with the broader PG parity effort). The refresh SQL and read path are cross-engine on both.
  - **New `@memberjunction/materialization`** package: the refresh engine (`MaterializationRefresher`) — full-rebuild (shadow table + atomic view swap), `DirtyGroupRecompute` and MERGE-upsert `Incremental` strategies for keyed aggregations, combined-key `SHA2_256` surrogate hashing, and the advisory `MaterializationFreshness` mixed-freshness inspector.
  - **CodeGen** (`codegen-lib`): materializes flagged stored Queries + entity base views (cross-engine DDL, wrapper view, read-only Virtual Entity minting, migration-reuse detection); parameterization (row-filter → materialize-broad + read-time predicate); aggregation-key auto-detection; RLS-downgrade gate; and `DriftHold` flag-and-hold drift detection.
  - **Read path**: `RunViewParams.DataSource: 'Live' | 'Materialized'` (`core`) routed by `GenericDatabaseProvider.GetEffectiveBaseView`, plumbed through the GraphQL layer (`server`, `graphql-dataprovider`).
  - **Scheduling** (`scheduling-engine`): `MaterializationRefreshScheduledJobDriver` sweeps due materializations (skips `Disabled`/`DriftHold`).
  - **`core-entities` / `ng-core-entity-forms`**: generated `MJ: Materialized Results` + `MJ: Materialized Result Queries` (join) entities + `Query.IsMaterialized` + forms. The MR↔Query link lives in the `MaterializedResultQuery` join table — there is no `MaterializedResult.SourceQueryID` / `Query.MaterializedResultID` FK — avoiding the circular dependency of the direct-FK design.

  See `plans/query-entity-materialization.md` for the full design.

- 7300953: Query Materialization — Phase 2: parameterized RowFilterBroad read-time injection. A caller can now run a materialized parameterized stored Query with `RunQueryParams.DataSource: 'Materialized'` and the provider serves it from the broad materialized table with the query's row-filter parameters injected as **bound** read-time predicates, falling back to the live query on any uncertainty (serving live is always correct).
  - **`codegen-lib`**: the render-and-diff verifier now captures each row-filter predicate's operator + value shape (normalized to `column <op> value`, flipping `value < column`); `qualifyParameterizedQuery` builds a structured `ReadFilterSpec` and gates it to a safe operator whitelist (`=, !=, <>, <, >, <=, >=, IN, NOT IN` — `LIKE`/`IS`/`BETWEEN` stay live-only); `manage-metadata` persists the spec and enables Bucket-1 materialization. New migration adds `MaterializedResult.ReadFilterSpec` (+ the CodeGen-regenerated view/procs/EntityField).
  - **`core`**: `RunQueryParams.DataSource: 'Live' | 'Materialized'` (mirrors `RunViewParams`).
  - **`generic-database-provider`**: `InternalRunQuery` redirects a `DataSource:'Materialized'` read to `SELECT … FROM <materialized view> WHERE <spec predicates>` with values **bound** (never interpolated), and falls back to live on any doubt — not opted in, not fresh/Active, a parameter absent from the spec, an unsafe operator, or an execution error.
  - **`server` / `graphql-dataprovider`**: `DataSource` threaded through the RunQuery GraphQL surface (singular, batch, cache-check, and SystemUser paths).

  Proven by a differential reconstruction proof (13/13, real SQL Server) and a full provider-level `RunQuery` E2E (16/16). See `plans/query-entity-materialization-phase2.md`. Stacks on the Phase 1 materialization PR (merges after it).

### Patch Changes

- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- Updated dependencies [834f8d7]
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
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/aiengine@6.1.0-edge.3
  - @memberjunction/sql-parser@6.1.0-edge.3
  - @memberjunction/sql-dialect@6.1.0-edge.3
  - @memberjunction/queue@6.1.0-edge.3
  - @memberjunction/ai-vectors-memory@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/encryption@6.1.0-edge.3
  - @memberjunction/query-processor@6.1.0-edge.3
  - @memberjunction/geo-core@6.1.0-edge.3

## 6.1.0-edge.2

### Minor Changes

- 59def38: The entity-action substrate finishes what its schema has been promising. Seven pieces, all of which
  share a failure shape: a column, a flag or a field that read as configured and did nothing.

  **Action Filters now actually prevent execution.** `RunAction`'s filter-refusal branch built its
  result, logged it, and then fell through to run the action anyway — there was no `return`. Every
  Action Filter has therefore recorded that it prevented something while preventing nothing, since the
  mechanism shipped. The refusal row is why it went unnoticed: the observable said "prevented" and the
  side effect happened regardless, so #3606's claim that filters fail closed described evaluation,
  which landed, rather than enforcement, which did not. **Anyone relying on an Action Filter to gate an
  action has been getting the action anyway; after this it stops, which is the configured behaviour but
  a visible change.** A prevented run still writes a log row, deliberately — an operator should be able
  to see that a filter refused rather than wonder why nothing happened — so its `Message` is now an
  exported constant, since that is the only thing distinguishing a prevented run from an executed one.

  **Transition filters.** An entity action could see a record's current state and nothing else, so
  "when Status _becomes_ Approved" was indistinguishable from "when Status _is_ Approved" — which is
  true on every subsequent save too. `EntityChangeContext` now carries both sides of the save to where
  filters run, built from `EntityField.OldValue`, which `BaseEntity` has tracked all along and simply
  never carried anywhere. Filter code gets `DidFieldChange`, `DidFieldChangeToValue`, `OldValues` and
  `NewValues` on `ActionFilterContext`. A create reports no changes, because a record whose Status
  started at Approved did not _become_ anything. Comparison is loose across the string boundary
  metadata forces, so a configured `'1'` matches a numeric `1` rather than silently never matching.

  The capture happens as the first statement of `HandleEntityActions`, deliberately before its first
  `await`: After-hooks are fire-and-forget, and the moment that method yields, the save completes and
  reloads the entity, resetting every `OldValue`. Reading `IsCreate` from that same synchronous
  snapshot also closes a latent bug — `entity.IsSaved` was previously read _after_ an await, so a
  create whose save finalized in that window dispatched as `AfterUpdate`.

  **Two filter-substrate fixes fall out of using it for real.** `EntityActionFilter.Status` was never
  consulted, so a `Disabled` binding still gated — and filters fail closed, so that was not an inert
  row but a permanent block whose only symptom is a trigger that quietly stopped firing. And a binding
  pointing at an unresolvable filter used to reach the evaluator as `undefined` and throw there:
  fail-closed by accident, with no usable reason logged. It now returns a failed result naming the
  filter.

  **Workflow triggers accept a filter.** `ValidateWorkflowSpec` refused `WorkflowEntityEventTrigger.filter`
  outright because the contract to honor it did not exist. It now reconciles onto an owned
  `ActionFilter` bound through `EntityActionFilter` — the additive path — and validates that the
  expression parses, because filters fail closed and a syntax error is not a loud failure, it is a
  trigger that silently never fires.

  **Record Process on-change triggers.** `OnChangeEnabled` has described itself as running "per-record
  on save via an owned Entity Action" since the column shipped, and `OnChangeFilter` promised to
  "compile into the owned Entity Action Filter". Neither owned anything. Saving a Record Process now
  reconciles that binding, matching ownership on the `RecordProcessID` param — `Run Record Process` is
  one shared action, so matching on entity + action alone would let a second process silently repoint
  the first one's trigger. `OnChangeFilter` compiles through the same builder workflow triggers use, so
  one expression vocabulary covers both surfaces.

  **Durable `After*` dispatch (D14).** After-hooks are fire-and-forget, so a process dying mid-flight
  loses the action with nothing to retry it. `EntityAction.RunMode = 'Durable'` routes the dispatch to
  the task-graph substrate as a single-node durable graph — the claim protocol, restart recovery and
  orphan reclaim that already exist there — rather than adding a third async substrate. Opt-in per
  binding, because it costs a Task row, a dispatcher hop, and params persisted at rest. When no
  submitter is registered or submission fails, the work runs **inline**: `Durable` asks for the work to
  be harder to lose, so dropping it would make opting in less reliable than leaving it off. New
  `Task.ActionID` widens the assignment exclusivity to three ways, and `TaskGraphSpecNode.actionName`
  joins `agentName`/`assignToUser`.

  Durability replaces _execution_, not _dispatch_: `RunActionParams.DeferExecution` is called by
  `RunAction` in place of running the action, after validation and filters have passed, so a durable
  binding is gated by exactly what an inline one is gated by. Submitting at dispatch time instead —
  which is where this first landed — would have fired a scoped durable trigger for every record of the
  entity and a filtered one on every save.

  **Execution-log retention.** `Action.RetentionPeriod` and `ActionExecutionLog.RetentionPeriod` shipped
  with descriptions and no reader anywhere in the codebase; the log grew forever while the schema
  claimed otherwise. Retention is now stamped onto each row when the run starts — decided at write
  time, so editing an action's retention is a going-forward change rather than a retroactive deletion —
  and a new opt-in `Action Log Retention` scheduled job purges expired rows oldest-first, bounded per
  run, reporting when it stopped at its ceiling rather than because it was finished.

  **The `Validate` invocation hole.** `EntityActionInvocationValidate` overrode single-record invocation
  with a near-copy that had drifted into a strict subset: no scope resolution (so a binding narrowed to
  one record ran `Validate` against every record of the entity) and no provenance (so a whole-record
  parameter was logged raw, ignoring the binding's `LogValue` rows). The override is deleted; the class
  inherits, which is what keeps both facts true for `Validate` permanently rather than until the copies
  drift again.

  **The `RunEntityAction` null contract.** `null` means the action did not run — the binding is scoped
  and this record falls outside it. `HandleEntityActions` guarded for it; the GraphQL resolver did not,
  so an out-of-scope binding surfaced to clients as a server error. The signature now says so and the
  resolver reports it as the ordinary outcome it is.

### Patch Changes

- 8288711: Fix process-wide server cache corruption, and make the cache structurally unable to be
  corrupted by consumers.

  **Take this bump urgently if you run MJAPI.** `ResolverBase` mapped GraphQL transport field
  names onto the data provider's own result rows, which the server cache holds _by reference_.
  Preparing one GraphQL response therefore rewrote `__mj_CreatedAt` to the wire alias
  `_mj__CreatedAt` **inside the live cache**, and every later read served the corrupted shape —
  failing in `BaseEntity.SetMany` with `Field _mj__CreatedAt does not exist on <Entity>`. The
  cache is process-wide, so a single response poisoned every subsequent request across all
  workers. Fixed by mapping onto copies.

  Fixing it at the reader alone left the whole class of bug open — nothing in the type system or
  the API surface said "this array is shared, do not mutate," and the exposure runs in both
  directions (a cache _hit_ returns the stored array; a cache _miss_ stores the array it is about
  to return). So the cache now defends itself:
  - **`ILocalStorageProvider` gains an optional `readonly SharesReferences?: boolean`**, declaring
    whether a provider hands back live references (the in-memory providers) or serialized copies
    (IndexedDB, localStorage, Redis, MMKV). **Fully backward compatible**: existing implementations
    keep compiling, and omitting the property is not an opt-out — `LocalCacheManager` measures any
    provider that does not declare one (store a sentinel, read it back, compare identity), so a
    provider written before this contract still gets the correct protection instead of silently
    losing it to a falsy default.
  - **`LocalCacheManager` deep-freezes row data at write time** — rows, their nested values, and
    the array itself — but only when the provider shares references. Mutations then throw a
    `TypeError` at the offending line instead of silently corrupting shared state, and cache
    **hits cost nothing extra** (the freeze is a one-time per-write cost). Applied at both write
    funnels: `SetRunViewResult` / `SetRunQueryResult` and `storeCachedResults`, the in-place
    slot-maintenance path that bypasses the first. The freeze lands immediately after the only
    gate that can decline a write (the synchronous oversized-entry check) and **before** the
    awaited eviction steps — callers do not always await these methods, so any yield point
    before the freeze is a window in which shared rows are handed out still mutable. Browser
    clients are untouched (IndexedDB / localStorage serialize), but **Node-side clients — the
    CLI, MetadataSync, and anything else on an in-memory provider — do get the freeze**, so
    "client behavior is unchanged" holds only for the browser. The freeze decision also follows
    the provider across `SetStorageProvider`: MJAPI initializes on the in-memory provider during
    engine loading and swaps to Redis afterward, two providers with opposite semantics in one
    process. The deep-freeze skips **binary payloads**
    (`Buffer`/TypedArray/`ArrayBuffer`, e.g. `varbinary` columns — `Object.freeze` throws on
    non-empty views by spec), freezes parent-first so cycles terminate, and a freeze failure of
    any kind degrades to a logged, unfrozen store — it can never fail a `RunView`/`RunQuery`.
  - **Dataset cache slots get their own key namespace.** `GetDatasetByName` keyed its
    write-through cache with the same fingerprint builder ordinary reads use, passing only
    `{ EntityName, ExtraFilter }` — and every shipped dataset item has a NULL `WhereClause`, so a
    dataset item and a plain unfiltered `RunView` of the same entity produced an IDENTICAL key and
    silently shared one slot. That leaked the `MJ_Metadata` scaffolding exemption below to ordinary
    callers of `MJ: Entities` / `MJ: Entity Fields` (the most-read entities in the process, served
    unfrozen), and in the other direction let an ordinary read repopulate an evicted slot FROZEN so
    the next metadata refresh threw. `GenerateRunViewFingerprint` now takes an optional dataset
    segment, appended only when supplied — ordinary reads keep their exact pre-existing key, so no
    existing cache entry is invalidated.
  - **`CacheWriteOptions.ProviderInternalScaffolding`** exempts slots whose only consumer is the
    provider that wrote them — scoped to the **`MJ_Metadata` dataset only** at its single write
    site. Metadata bootstrap needs this: the provider's own assembly (`PostProcessEntityMetadata`,
    plus `GetAllMetadata`'s Applications assembly) hydrates its object graph by mutating those
    rows in place. Every **other** dataset's cached rows are frozen shared state like any RunView
    result, because `GetDatasetByName` serves them to arbitrary consumers (`BaseEngine.Load` hands
    the live arrays to every engine subclass). The flag is persisted and carried forward through
    slot maintenance so a later save cannot re-freeze the slot.

  Pre-existing consumer bugs surfaced by the freeze and fixed:
  - **`BaseEntity.Get()` wrote to its own source row.** The raw-mode fast path keeps the caller's
    row by reference and `Get()` wrote back into it to memoize a converted `Date` or an rtrimmed
    fixed-width string — so on a cache-served row, _reading_ a `datetime` or `CHAR(n)` field threw.
    This broke AI cost calculation on `MJ: AI Model Costs.Currency`. `Get()` now memoizes into a
    per-instance side table and never writes to the row at all. Gating the write on a once-sampled
    `Object.isFrozen` was not sufficient: the freeze is asynchronous relative to the consumer (cache
    writes are not always awaited), so the sample could be stale by the first read and the write
    still threw. Keeping the memo off the row makes freeze timing irrelevant AND restores the
    optimization for frozen rows, which the isFrozen-guard version had given up.
  - **`ResolverBase.MapFieldNamesToCodeNames` renamed fields on its argument.** Callers pass rows
    straight from `findBy`/`RunView` — the cache's own objects — so with the freeze in place
    `UserByEmail`, `UserByID`, `UserByEmployeeID` and every CodeGen-generated single-record resolver
    over a cached entity threw `Cannot add property _mj__CreatedAt, object is not extensible`
    (reproduced live against a running MJAPI). Before the freeze it did something quieter and worse:
    it rewrote the cached row's keys. It now returns a copy, which fixes every call site at once;
    `ArrayMapFieldNamesToCodeNames` likewise returns a new array of new objects.
  - **`GenericDatabaseProvider.serveFromServerCache` and the smart-cache legs** duplicated
    `CachedRunViewResult` as four inline structural types, which had already caused one silent
    field drop; they now share the canonical type.
  - **The singular server RunView path silently dropped a `PostRunView` hook's returned
    replacement result** (`PostRunView` reassigned a local; `RunView` returned the pre-hook
    reference), while the client and batch paths honored it. The freeze un-masked this: with
    in-place row mutation now throwing, no signature-conformant result-modifying hook worked on
    that path at all. `PostRunView` now copies a hook-supplied replacement onto the result object
    it was handed, so the change reaches the caller — its `Promise<void>` signature is unchanged,
    so external subclasses that override it keep compiling. Hook docs (`PostRunViewHook`,
    `BaseServerMiddleware.PostRunView`) now state that rows may be frozen shared cache state:
    modify by mapping onto copies (`results.Results = results.Results.map(r => ({ ...r, ... }))`)
    or return a new result — never mutate rows in place.
  - **Cache-served reads skipped the `PostRunView` hook chain entirely.** `PostRunView` is the
    OUTPUT half of the data-hook enforcement seam (masking / audit) and hooks receive
    `contextUser`, so masking is per-user while a cache slot is shared — there is no correct way
    to apply it once at write time for a reader who has not arrived yet. Three of the four server
    paths already ran the chain (miss, mixed batch, client smart-cache); the singular cache hit and
    the all-cached batch returned early, so masking depended on whether a _sibling_ view in the same
    batch happened to miss. This looked correct before only by accident: the cache write precedes
    the hooks, so an in-place masking hook wrote through into the cached rows — which both made
    later hits appear masked and baked one user's masking decision into a shared slot. Both hit
    paths now run the chain against the per-hit result wrapper, so a hook's replacement reaches the
    caller and can never write back into the cache. The zero-hook path (the default — no shipped
    middleware overrides `PostRunView`) costs ~80ns, down from ~2.4µs: `GetDataHooks` now memoizes
    the resolved global object store, whose `GetGlobalObjectStore()` probe throws and catches a
    `ReferenceError` on every call under Node (~1.4µs), and the hit paths check for registered hooks
    before awaiting the chain.

  The cache result types stay ordinary mutable arrays, documented as shared-and-frozen: the runtime
  freeze is the enforcement, and a `readonly` marker would have broken existing downstream readers
  without adding protection. **This release contains no breaking changes** — every public signature
  it touches is additive or unchanged.

  Consumer-facing contract, documented in `guides/CACHING_AND_PUBSUB_GUIDE.md`: **treat rows from
  `RunView`/`RunViews`/`RunQuery` as read-only** unless you produced them. Copy before mutating —
  `rows.map(r => ({ ...r }))`, `[...rows].sort(...)`. Narrow-`Fields` requests and
  `ResultType: 'entity_object'` results are unaffected (both get per-caller objects).

- e26c866: Fix keyset (`AfterKey`) pagination returning duplicate rows and silently skipping others.

  A keyset walk was ordered inconsistently across its own pages. Page 1 has no cursor yet, so `usingKeyset` is false and the query fell through to the plain row-limited path — which emitted `SELECT TOP N …` with **no `ORDER BY` at all**, letting the engine return an arbitrary N rows. Page 2 onward then forced `ORDER BY <pk>` plus the seek predicate `<pk> > @afterKey`. Because the two orderings disagreed, rows from page 1 were re-returned on page 2, and rows the arbitrary first page happened to include could be skipped by the walk entirely.

  The fix gives every row-limited query the determinism that OFFSET pagination already had: when `MaxRows` (or the entity's `UserViewMaxRows`) limits the result and the caller supplied no `OrderBy`, the query now orders by the primary key. `TOP N` / `LIMIT N` without an `ORDER BY` is undefined by definition, so this is a general correctness fix rather than a keyset-specific patch — and it makes page 1 of a keyset walk agree with every page after it, since both order by the same PK.

  Verified against real data: a four-page keyset walk over a 32-row universe previously duplicated 4 of the 8 rows on page 2; it now returns all 32 rows exactly once, with none missed. This is the defect behind the long-standing `IT25 - View Execution (client-first)` / `view-execution.V10` integration failure.

  **Behavior note**: this changes _which_ N rows an unordered `MaxRows` query returns. That set was previously undefined and could vary between runs, so no correct caller can have depended on it — but callers that were incidentally observing storage order will now see primary-key order. It also introduces a sort for entities whose primary key is not the clustered index.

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

- Updated dependencies [255d506]
- Updated dependencies [59def38]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/aiengine@6.1.0-edge.2
  - @memberjunction/encryption@6.1.0-edge.2
  - @memberjunction/queue@6.1.0-edge.2
  - @memberjunction/query-processor@6.1.0-edge.2
  - @memberjunction/geo-core@6.1.0-edge.2
  - @memberjunction/ai-vectors-memory@6.1.0-edge.2
  - @memberjunction/sql-dialect@6.1.0-edge.2
  - @memberjunction/sql-parser@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: Add **entity companions** and **composite graph saves** to `BaseEntity`, and replace the two transaction mechanisms that were blind to each other with one provider-arbitrated primitive.

  ### Composites

  A parent and its related records can now load, validate and persist as one unit, from one call, on both tiers. Declare a collection on a shared (client + server) entity subclass:

  ```typescript
  public readonly Lines = this.DeclareRelatedRecords<OrderLineEntity>({
      Name: 'Lines',
      RelatedEntity: 'MJ_BizApps_Orders: Order Lines',
      RelatedEntityJoinField: 'OrderHeaderID',
      OrderBy: 'LineNumber ASC',
      Load: 'explicit',                            // 'explicit' | 'immediate' | 'lazy' | 'never'
      OnRemove: 'delete',                          // 'delete' | 'orphan' | 'refuse'
      Sequence: { Field: 'LineNumber', From: 1 },
  });
  ```

  On the server the graph executes locally inside one transaction; from the browser the whole unit of work is routed to the server via the new `MJ.SaveEntityGraph` remote operation, which rebuilds the records as their server-side subclasses and runs the _same_ executor. One cascade implementation, two placements — and **zero changes to any generated GraphQL type**. Every node is persisted through its own `Save()`/`Delete()`, so Record Changes, entity actions, validation, `PreSave` hooks, per-record events and cache invalidation all fire normally; the root additionally raises `graph_save_started` / `graph_save`.

  The option shape mirrors `EntityRelationship` metadata (`RelatedEntity`, `RelatedEntityJoinField`) so the same declaration can be code-generated later — see the schema change below.

  New public API: `EntityCompanion`, `RelatedRecordCollection<T>`, `EntitySavePlan`, `EntityTransactionScope`, `RunInEntityTransaction()`, `SaveEntityGraphOperation`, `LoadRelatedRecordsBatched()`, and on `BaseEntity` — `DeclareRelatedRecords()`, `RegisterCompanion()`, `GetCompanion()`, `Companions`, `HasCompanions`, `SerializeCompanions()`, `DeserializeCompanions()`. `RunViewParams` gains `IncludeRelatedRecords` for batched loading (1+K queries instead of N+1).

  ### Schema

  Adds nullable `EntityRelationship.RelatedRecordCollection` (JSONType `IRelatedRecordCollectionConfig`) — the policy half of a `DeclareRelatedRecords(...)` declaration, so CodeGen can eventually emit these instead of every application hand-writing them. `RelatedEntity` / `RelatedEntityJoinField` are read from the row's existing columns and deliberately not duplicated in the JSON. NULL — every existing row — means "not a declared collection", i.e. exactly current behaviour. CodeGen emission is a follow-up; nothing reads the column yet.

  ### Transaction unification

  `DatabaseProviderBase` gains `BeginEntityTransaction()` / `SupportsEntityTransactions`, delegating to the existing depth-counted `BeginTransaction()` — so it starts a physical transaction _or joins one already in flight_ as a savepoint. Participants never ask who else is in a transaction. IS-A chains now use it.

  This fixes a torn-write defect: `BeginISATransaction()` opened a brand-new physical transaction on the pool with **no depth awareness**, while `BeginTransaction()` (used by every hand-written application cascade) is depth-counted. An IS-A entity saved inside an application transaction therefore wrote into two independent transactions; rolling one back left the other committed, with no error raised.

  ### 🚨 BREAKING

  Removed outright rather than deprecated, since 6.x LTS has not shipped:
  - `IMetadataProvider.BeginISATransaction` / `CommitISATransaction` / `RollbackISATransaction`, and their `SQLServerDataProvider` implementations. **Migration:** use `BeginEntityTransaction()`, or `RunInEntityTransaction(provider, work)` which handles commit/rollback for you.
  - `BaseEntity.ProviderTransaction` and `BaseEntity.PropagateTransactionToParents()`. Nothing set them after the unification, and the provider reads that consumed them were already dead: every `ExecuteSQL` call without an explicit `connectionSource` picks up the provider's ambient transaction, which is what the unified scope opens. **Migration:** none needed for code that goes through `Save()`/`Delete()`; code that hand-routed a record onto a specific transaction handle should open a scope instead.

  ### Behaviour changes for adopters

  No effect on entities without companions:
  - `Dirty` now rolls up companions. A clean parent with new children previously reported `Dirty === false`, took the not-dirty early return, and silently persisted nothing while reporting success.
  - Companion validation runs regardless of `DefaultSkipAsyncValidation`. That flag governs an entity's own async rules; applying it to cross-child invariants silently disabled them — which is how `OrderEntityServer.ValidateAsync` became dead code on every save.

  Additive and opt-in otherwise — single-record saves take the identical code path they did before.

  See `guides/TRANSACTIONS_AND_BATCHING_GUIDE.md` for when to use provider transactions vs Transaction Groups vs entity graphs.

- 394d276: Phase 7 of the unified workflow DAG engine program (plan: PR #3456) — Track D, the trigger layer. Everything here closes a gap where something _claimed_ to work and did not.

  **Entity-change triggers only bind where an agent can safely run.** A `WorkflowSpec` trigger passed its `invocationType` straight through, and `Validate` / `BeforeCreate` / `BeforeUpdate` / `BeforeDelete` are real invocation names — so a workflow could bind an unbounded agent run _inside_ a user's save, in the held transaction, with the power to abort it. Validation now refuses anything but the `After*` forms, and the shorthand an author writes (`Update`) resolves to `AfterUpdate` rather than drifting from the name the platform actually fires. That drift was live: the contract documented `Create | Update | Delete`, none of which the platform matches, so the first trigger ever saved through it failed to resolve.

  **Trigger scope stopped being decorative.** `scopeEntityName` / `scopeRecordID` were declared, documented, accepted by validation — and then referenced nowhere in reconciliation. A workflow the author scoped to one record fired on _every_ record of the entity while the UI showed it as scoped. They now reconcile onto the binding's own `ScopeEntityID` / `ScopeRecordID`, which the engine's scope resolver already honored. `filter` is **refused** rather than accepted-and-ignored: narrowing by predicate needs the before/after values of a change, a contract that does not exist yet, and a workflow runs an agent — over-firing costs real money. Accepting it later is additive; the reverse would break specs already published against it.

  **An entity may bind the same action more than once (`UQ_EntityAction_ActionID_EntityID` dropped).** The v5.37.x junction sweep added that constraint under a stated scope of _"pure junction tables — two foreign-key columns plus ID/Sequence/timestamps, with no other meaningful data columns."_ `EntityAction` never met it: even then it carried `Status`, `Sequence` and `LoggingMode` and owned three child collections. Three months later #3408 added `ScopeEntityID`/`ScopeRecordID` so a binding could attach to "this Deal Type" — a feature the constraint makes unusable, since one binding per (entity, action) means one scope, so "every Deal" and "this Deal Type" cannot coexist. It also forced a single param set, filter set and scope to be shared across _every_ event an action responds to, making "on create run agent X, on update run agent Y" unexpressible. `V202608080100__v6.1.x__Drop_EntityAction_Uniqueness` removes it with no replacement; a narrower index would still refuse two unscoped bindings differing only by invocation type. Nothing in the runtime assumed uniqueness — every accessor already returns a collection and `HandleEntityActions` already iterates — so this is schema-only. Each workflow now owns its own binding, matched on the agent it dispatches to plus its scope; reusing a shared row would have rewritten `AgentID` and silently repointed one workflow's trigger at another's agent.

  **A self-trigger guard, because enrich-and-write-back is the normal shape.** "When a ticket changes, summarize it and store the summary" saves the ticket, which re-fires the action, forever. `EntityActionDispatchGuard` keys every automatic dispatch by `(entity action, entity, record)` and tracks origin through the async call tree with `AsyncLocalStorage`, so re-entry is detected however deep inside an agent run the write-back happens — no call site threads anything. Re-entry is **suppressed**, not deferred: queuing it would turn an infinite loop into an infinite sequence. A merely _overlapping_ save is a different problem with the same key, so it **coalesces** — latest wins, one pending rerun, and a burst of ten saves collapses to two runs instead of ten. Only after-hooks are guarded; `Validate` and `Before*` participate in the save and must neither be skipped nor deferred. Work that has detached from the async context (a durable task graph, a queued job) declares its origin explicitly through the new `EntitySaveOptions.OriginatingEntityActionIDs`.

  **Scheduled-job notifications actually send.** `NotificationManager` logged `"Would send notification to user …"` while `NotificationEngine` sat one package away. It now delivers for real, and composes the two people who have a say: the job's `NotifyViaEmail` / `NotifyViaInApp` toggles are a **ceiling**, the recipient's preferences decide within it. Neither existing knob expressed that — `forceDeliveryChannels` would let a job override a recipient's opt-out, and omitting the toggles would let a type default fire a channel the job never asked for. `SendNotificationParams.allowedDeliveryChannels` is the new primitive; it can only subtract, which is what makes it safe to expose.

  **"Execute Scheduled Job Now" runs the job.** It used to insert a `Status='Running'` run row and report success. Nothing consumed those rows — the poller selects jobs by _schedule_, never by pending run record — so the action left a row that said Running forever and ran nothing. It now executes through `SchedulingEngine`, and a failed job is a failed action rather than a successful insert. `Wait=false` starts it without blocking.

  **The dispatcher has somewhere to deliver.** `StartTaskGraphDispatcher` constructed it with no continuation deliverer at all, so a finished graph logged its outcome, marked itself delivered, and said nothing to the conversation that asked for it. `TaskGraphContinuationDeliverer` posts the roll-up with per-step detail. `Reinvoke` stays unimplemented on purpose: a safe one needs the new agent run to remember it was a continuation at depth N so `MAX_REINVOKE_DEPTH` can stop the chain, and nothing durable records that — a cap that never trips is worse than degrading to a message.

  **IT71 grows to 16 checks.** TG14 drives the save-to-binding round trip that Phase 6 owed; TG15 pins that a scoped trigger actually narrows; TG16 pins that two workflows on one entity keep separate bindings pointing at their own agents, and that re-saving finds its own row rather than adding a third. TG14 caught a second real bug on its first run — the invocation-type mismatch above — and TG16 is what surfaced the unique constraint.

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
  - @memberjunction/actions@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/aiengine@6.1.0-edge.1
  - @memberjunction/ai-vectors-memory@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/encryption@6.1.0-edge.1
  - @memberjunction/queue@6.1.0-edge.1
  - @memberjunction/query-processor@6.1.0-edge.1
  - @memberjunction/geo-core@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/sql-dialect@6.1.0-edge.1
  - @memberjunction/sql-parser@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- 841e6ea: Harden several SQL text-building paths that substituted values into query strings without parameterization or escaping.

  **`@memberjunction/server`** — `ReportResolver.CreateReportFromConversationDetailID` built its `WHERE` clause via direct string interpolation of the `ConversationDetailID` argument. It now binds the value through `mssql`'s parameterized `request.input(...)` as a `UniqueIdentifier`, consistent with the parameterization pattern already used elsewhere in the package, and gets GUID-format validation as a side effect.

  **`@memberjunction/generic-database-provider`** — `GenericDatabaseProvider.CheckRecordRLS` built its primary-key `WHERE` clause without escaping embedded quotes in the key value, unlike the sibling `Load()` path a few lines above, which already escapes. The RLS-check path now mirrors `Load()`'s escaping so a primary key value containing a quote can't alter the query's structure.

  **`@memberjunction/core`** — `RowLevelSecurityFilterInfo.MarkupFilterText` did two things that could weaken a row-level security filter: it let `undefined` user-property values through as the literal string `"undefined"`, and it never escaped quotes in substituted values. Both are fixed — `undefined` now falls through to the existing unresolved-token handling (same as `null` and object-typed values already did), and substituted values now have embedded single quotes doubled.

  Behavior note for deployments with existing role-based RLS filters: equality-style filters (`Col = '{{UserX}}'`) are unaffected. Filters written in negation form (`<>`, `NOT IN`, `NOT LIKE`) against a user property that can be `undefined` previously matched more rows than intended (a permissive gap) and will now correctly match fewer — reviewed as: users may see fewer rows than before the upgrade, which is the deliberate direction of this fix, not a new restriction to work around.

  **`@memberjunction/ng-react`** — `RuntimeUtilities.provider` was initialized directly from the global `Metadata.Provider` at class-field scope. The value was always overwritten before use by `buildUtilities()`'s existing `provider ?? Metadata.Provider` fallback, so this is a no-behavior-change cleanup that stops the class body from touching the global provider directly.

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [1100077]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/aiengine@6.1.0-edge.0
  - @memberjunction/encryption@6.1.0-edge.0
  - @memberjunction/queue@6.1.0-edge.0
  - @memberjunction/query-processor@6.1.0-edge.0
  - @memberjunction/geo-core@6.1.0-edge.0
  - @memberjunction/ai-vectors-memory@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/sql-dialect@6.1.0-edge.0
  - @memberjunction/sql-parser@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/aiengine@6.0.0
  - @memberjunction/ai-vectors-memory@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/encryption@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/queue@6.0.0
  - @memberjunction/query-processor@6.0.0
  - @memberjunction/geo-core@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/sql-dialect@6.0.0
  - @memberjunction/sql-parser@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-vectors-memory@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/encryption@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/queue@5.51.0
  - @memberjunction/query-processor@5.51.0
  - @memberjunction/geo-core@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0
  - @memberjunction/sql-parser@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/encryption@5.50.0
  - @memberjunction/queue@5.50.0
  - @memberjunction/query-processor@5.50.0
  - @memberjunction/geo-core@5.50.0
  - @memberjunction/ai-vectors-memory@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0
  - @memberjunction/sql-parser@5.50.0

## 5.49.0

### Patch Changes

- 4c441dd: Close out every open cache-audit defect (B39–B44) plus the reachable differential throw found in adversarial round 3.
  - **B40** — `CacheLocal` + `Aggregates` returned no aggregates at all, even on a cold miss. Three independent drops in one pipe: the client's cache-check input map omitted `Aggregates` from the request, the resolver's coreParams map omitted them again, and the engine's `stale` reply dropped the computed results. All three now forward; the client parses values back to native types. `client-cache` is 13/13 and now registered in the deterministic gate.
  - **B39** — a `ViewID`-only `RunView` failed for _every_ caller (including the view's owner): the internal `MJ: User Views` lookup ran without a context user, and a miss fell through to `undefined` ("Entity undefined not found in metadata"). The user is now threaded through `EntityStatusCheck` → `GetEntityNameFromRunViewParams`, and a genuine miss throws an error naming the view and the cause.
  - **B41** — the differential-merge decline path now performs a **real full fetch** (CacheLocal stripped + BypassCache, so re-entry into the smart-cache transport is structurally impossible) instead of throwing away the caller's whole batch; with that fallback in place, the `hasNarrowingSegment` guard is restored on `ApplyDifferentialUpdate`.
  - **B42** — `OrderBy` (fingerprint segment [2]) joins the maintenance classifier: an in-place upsert appends out of order, so ordered slots invalidate on save (delete still removes in place — removal preserves relative order).
  - **B43** — the RunQuery TTL cache-hit now checks `UserCanRun` before serving; the fingerprint carries no user segment, so user A's warmed slot was served to user B with no permission check. Deny or unresolvable metadata falls through to normal, authorized execution.
  - **B44** — an every-field `Fields` list (the `entity_object` widening) now normalizes to `f:*` in the client fingerprint **only**, restoring in-place maintenance for the client's most common slot shape without touching what is fetched.

  Also: the round-3 finding that the "unreachable" differential throw was in fact reachable (aggregate slots and defensive `MaxRows` caps both failed live) is fixed at the server seam — `RunViewsWithCacheCheck` no longer offers a differential for subset/aggregate-shaped params, falling back to the same full-refresh path its own validation already uses.

- 6d0ec83: Run registered PreRunView AND PostRunView data hooks on the `RunViewsWithCacheCheck` path (engaged by `CacheLocal` RunViews and directly invokable by clients over GraphQL). It previously executed via `buildWhereClauseForCacheCheck` / `InternalRunView` without applying either hook, silently skipping BOTH halves of the enforcement seam: **PreRunView** (input scoping filters middleware injects into `ExtraFilter`) and **PostRunView** (output data masking / audit of the returned rows). PreRunView now runs once per item before the cache-currency check and every execution leg; PostRunView runs once per row-bearing item at the outbound boundary — after projection, per request, never baked into the shared cache — so rows returned via any leg (fresh query, server-cache serve, or differential) get the same masking the hooked non-cached path applies. `current` items carry no rows (the client keeps its cache, masked when an earlier response populated it). RLS, applied deeper in the provider, was never affected. Both `RunPreRunViewHooks` and `RunPostRunViewHooks` are made `protected` on `ProviderBase` for this sibling pipeline. `RunQueriesWithCacheCheck` is deliberately untouched — there is no `PreRunQuery`/`PostRunQuery` hook seam.
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [6c910ef]
- Updated dependencies [1a15bd2]
- Updated dependencies [85575cf]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/sql-parser@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/ai-vectors-memory@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/encryption@5.49.0
  - @memberjunction/queue@5.49.0
  - @memberjunction/query-processor@5.49.0
  - @memberjunction/geo-core@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Patch Changes

- 09e1b4b: Fix Apply to my Form (resolve spec code, handle Pending overrides, improve # typeahead), auto-add app schemas to excludeSchemas on OpenApp install/upgrade, surface RenderedSQL through RunQueryResult and TestQuerySQL, strip ORDER BY before outer-wrapping unparseable SQL in MaxRows, fix lazy-config loader variable name collisions in codegen manifest, and add read-only provider support and missing SQL function keywords in PostgreSQL provider
- Updated dependencies [09e1b4b]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-vectors-memory@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/encryption@5.48.0
  - @memberjunction/queue@5.48.0
  - @memberjunction/query-processor@5.48.0
  - @memberjunction/geo-core@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0
  - @memberjunction/sql-parser@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-vectors-memory@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/encryption@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/queue@5.47.0
  - @memberjunction/query-processor@5.47.0
  - @memberjunction/geo-core@5.47.0
  - @memberjunction/sql-parser@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-vectors-memory@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/encryption@5.46.0
  - @memberjunction/queue@5.46.0
  - @memberjunction/query-processor@5.46.0
  - @memberjunction/geo-core@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0
  - @memberjunction/sql-parser@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/aiengine@5.45.1
- @memberjunction/queue@5.45.1
- @memberjunction/ai-vectors-memory@5.45.1
- @memberjunction/actions-base@5.45.1
- @memberjunction/actions@5.45.1
- @memberjunction/encryption@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
- @memberjunction/global@5.45.1
- @memberjunction/query-processor@5.45.1
- @memberjunction/sql-dialect@5.45.1
- @memberjunction/sql-parser@5.45.1
- @memberjunction/geo-core@5.45.1

## 5.45.0

### Minor Changes

- f4f11fa: External Data Sources — read MJ entities and queries directly from remote systems (Snowflake, MongoDB, PostgreSQL) without replicating their data into the MJ database.

  An Entity (or Query) that carries an `ExternalDataSourceID` is proxied live to a remote system through a pluggable driver, then returned through MJ's standard typed `RunView` / `RunQuery` / `Load` APIs. Behavior is fully additive: any entity/query with a null `ExternalDataSourceID` is unchanged and never touches the new code path.
  - **`@memberjunction/core`**: new abstract `ExternalDataSourceReadRouter` — the dependency-inversion seam (`RunViewExternal` / `RunQueryExternal` / `GetCacheTTLSeconds`) that lets foundational providers reach the EDS engine via `MJGlobal.ClassFactory` without any compile-time dependency on driver SDKs or the credential subsystem. `EntityInfo` gains `ExternalDataSourceID` / `ExternalObjectName`. `LocalCacheManager.SetRunViewResult` gains an optional `ttlMs` (with read-time expiry) so external reads can be time-bounded like RunQuery already is.
  - **`@memberjunction/core-entities`**: `ReadOnlyExternalBaseEntity` — `BaseEntity` subclass whose `Save`/`Delete` reject (populating `LatestResult`); MJ is never the system of record for external data.
  - **`@memberjunction/external-data-sources`**: the server-only engine — `ExternalDataSourceReadRouterImpl` (registered for the ClassFactory), `BaseExternalDataSourceDriver` contract, and `ExternalDataSourceRouter` (per-source driver + connection-pool cache, credential resolution). `BaseExternalDataSourceDriver` now provides `withConnectionRetry` — on an auth/credential failure it evicts the cached connection (forcing a fresh credential resolve) and retries the read once, self-healing rotated/expired credentials without a process restart; each driver implements `invalidateConnection`.
  - **Drivers** — `@memberjunction/external-data-source-postgres`, `…-snowflake` (PAT auth; `snowflake-sdk` as an optional peer loaded by dynamic import to avoid AWS-SDK version skew), `…-mongodb` (SQL-`WHERE`→Mongo filter translation, document-sampling introspection). Each wraps its read operations in the auth-retry self-heal and closes the evicted connection on the failure path.
  - **`@memberjunction/generic-database-provider`**: external dispatch for `RunView`, `RunQuery`, and single-record `Load` — guarded by an `ExternalDataSourceID` null check so MJ-DB entities are untouched. Browser/Explorer reads flow through the same provider path, so they route externally transparently. External `RunQuery` results are checked against the query's declared `QueryField` metadata (case-insensitive); when a remote object's columns have drifted, a warning is logged naming the missing field(s) while the rows are still returned (non-fatal, per the plan). External reads (both `RunView` and `RunQuery`) are cached with a TTL sourced from the data source's `DefaultCacheTTLSeconds` — external data can't be event-invalidated, so it's time-bounded instead (mitigating per-query cost on warehouses); external `RunView` writes without a TTL are refused to prevent stale-forever entries. External reads also **refuse rather than silently bypass** Row-Level Security — if RLS would filter a user's rows the read is rejected with a clear error (RLS can't be enforced on a remote system; users exempt from RLS pass through), and the external single-record `Load` primary-key filter single-quote-escapes values to block SQL injection. Unsupported external RunView params (AfterKey/keyset pagination, Aggregates, a non-empty UserSearchString) now hard-fail with a clear error instead of being silently dropped — a dropped AfterKey would otherwise return the same page on every call (an infinite loop in deep-pagination jobs). External read results now run through the same row post-processing MJ-DB reads get (field decryption + datetime normalization), so an Encrypt-flagged external field no longer surfaces as ciphertext.
  - **`@memberjunction/codegen-lib`**: external-backed entities now generate to extend `ReadOnlyExternalBaseEntity` (explicit custom subclasses still take precedence), and CodeGen skips all SQL-object generation (sprocs/views/permissions/FK-indexes) for them since no MJ table exists. GraphQL Create/Update/Delete mutation resolvers are still generated (gated only by `Allow*API`, like any entity) — they route through `entity.Save()`/`.Delete()`, which `ReadOnlyExternalBaseEntity` rejects before any sproc is reached, so an attempted write **fails loudly** with the read-only reason rather than silently lacking a resolver. (No sproc is generated for these entities, but none is ever called.)

  Additional hardening: the Postgres driver now **verifies TLS server certificates by default** (`sslRejectUnauthorized`, opt-out only for knowingly-accepted self-signed dev endpoints) instead of silently accepting any certificate; an unbounded external `RunView` (no `MaxRows`) is capped to the entity's `UserViewMaxRows` or a 1000-row default so a single read can't pull an entire remote table; caller-supplied `ExtraFilter` / `OrderBy` clauses are screened for forbidden SQL keywords before reaching the driver (the same screen the MJ-DB path applies); and a saved **UserView** over an external entity now has its stored `WhereClause` / `OrderByClause` folded into the remote read (previously the external dispatch returned before they were applied, so a view silently returned unfiltered, unordered rows).

  Dispatch-completeness fixes (an audit found read paths that bypassed external routing): CodeGen's PostgreSQL phased executor now skips external entities (it previously regenerated view/CRUD DDL and would `CREATE VIEW` against a non-existent base table); datasets fail loud per-item for external-backed entities rather than querying a non-existent MJ base view; `RunViewsWithCacheCheck` routes external entities to the standard external-dispatch path instead of issuing MJ-DB `COUNT/MAX` validation SQL; and external saved queries skip the outer `RunQuery` `CacheLocal` layer so only the TTL-correct `runExternalQueryWithCache` caches them. Two further validation tightenings: a saved view's merged `WhereClause`/`OrderByClause` is now re-screened for forbidden SQL keywords before reaching the driver, and non-quoted (numeric/boolean) primary-key values in the external `Load` filter are type-checked to block unquoted injection. Read-only is also enforced at the **provider layer** — `DatabaseProviderBase.Save`/`Delete` refuse any external-data-source entity regardless of its generated base class (a backstop for the edge case where an explicit custom subclass replaces `ReadOnlyExternalBaseEntity`). And the SQL drivers are **secure-by-default on transport**: Postgres/MongoDB refuse a plaintext connection to a non-local host unless TLS is enabled or `allowInsecureTransport: true` is explicitly set (local hosts stay exempt for dev).

  The starter `ExternalDataSourceType` catalog now seeds **PostgreSQL, Snowflake, and MongoDB** (all `Active` — the shipped drivers), and a developer guide ships at `guides/EXTERNAL_DATA_SOURCES_GUIDE.md`.

  Two new metadata tables (`ExternalDataSource`, `ExternalDataSourceType`) and additive `Entity` / `Query` columns ship in migration `v5.42`. Validated live end-to-end against real Snowflake and MongoDB. SQL Server as an external source is a deliberate fast-follow. Comprehensive unit tests across the engine, drivers, and CodeGen, plus CI-runnable Postgres/MongoDB driver integration suites.

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-vectors-memory@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/encryption@5.45.0
  - @memberjunction/queue@5.45.0
  - @memberjunction/query-processor@5.45.0
  - @memberjunction/geo-core@5.45.0
  - @memberjunction/sql-dialect@5.45.0
  - @memberjunction/sql-parser@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai-vectors-memory@5.44.0
  - @memberjunction/queue@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/encryption@5.44.0
  - @memberjunction/query-processor@5.44.0
  - @memberjunction/geo-core@5.44.0
  - @memberjunction/sql-dialect@5.44.0
  - @memberjunction/sql-parser@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/ai-vectors-memory@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/encryption@5.43.0
  - @memberjunction/queue@5.43.0
  - @memberjunction/query-processor@5.43.0
  - @memberjunction/geo-core@5.43.0
  - @memberjunction/sql-parser@5.43.0

## 5.42.0

### Minor Changes

- 9b9b484: Field active-status enforcement relocation, plus the "Meet" app rename, quieter operational logging, and a telemetry suppression refinement.

  **Field active-status enforcement (`@memberjunction/core`, `@memberjunction/generic-database-provider`)**
  - Deprecated-field warnings and disabled-field exceptions are now enforced at the field-access boundary genuine code flows through — `BaseEntity.Get()`, `Set()`, and `SetMany()` (what the generated strongly-typed accessors call) — instead of on the low-level `EntityField.Value` accessor. This flips a leaky blocklist (assert on every `.Value` touch, then suppress at each internal call site) into a precise allowlist, and fixes false deprecation warnings emitted on every load/save of a record that merely _contains_ a deprecated column (e.g. `"MJ: AI Agent Runs".AgentState`) even when no code uses it.
  - New memoized `EntityInfo.HasInactiveFields` fast-path gate: entities whose fields are all `Active` (the vast majority) pay only a single cached boolean check in the hot read/write paths.
  - `EntityField.ActiveStatusAssertions` is retained as a `@deprecated` no-op for backward compatibility; the six now-redundant internal suppression toggles were removed. Warning caller strings are now accurate (`BaseEntity.Get`/`Set`) instead of the misleading `"EntityField.Value setter"`.

  **Telemetry (`@memberjunction/core`)**
  - Suppress "load this into a dedicated engine cache" telemetry suggestions for entities that have explicitly opted out of caching (`EntityInfo.AllowCaching = false`), reusing the existing flag as the single source of truth.

  **Quieter operational logging (`@memberjunction/scheduling-engine`, `@memberjunction/ai-agents`, `@memberjunction/server`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`)**
  - Scheduled-job no-op runs (e.g. the Agent Memory Manager finding no new activity) now collapse to the engine's `Starting`/`Completed` heartbeat; the per-agent and memory-manager internal traces are verbose-only.
  - Cleaner server startup logging: transient boot spinner, true total timing, less redundant output, and the `CustomColumnPromoter` registration log demoted to verbose-only.

  **"Meet" app + local LiveKit dev (`@memberjunction/ng-explorer-core`, `@memberjunction/livekit-room-server`, `@memberjunction/auth-providers`, `@memberjunction/server`)**
  - Renamed the Realtime app to "Meet", with the Live Room now defaulting to the Realtime co-agent instead of starting with no agent, plus a local LiveKit dev server and supporting docs.

### Patch Changes

- Updated dependencies [9b9b484]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/core@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/ai-vectors-memory@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/encryption@5.42.0
  - @memberjunction/queue@5.42.0
  - @memberjunction/query-processor@5.42.0
  - @memberjunction/geo-core@5.42.0
  - @memberjunction/sql-dialect@5.42.0
  - @memberjunction/sql-parser@5.42.0

## 5.41.0

### Minor Changes

- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- 8c8b658: Realtime UX wave 2 — the progressive-disclosure console (pure-audio-first overlay with the breathing hero orb, disclosure levels 0–4 ratcheted per-user via UserInfoEngine, gear density escape hatch, unified app-bar, fused composer dock; content never flips the console open — the one auto-reveal is a channel's first agent activity, finished artifacts arrive as glowing unfocused tabs, Activity tab pinned last); audio-reactive call visuals (BaseRealtimeClient GetAudioActivity capability — per-direction RMS + 9-bin spectrum metered on all four drivers via a shared RealtimePcmPlayback master-gain tap / WebRTC stream analysers — driving the hero + app-bar orbs and a true-spectrum EQ through a zero-CD rAF loop, with turn-state fallback). Whiteboard: OneNote-style PAGES (v2 JSON with tolerant v1 migration, AddPage/SwitchPage/RenamePage agent tools, page strip with inline rename + right-click Rename/Delete/New-page context menus, agent-authored page garnish), multi-select (marquee, shift-click, single-undo group drag/delete), hold-to-zoom, multi-page HTML/SVG export, shared active-page note on all item tools, UUIDsEqual compliance. ElevenLabs: tool-schema sanitizer (non-string enums + leaf descriptions, fingerprint-stable) and the absorbed-tool-result voice nudge. Conversations: shared auto-naming helper + race-free realtime naming lifecycle on SessionStarted$, slide-panel splitter rework, angular-split dependency removed. Plus integration-test script groundwork (server/client/runquery cache suites) and cache-layer fixes carried on this branch.
- Updated dependencies [8fd6f59]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/ai-vectors-memory@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/encryption@5.41.0
  - @memberjunction/queue@5.41.0
  - @memberjunction/query-processor@5.41.0
  - @memberjunction/geo-core@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0
  - @memberjunction/sql-parser@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/aiengine@5.40.2
- @memberjunction/ai-vectors-memory@5.40.2
- @memberjunction/actions-base@5.40.2
- @memberjunction/actions@5.40.2
- @memberjunction/encryption@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/global@5.40.2
- @memberjunction/queue@5.40.2
- @memberjunction/query-processor@5.40.2
- @memberjunction/sql-dialect@5.40.2
- @memberjunction/sql-parser@5.40.2
- @memberjunction/geo-core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-vectors-memory@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/encryption@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/queue@5.40.1
  - @memberjunction/query-processor@5.40.1
  - @memberjunction/geo-core@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1
  - @memberjunction/sql-parser@5.40.1

## 5.40.0

### Minor Changes

- 43e6c0f: MJ-issued magic-link sessions for external, app-scoped users: passwordless, single-use (or multi-use) invite links that sign external users into MJExplorer confined to one application and a per-link role. MJ issues and validates its own RS256 session tokens (published via JWKS, accepted by the standard auth-provider path), so there's no external IdP dependency or per-user IdP cost. Invite scope (app, role, expiry, max uses) is configured per link, with support for per-invite app/role, resource-scoped RLS sharing, and anonymous sessions — a shared Anonymous principal whose scope rides per-session JWT claims rather than DB roles, so concurrent anonymous visitors can't accrete privileges.

  Also includes two framework changes made along the way:
  - **RunView server-cache RLS fix:** the cache fingerprint now incorporates the per-user Row-Level-Security where-clause, so an RLS-scoped read can no longer be served an unscoped cached result. No-op for users without an RLS filter (byte-identical fingerprint), so normal caching is untouched.
  - **BaseEngine degrades gracefully under restricted roles:** a config load that fails because the current user lacks Read permission is now treated as a permanent condition — the property loads empty and the engine is marked loaded — instead of looping on "not marking as loaded", which previously hung the MJExplorer shell for least-privilege users (e.g. magic-link guests). Only genuinely transient failures (network, server restart) keep retrying.

### Patch Changes

- 804f9f6: Security audit fixes: parameterize SQL queries in GraphQL resolvers to prevent injection, validate entity read permissions on query execution, centralize permission logic in UserCanRun with recursive dependency checks, and fix UUID/multi-provider compliance violations.
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-vectors-memory@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/encryption@5.40.0
  - @memberjunction/queue@5.40.0
  - @memberjunction/query-processor@5.40.0
  - @memberjunction/geo-core@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/sql-parser@5.40.0

## 5.39.0

### Patch Changes

- eaee99f: fix: re-throw connection errors from RunView/RunQuery instead of swallowing into Success=false

  Preserve mssql ConnectionError type through executeSQLCore so GenericDatabaseProvider can structurally detect infrastructure failures (DB unreachable, pool closed) and re-throw them from InternalRunView and InternalRunQuery. Previously these were silently converted to { Success: false }, making it impossible for callers to distinguish "database is down" from "query returned no results."

- 2d1b4e1: Use `UUIDsEqual()` instead of `===` for the AIModel ID comparison in `searchEntitiesSemanticPass`, fixing the repo-wide UUID-comparison compliance check.
- Updated dependencies [26761b8]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [3c53858]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [a2aecc7]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/ai-vectors-memory@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/encryption@5.39.0
  - @memberjunction/queue@5.39.0
  - @memberjunction/query-processor@5.39.0
  - @memberjunction/geo-core@5.39.0
  - @memberjunction/sql-dialect@5.39.0
  - @memberjunction/sql-parser@5.39.0

## 5.38.0

### Patch Changes

- 6a3ac36: Fix AllowUpdateAPI clearing when EntityField transitions to virtual, use subqueries for organic key INSERTs for portable SQL, prevent permanent engine failure when MJAPI is temporarily unavailable, and centralize RLS exemption check in GetUserRowLevelSecurityWhereClause
- 3d739a3: refactor(sql-parser): instance-based parser with dialect adapters, parse-preprocessing, instance-based count SQL, and a render-pipeline write-statement guard
  - **`SQLParser` is now instance-based** (`new SQLParser(sql, dialect)`). AST inspection/mutation (`IsValid`, `StatementKind`, `HasWriteStatement`, `OuterCap`, `SetOuterCap`, `ClearOuterCap`, `ClearOrderBy`, `ToSQL`) and extraction (`ExtractCTEs`, `ExtractTableRefs`, `ExtractColumnRefs`, `ExtractSelectColumns`) are instance members; pure string/token utilities (`ParseSQL`, `SqlifyAST`, `StripComments`, `Tokenize`, `Analyze`, `HasUnwrappableTrailingClause`, `HasStackedStatements`, the MJ-template helpers, …) remain static.
  - **Dialect-neutral row caps via an internal `ASTDialectAdapter`** (keyed by `ParserDialect`). The exported `SQLOuterCap` (with its `kind: 'top' | 'limit'`) is replaced by `RowCapInfo` with an explicit `form: 'numeric' | 'percent' | 'opaque'` discriminant. The `isSQLServerDialect()` quote-probe and the `dialect.PlatformKey === 'sqlserver'` branch in the row-cap path are gone (`outerWrap` now uses `dialect.LimitClause()`).
  - **Parse-preprocessing fallback** in the constructor: on a direct-parse failure it aliases bracket-quoted identifiers with parser-defeating characters (`[Active People]`, `[my-cte]`) and splits a trailing `OPTION (...)` clause, then restores both on `ToSQL`. This lets Skip-style CTE queries and `OPTION` queries reach the precise AST row-cap path (`TOP N` / `LIMIT N`) instead of the OFFSET/FETCH or outer-wrap fallback.
  - **Instance-based count SQL**: `QueryPagingEngine`'s count builder is unified onto the instance API (`ExtractCTEs` + `ClearOuterCap` + `ClearOrderBy` + `ToSQL`), removing the last `as unknown as Record<string, unknown>` cast and raw AST field pokes from the engine. The count now strips the outer cap on **both** dialects, so a paged query's `COUNT(*)` reflects the full set — fixing a PostgreSQL inconsistency where an explicit `LIMIT` previously yielded a capped count (SQL Server already stripped `TOP`).
  - **Render-pipeline safety guard** (`RenderPipeline.Run`): a rendered query must be a single read statement, enforced by two complementary checks. (1) `SQLParser.HasWriteStatement` (AST) rejects a write _type_ anywhere — DML (INSERT/UPDATE/DELETE/MERGE/REPLACE), DDL (DROP/CREATE/ALTER/TRUNCATE/RENAME), or EXEC/CALL/GRANT/REVOKE/USE — catching single writes and parseable stacked writes (`SELECT 1; DROP TABLE x`). (2) `SQLParser.HasStackedStatements` (token scan) rejects any internal statement-separating `;`, catching stacked payloads that don't parse (`SELECT 1; EXEC xp_cmdshell '…'`, `SELECT 1; WAITFOR DELAY '…'`) — the class an AST scan misses because the whole string fails to parse. Both are precise: the `REPLACE()` string function and parenthesized SELECTs pass, and a single trailing `;` is fine; only genuine multi-statement inputs (including `SET` / `DECLARE` prefixes) are rejected. (The broad dangerous-keyword scan stays on the ad-hoc execution path, where input is untrusted free text.)
  - **`SQLExpressionValidator`**: `FOR` is now allowed in `full_query` context so `FOR JSON` / `FOR XML` queries aren't wrongly rejected (`FOR UPDATE` remains blocked via the independent `UPDATE` keyword).

  No behavior change for already-valid read queries; preprocessing only widens AST coverage, the count fix only affects paged queries that carried an explicit cap, and the guard only rejects writes/stacked statements. All consumers (`queryPagingEngine`, `queryCompositionEngine`, `query-extraction`, `manage-metadata`, `structuralParser`) migrated to the instance API.

- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/sql-parser@5.38.0
  - @memberjunction/query-processor@5.38.0
  - @memberjunction/queue@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/encryption@5.38.0
  - @memberjunction/geo-core@5.38.0

## 5.37.0

### Patch Changes

- f5531e0: Refactor the SQL render pipeline's row-cap path to be AST-based. Add `SQLParser.StripComments`, a token-aware comment stripper that preserves string literals and quoted identifiers (including SQL Server brackets) and handles nested block comments. Replace the regex-based `applyMaxRows` in `RenderPipeline` with `QueryPagingEngine.WrapWithMaxRows`, which injects `TOP`/`LIMIT` via the AST and falls back to OFFSET/FETCH for parser-unsupported CTE shapes. Throw on `MaxRows + Paging` conflicts instead of silently overriding. Route `AdhocQueryResolver` through `RenderPipeline.Run` so composition macros, templates, and row capping run consistently with saved queries.
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/sql-parser@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/encryption@5.37.0
  - @memberjunction/queue@5.37.0
  - @memberjunction/query-processor@5.37.0
  - @memberjunction/geo-core@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/encryption@5.36.0
  - @memberjunction/queue@5.36.0
  - @memberjunction/geo-core@5.36.0
  - @memberjunction/query-processor@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0
  - @memberjunction/sql-parser@5.36.0

## 5.35.0

### Patch Changes

- 6f083dd: Rewrite `RenderPipeline.applyMaxRows` to inject the row cap (`TOP N` for SQL Server, `LIMIT N` for PostgreSQL) via an AST rewrite instead of a string-anchored regex. CTE queries (`WITH … SELECT …`) and queries whose CTE definitions contain their own `TOP N` now correctly receive the outer cap on the outermost SELECT. Queries that already specify an outermost `TOP` / `LIMIT` are left untouched, and shapes the parser can't represent at the top level (UNION/INTERSECT/EXCEPT, vendor-specific syntax, sqlify round-trip failures) fall back to a `SELECT TOP N * FROM (<original>) AS _capped` wrap.
- aedd4dc: Bubble save SQL composition up to GenericDatabaseProvider as a single orchestrator; SQL Server and Postgres providers now contribute four dialect hooks instead of duplicating the generator. Fixes a PG UPDATE bug where PK wasn't tail appended
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [7332992]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/geo-core@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/encryption@5.35.0
  - @memberjunction/queue@5.35.0
  - @memberjunction/query-processor@5.35.0
  - @memberjunction/sql-dialect@5.35.0
  - @memberjunction/sql-parser@5.35.0

## 5.34.1

### Patch Changes

- 3a35358: Surface engine load health in System Diagnostics with per-property success/failure status and error messages, add recovery telemetry to ApplicationManager, cache architecture fixes including schema hash staleness detection, empty result timestamp handling, and timestamp precision tolerance
- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/encryption@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/queue@5.34.1
  - @memberjunction/query-processor@5.34.1
  - @memberjunction/geo-core@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1
  - @memberjunction/sql-parser@5.34.1

## 5.34.0

### Minor Changes

- cfffb6d: Add keyset (seek) pagination to `RunView` via the new `RunViewParams.AfterKey: CompositeKey` field. Iterating large entities (background jobs, scheduled actions, bulk processing) now stays O(log N) per page regardless of depth — `StartRow`-based OFFSET pagination is unchanged and remains the right choice for UI grids.

  **Framework changes**
  - New `RunViewParams.AfterKey: CompositeKey` accepted by all RunView entry points (TS, GraphQL, REST flows that go through RunView).
  - New exported error class `AfterKeyNotSupportedError` (with `Reason` codes `CompositePK | UnsupportedPKType | IncompatibleOrderBy | StartRowConflict | AfterKeyShape`).
  - New exported helper `IsKeysetPaginationOrderableType(sqlType)` and constant `KEYSET_PAGINATION_ORDERABLE_PK_TYPES`.
  - Keyset queries bypass server cache (read + write) automatically — they're inherently single-use so caching is pure overhead.
  - v1 constraint: single-column PK only. Composite-PK entities throw `AfterKeyNotSupportedError` with `Reason: 'CompositePK'`.

  **Migrated callers (now use keyset by default when entity has a single-column PK)**
  - `ScheduledGeocodingAction` (`processMissingForEntity`) — falls back to OFFSET on composite-PK entities.
  - `VectorBase.PageRecordsByEntityID` + `EntityVectorSyncer.startDataPaging` — auto-promotes to keyset when possible. New helper `VectorBase.CanUseKeysetPagination()`. New optional `PageRecordsParams.AfterKey`.

  **Metadata**
  - `Geocoding Maintenance` scheduled job cron updated to weekly (Saturdays 2 AM UTC); description reworded to not hard-code a cadence. Administrators can adjust the `CronExpression` as needed.

  **Documentation**
  - New guide: `guides/KEYSET_PAGINATION_GUIDE.md`.
  - `CLAUDE.md` performance section updated.

  **Out of scope for v1**
  - `ExternalChangeDetection.ChangeDetector` uses `RunQuery` (saved queries with arbitrary SQL), which the framework can't safely rewrite. Stays on OFFSET; tracked as a follow-up.

  **Backwards compatibility**
  - Fully additive. Existing callers that don't pass `AfterKey` are unaffected.

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/encryption@5.34.0
  - @memberjunction/query-processor@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sql-parser@5.34.0
  - @memberjunction/geo-core@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/queue@5.34.0

## 5.33.0

### Minor Changes

- 7e4957d: Universal search performance + correctness fix: honor `EntityField.UserSearchPredicateAPI`, escape LIKE metacharacters, add resilience layer, and stop CodeGen from re-introducing invalid search flags.

  **Why:** `LIKE '%term%'` was the only SQL the data provider ever generated for non-FTX entities, regardless of the configured predicate. CodeGen has been populating `UserSearchPredicateAPI` (Exact / BeginsWith / EndsWith / Contains) for months, but the runtime was discarding it. Combined with primary keys, non-text columns, and `nvarchar(MAX)` columns being auto-flagged as searchable, every keystroke against the global search box produced unindexed scans across tables of arbitrary size.

  **`@memberjunction/generic-database-provider`** — `GenericDatabaseProvider.createViewUserSearchSQL` now:
  - Honors `UserSearchPredicateAPI`: `Exact` emits `= N'term'` (index-seekable), `BeginsWith` emits `LIKE N'term%' ESCAPE '\'` (index-seekable), `EndsWith` emits `LIKE N'%term' ESCAPE '\'`, and the default `Contains` emits `LIKE N'%term%' ESCAPE '\'`. `UserSearchParamFormatAPI` still wins when set.
  - Escapes LIKE metacharacters (`%`, `_`, `[`, `]`, `\`) in user input with `ESCAPE '\'`. Previously a query of `50%` was treated as a wildcard.
  - Skips fields that aren't sensible text-search targets (non-text types; unbounded text on non-FTX entities) so an OR'd OR-predicate isn't built around an implicit per-row CONVERT.
  - Emits `N''` Unicode literals throughout to avoid collation surprises.

  **`@memberjunction/core`** — adds `EntityFieldInfo.UserSearchPredicateAPI: string` so consumers see the value the runtime now honors. Default `'Contains'`.

  **`@memberjunction/search-engine`** — Resilience layer:
  - `EntitySearchProvider`, `FullTextSearchProvider`, and `SearchEngine.Search` reject queries shorter than 3 characters early — these always fan out to full-database scans across every searchable entity.
  - `EntitySearchProvider` wraps each per-entity RunView in a 5-second hard timeout. A slow entity no longer holds up the whole fan-out; the other entities' results still land for the user. The underlying SQL keeps running on the server until it finishes (Request cancellation is a follow-up).
  - `SearchEngine.Search` has an in-process LRU result cache keyed by `(userID, query, MaxResults, MinScore, Filters)` with a 30s TTL and 500-entry cap. Preview-mode searches skip the cache. New `ClearResultCache()` admin/test hook.

  **`@memberjunction/codegen-lib`** — CodeGen guardrails so the metadata stays clean:
  - `applySearchableFieldUpdates` now refuses to set `IncludeInUserSearchAPI = 1` on primary keys, non-text columns, or unbounded text columns whose parent entity has `FullTextSearchEnabled = 0`. The LLM can still propose them; CodeGen drops the proposal silently.
  - `applyEntitySearchConfig` refuses to flip `AllowUserSearchAPI` from `0` to `1` on entities whose names match log/audit/run-history patterns (`*Logs`, `*Audit*`, `*Record Changes`, `*Runs`, `*Run Steps/Messages/History`, `*Execution Logs`). It still allows the LLM to _disable_ search on any entity.

  **Migrations (run via Flyway in the same release):**
  - `migrations/v5/V202605041250__v5.33.x__Search_Hygiene_For_Mj_Schema_And_Field_Types.sql` — disables `AllowUserSearchAPI` on 40 `__mj` log / audit / run-history / snapshot entities (Record Changes, Audit Logs, AI Agent + Prompt Runs, Company Integration Runs/Details/API Logs, Error Logs, Action Execution Logs, Test/Workflow/Recommendation/Scheduled/Duplicate Runs, User View Runs/Details, Report Snapshots, Archive Runs/Details, etc.) and clears `IncludeInUserSearchAPI` on PKs, non-text columns, and non-FTX unbounded text columns system-wide. Freezes the corresponding `AutoUpdate*` flags so CodeGen doesn't re-promote any of these silently.
  - `migrations/v5/V202605041300__v5.33.x__EntityField_UserSearchPredicateAPI_Check_Constraint.sql` — adds a trusted CHECK constraint enforcing the four documented values. Defensively normalizes any out-of-band rows to `'Contains'` first.

  **Behavior change to call out:** any caller that previously relied on `%` or `_` in a `UserSearchString` being interpreted as a SQL wildcard will now match those characters literally. There were no such known callers in the MJ ecosystem; this aligns the runtime with the documented contract.

- b0329f6: PG: JSON-arg CRUD sprocs for wide entities + Bug 5 four-pass fix + codegen lookup fixes (#2552)

### Patch Changes

- 74b0be0: Tolerate non-ISO `maxUpdatedAt` values in the smart cache check so a malformed timestamp degrades to a cache miss instead of throwing `Invalid time value`. Also expand the MJAPI GraphQL operation log so nested variables render as truncated JSON instead of Node's `[Object]` placeholders.
- f94ebd6: Fix silent NVARCHAR(4000) truncation in `_escapeFlywaySyntaxInStrings` that corrupted component Specifications with many `${…}` template-literal expressions on Flyway apply. Interleave `CAST(N'' AS NVARCHAR(MAX))` between every split so the concat chain inherits NVARCHAR(MAX) precedence and the full literal value survives.
- 7add405: Lift Flyway placeholder escaping from `SqlLogger` into the `SQLDialect` abstraction. Each dialect now declares its own `EscapeFlywayStringInterpolation` form (SQL Server interleaves a `CAST(N'' AS NVARCHAR(MAX))` to defeat the NVARCHAR(4000) concat cap; PostgreSQL uses a plain `||` split since TEXT has no length cap), so the shared `SqlLoggingSessionImpl` can be used safely across providers without hard-coding T-SQL syntax.
- fad046c: Repair createViewUserSearchSQL.test.ts so its assertions actually run. The test factory was setting EntityInfo's getter-only properties (FirstPrimaryKey, Fields) via Object.assign, which threw TypeError before any assertion executed. Switched to seeding the private \_Fields backing store with a synthetic primary-key field so both getters resolve naturally, and corrected each assertion's parenthesization to match the SUT's actual (defensive, pre-existing) per-field paren wrap.
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [7add405]
  - @memberjunction/core@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/encryption@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/queue@5.33.0
  - @memberjunction/query-processor@5.33.0
  - @memberjunction/geo-core@5.33.0
  - @memberjunction/sql-parser@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/geo-core@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/encryption@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/queue@5.32.0
  - @memberjunction/query-processor@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-dialect@5.32.0
  - @memberjunction/sql-parser@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/encryption@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/queue@5.31.0
  - @memberjunction/query-processor@5.31.0
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sql-parser@5.31.0
  - @memberjunction/geo-core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/aiengine@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/encryption@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/queue@5.30.1
- @memberjunction/query-processor@5.30.1
- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sql-parser@5.30.1
- @memberjunction/geo-core@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/encryption@5.30.0
  - @memberjunction/queue@5.30.0
  - @memberjunction/geo-core@5.30.0
  - @memberjunction/query-processor@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-dialect@5.30.0
  - @memberjunction/sql-parser@5.30.0

## 5.29.0

### Patch Changes

- e02e24e: Query rendering pipeline redesign: fix Bug D (Nunjucks expression inside SQL string literal breaks ORDER BY detection), consolidate duplicated ORDER BY logic into shared analyzer, add RenderPipeline entry point with diagnostic tracing, introduce structural parser and symbol table for composition IR, and integrate SQL dialect objects throughout the parser removing all hardcoded dialect switch statements. SQL comments are now stripped before template evaluation instead of escaped. Production callers (RunQuery, TestQuerySQL) delegate to RenderPipeline. 65+ new tests including recursive CTEs, PostgreSQL dialect variants, and comment-stripping coverage.

  Query dashboard and form UI improvements: replace flat category dropdowns with hierarchical tree dropdowns, default new query category to active folder context, add per-folder create buttons, expose Reusable/CacheEnabled/AuditQueryRuns fields in entity form Details panel, add saving indicator with spinner overlay, fix sub-entity delete by reloading fresh entity copies, and fix tree dropdown not showing pre-selected text for branch-only configurations. Fix extraction pipeline not cleaning up stale Query Fields and Query Entities when extraction produces no results, with 9 regression tests.

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/sql-parser@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/encryption@5.29.0
  - @memberjunction/queue@5.29.0
  - @memberjunction/query-processor@5.29.0
  - @memberjunction/geo-core@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/encryption@5.28.0
  - @memberjunction/queue@5.28.0
  - @memberjunction/query-processor@5.28.0
  - @memberjunction/geo-core@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-dialect@5.28.0
  - @memberjunction/sql-parser@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/encryption@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/queue@5.27.1
  - @memberjunction/query-processor@5.27.1
  - @memberjunction/geo-core@5.27.1
  - @memberjunction/sql-dialect@5.27.1
  - @memberjunction/sql-parser@5.27.1

## 5.27.0

### Patch Changes

- 4357090: Repair three query composition pipeline regressions surfaced by Skip-Brain, clear test feedback dialog state when switching conversations, strip tag IDs from taxonomy context injected into LLM prompts, exclude in-progress runs from last-run-date lookups, and replace direct UUID equality checks with `UUIDsEqual()` in the AI analytics dashboards to comply with the cross-platform UUID compliance test.
- Updated dependencies [4357090]
  - @memberjunction/sql-parser@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/encryption@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/queue@5.27.0
  - @memberjunction/query-processor@5.27.0
  - @memberjunction/sql-dialect@5.27.0
  - @memberjunction/geo-core@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/encryption@5.26.0
  - @memberjunction/queue@5.26.0
  - @memberjunction/geo-core@5.26.0
  - @memberjunction/query-processor@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-dialect@5.26.0
  - @memberjunction/sql-parser@5.26.0

## 5.25.0

### Patch Changes

- fc8cd52: Autotagging pipeline with run tracking, retry, and tag merge/delete; taxonomy server-side SQL aggregates; vector sync credential engine integration; search resolver and organic key support; unit test fixes across geo-core, ai-vector-sync, MJServer, and UUID compliance.
- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/geo-core@5.25.0
  - @memberjunction/sql-parser@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/encryption@5.25.0
  - @memberjunction/queue@5.25.0
  - @memberjunction/query-processor@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-dialect@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/encryption@5.24.0
  - @memberjunction/queue@5.24.0
  - @memberjunction/query-processor@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-dialect@5.24.0
  - @memberjunction/sql-parser@5.24.0

## 5.23.0

### Patch Changes

- 247df16: Fix server-side RunView cache write asymmetry that caused repeated DB queries during metadata sync, add deterministic Nunjucks template parameter extraction via AST, support comma-delimited multi-value fields in validation, and redesign QueryPagingEngine to append paging directly instead of wrapping in CTEs (fixing ORDER BY on non-projected columns and apostrophe-in-comments bugs).
- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/encryption@5.23.0
  - @memberjunction/queue@5.23.0
  - @memberjunction/query-processor@5.23.0
  - @memberjunction/sql-dialect@5.23.0
  - @memberjunction/sql-parser@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/sql-parser@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/encryption@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/queue@5.22.0
  - @memberjunction/query-processor@5.22.0
  - @memberjunction/sql-dialect@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [72fc93b]
  - @memberjunction/core@5.21.0
  - @memberjunction/query-processor@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/encryption@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/queue@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-dialect@5.21.0
  - @memberjunction/sql-parser@5.21.0

## 5.20.0

### Patch Changes

- cc954e1: fix: prevent NVARCHAR truncation when escaping Flyway placeholders in long string literals
- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/encryption@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/queue@5.20.0
  - @memberjunction/query-processor@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-dialect@5.20.0
  - @memberjunction/sql-parser@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/aiengine@5.19.0
- @memberjunction/actions-base@5.19.0
- @memberjunction/actions@5.19.0
- @memberjunction/encryption@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/queue@5.19.0
- @memberjunction/query-processor@5.19.0
- @memberjunction/sql-dialect@5.19.0
- @memberjunction/sql-parser@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [931740a]
  - @memberjunction/sql-parser@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/queue@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/encryption@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/query-processor@5.18.0
  - @memberjunction/sql-dialect@5.18.0

## 5.17.0

### Patch Changes

- 4b6fd2a: Add composable query passthrough parameter bubbling, deterministic field type resolution from dependency queries and entity metadata, MJLexer-based template variable manipulation, and refactor MJQueryEntityServer into a 5-stage extraction pipeline
- Updated dependencies [4b6fd2a]
- Updated dependencies [9881045]
  - @memberjunction/sql-parser@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/encryption@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/queue@5.17.0
  - @memberjunction/query-processor@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-dialect@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/encryption@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/queue@5.16.0
  - @memberjunction/query-processor@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/sql-dialect@5.16.0
  - @memberjunction/sql-parser@5.16.0

## 5.15.0

### Patch Changes

- 5e85b29: Fix nested WITH syntax error by hoisting inner CTEs from dependency queries, and disable External Change Detection scheduled job to prevent OOM crash-restart cycles
- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/sql-parser@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/encryption@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/queue@5.15.0
  - @memberjunction/query-processor@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/sql-dialect@5.15.0

## 5.14.0

### Patch Changes

- 69b5af4: Add TestQuerySQL resolver and client method for query execution testing, refactor CreateQueryResolver into QuerySystemUserResolver composing CodeGen-generated MJQuery\_ types, add lightweight query catalog for collision detection, unit tests for transitive template composition and ORDER BY stripping, and updated class registration manifests
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/query-processor@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/encryption@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/queue@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/sql-dialect@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/encryption@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/queue@5.13.0
  - @memberjunction/query-processor@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/encryption@5.12.0
  - @memberjunction/queue@5.12.0
  - @memberjunction/query-processor@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Minor Changes

- a4c3c81: migration/metadata

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/query-processor@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/encryption@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/queue@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/aiengine@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/encryption@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/queue@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/encryption@5.10.0
  - @memberjunction/queue@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Minor Changes

- 194ddf2: Add Redis-backed ILocalStorageProvider with cross-server cache invalidation via pub/sub

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/encryption@5.9.0
  - @memberjunction/queue@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/encryption@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/queue@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/queue@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/encryption@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/encryption@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/queue@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/encryption@5.5.0
  - @memberjunction/queue@5.5.0
