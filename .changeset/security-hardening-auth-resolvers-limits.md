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

Harden sign-in identity, credential minting, resolvers, remote operations, read/rate limits, strict boolean config parsing, and Nunjucks sandboxing:

- Refuse built-in System and Anonymous principals across OIDC Bearer JWTs, `userEmailMap`, user API keys (`mj_sk_*`), Magic Link named invites, MCP OAuth/Bearer (including fail-closed `handleRefreshTokenGrant`), and A2A server auth (with `UserCache` role hydration).
- Default `userHandling.requireVerifiedEmail: true` on new installs (`MJInstaller` and `distribution.config.cjs`), emit startup warnings when disabled on existing hosts, and document Entra ID `email` + `xms_edov` claim setup.
- Enforce server mint stamps on `MJ: API Keys` and new `MJMagicLinkInviteEntityServer` (blocking forged direct creates, foreign updates/deletes, immutable column changes, reactivation, and expiry extension).
- Enforce `Read`/`Update`/ownership checks in `RunAIPromptResolver`, `@RefuseImpersonationSessions` on `TestQuerySQLResolver`, access checks on `ComponentRegistryExtendedResolver`, `BaseView`/RLS/permission enforcement on `GetRecordDependencies` and `MergeRecords`, and `Authorize` guards across 15+ `BaseRemotableOperation` implementations.
- Refine `ReadLimits` (`MaxViewRows` default `100,000`, saved vs ad-hoc query ceilings, limit-specific `ReadLimitError` messages, `0` per-limit escape hatch that keeps byte limits enforced, and Explorer `100,000` cap alignment).
- Enable `RateLimitMiddleware` by default (`1200` global / `600` per-user GraphQL / `15` failed POST auth attempts), fixing `graphqlRootPath: '/'` matching and excluding `/healthcheck` and read-only `/auth` metadata routes.
- Add `StrictBoolean()` in `@memberjunction/config` and replace all `z.coerce.boolean()` calls across server/CLI/CodeGen packages, honoring explicit `DB_TRUST_SERVER_CERTIFICATE=false` while warning on unset SQL Server default in 6.3.
- Extract `@memberjunction/nunjucks-sandbox` and harden all standalone Nunjucks rendering call sites.
