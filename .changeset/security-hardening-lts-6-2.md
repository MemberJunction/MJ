---
"@memberjunction/a2aserver": patch
"@memberjunction/action-runtime-host": patch
"@memberjunction/actions": patch
"@memberjunction/actions-base": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/api-keys": patch
"@memberjunction/cli": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/communication-gmail": patch
"@memberjunction/communication-ms-graph": patch
"@memberjunction/communication-types": patch
"@memberjunction/core": patch
"@memberjunction/core-actions": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/credentials": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/encryption": patch
"@memberjunction/entity-documents": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/installer": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/query-gen": patch
"@memberjunction/query-processor": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/search-engine": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/standards": patch
"@memberjunction/task-graph": patch
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
---

Backport core security hardening controls to `lts/6.2` across template rendering, action and scheduled-job authorization, write-time entity security, API key scope evaluation, transport and query limits, multi-tenant write hooks, error redaction, diagnostic redaction, inbound email authentication headers, and pinned Nunjucks dependency resolution:

- **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) and compile guard on `{% AIPrompt %}` tags while charging host AI usage budgets; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts (such as agent/voice prompts) to render for widget guests and non-template-reader users; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
- **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions (supporting `RunNestedAction` for fixed server-declared helper actions, approved stored Runtime actions' explicit `allowedActions`, schema-declared child-to-parent wrappers, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; **upgrade note — scheduled jobs:** scheduled jobs now execute as their `OwnerUserID` rather than the scheduler's own user (a job whose owner is inactive will now fail, and one whose owner has fewer permissions may fail); NULL-owner shipped scheduled jobs are backfilled to the system user on startup (even when `scheduledJobs.systemUserEmail` names a custom user), activating an ownerless job as an Owner auto-assigns the caller, clearing `OwnerUserID` to `null` on an already-owned Active job is refused, changing a job's schedule (`CronExpression`/`Timezone`) recalculates `NextRunAt`, and scheduler ticks / task-graph passes run as fresh action roots (`RunAsActionRoot` / `RunAsServerWork`); support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
- **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution (`RefuseWebSocketExecute`) and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (admins require a valid tenant header for tenant-scoped entities when multi-tenancy is enabled, while unscoped shared core entities remain readable and writable without a tenant context); guard `IntegrationDiscoveryResolver` mutations (using `Provider.VerifyRecordRLS` for Update/Delete RLS) and `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` via `RequireAdministrativeAccess` (**upgrade note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while allowing Owners to revoke deactivated users' keys; **upgrade note — Owner-only core configuration entities:** only an Owner may now create, change, or delete artifact types, MCP servers (with system-user bookkeeping for `LastSyncAt`), action filters, entity action parameters, and authentication providers; enforce entity-permission-backed non-`UI` template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
- **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting deduplicated server-side warnings via `WithoutDiagnosticCapture`; redact raw database driver errors and unmarked application resolver errors (`"The operation failed."`) across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/conflict/`REMOTE_BROWSER_REFUSED`/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification (`Run Ad-hoc Query`); keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true`), treat local-dev tokens as verified internal identities, keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); **upgrade note — inbound wake triggers:** `RouteInboundUtilityMailboxWake` now requires `senderAuthVerified: true` (any BizApp or custom caller invoking it must pass this flag or messages will be refused); add `usage` and client-scoped read-limit (`limits.resourceGuards`) settings with token/model-price-based daily AI usage reservations defaulting to `$10` per user per day (`usage.DailyCostUsd`) across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags (exempting system-key callers consistently), multi-channel recipient policy and daily caps defaulting to `100` recipients per user per day (`usage.DailyRecipients`) on `send-single-message` (with a standalone default policy for CLI hosts and server-side warning logs naming the user ID, recipient count, and refusal reason without recipient addresses), and client-request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) with `ServerOperationScopeManager.RunWithUnboundedRead` for trusted server scans (`BaseEngine`, Predictive Studio) and full-refresh fallback for differential cache overflow (documented under "Usage and read limits" in the MJServer README); gate the CodeGen database pool behind Runtime Schema Update enablement; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities.
