---
"@memberjunction/a2aserver": patch
"@memberjunction/actions": patch
"@memberjunction/actions-content-autotag": patch
"@memberjunction/ai-agents": patch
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
"@memberjunction/installer": patch
"@memberjunction/messaging-adapters": patch
"@memberjunction/ng-react": patch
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
"@memberjunction/standards": patch
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ai-prompts": patch
---

Harden template compilation, action authorization, transport boundaries, entity write policies, and runtime resource limits across MJ core packages:

- **Template engine & preloading:** Restrict compiler-internal loop identifiers, async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source; project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
- **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions; enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; backfill NULL-owner shipped scheduled jobs to the system user on startup while refusing ownerless execution and non-Owner hijacking of other users' jobs; support alias-aware API key scope evaluation (`ID` and `Name`).
- **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates; guard all four `IntegrationDiscoveryResolver` mutations and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations; prevent non-Owner API key forging, scope escalation, or reactivation; add `Owner`-only server guards on core configuration entities and template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
- **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting structured server-side diagnostics via `WithoutDiagnosticCapture`; redact raw database driver errors across GraphQL, REST, MCP, and A2A while preserving client-safe validation and conflict extensions; default `requireVerifiedEmail` to `true` (failing closed when missing); require verified-sender authentication evidence on inbound email wake triggers; default `<mj-react-component>` to sandboxed opaque-origin iframe execution; enforce daily AI usage budgets across `ExecuteSimplePrompt`, `EmbedText`, and `RunAIPrompt`, recipient policy/daily caps on `send-single-message`, and request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`); gate the CodeGen database pool behind Runtime Schema Update enablement and verify read-only/ad-hoc pools independently; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities; add a reusable multi-principal live verification harness (`scripts/security/live-security-verification.mjs`).
