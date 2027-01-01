---
"@memberjunction/a2aserver": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/api-keys": patch
"@memberjunction/cli": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/component-registry-server": patch
"@memberjunction/config": patch
"@memberjunction/core": patch
"@memberjunction/core-actions": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/excel-addin-server": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/inbox-server": patch
"@memberjunction/installer": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/nunjucks-sandbox": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/query-gen": patch
"@memberjunction/query-processor": patch
"@memberjunction/record-cloning": patch
"@memberjunction/record-digests-engine": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/search-engine": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/task-graph": patch
"@memberjunction/templates": patch
"@memberjunction/web-search-engine": patch
---

Sign-in, authorization and server default updates:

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
