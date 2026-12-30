---
"@memberjunction/a2aserver": patch
"@memberjunction/actions": patch
"@memberjunction/actions-base": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-vector-dupe": patch
"@memberjunction/ai-vector-sync": patch
"@memberjunction/api-keys": patch
"@memberjunction/cli": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/communication-engine": patch
"@memberjunction/communication-gmail": patch
"@memberjunction/communication-ms-graph": patch
"@memberjunction/communication-types": patch
"@memberjunction/core": patch
"@memberjunction/core-actions": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/credentials": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/encryption": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/installer": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/notifications": patch
"@memberjunction/postgresql-dataprovider": patch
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
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
---

Backport core security hardening controls across MemberJunction runtime, server, template, action, and client packages:

- **Template engine, document parsing & preloading:** Restrict compiler-internal loop identifiers, async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions; propagate explicit render principals across server template callers and filter active template content prior to selection; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source with per-parse slot deduplication; project `AgentDataPreloader` rows as plain objects per acting user while preserving query `MaxRows`; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
- **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions; enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; backfill NULL-owner shipped scheduled jobs to the system user on startup with re-entrancy protection in `StartPolling` while refusing ownerless or inactive-owner execution and non-Owner hijacking of other users' jobs; resolve each user routine's active owner prior to target dispatch; support alias-aware API key scope evaluation (`ID` and `Name`) while preserving deny and exclude precedence.
- **Transport boundaries, multi-tenancy & administrative resolvers:** Enforce subscription-only execution and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates; guard all `IntegrationDiscoveryResolver` write mutations and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations; prevent non-Owner API key forging, scope escalation, or reactivation and support exact `ResourcePattern` in `GraphQLEncryptionClient` and the API key creation dialog; add `Owner`-only server guards on core configuration entities and template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
- **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and diagnostic payloads while emitting operator-only server diagnostics; redact raw database driver errors across GraphQL, REST, MCP, and A2A while preserving client-safe validation and conflict extensions; default `requireVerifiedEmail` to `true` (failing closed when missing); capture inbound sender authentication evidence in Gmail and MS Graph communication providers; enforce daily AI usage budgets across `ExecuteSimplePrompt`, `EmbedText`, and `RunAIPrompt`, recipient policy/daily caps on `send-single-message`, deployment `limits` config registration, and request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`); gate the CodeGen database pool behind Runtime Schema Update enablement; remove implicit `UI` read grants on newly generated entities in `CodeGenLib` and default configs.
