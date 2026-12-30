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
"@memberjunction/global": patch
"@memberjunction/installer": patch
"@memberjunction/query-gen": patch
"@memberjunction/query-processor": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/search-engine": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
---

Security hardening for the 5.x line: hardens template compiling, action authorization, transport boundaries, error and credential redaction, GraphQL and payload limits, runtime policies, and sign-in email checks on MJServer and the MCP server.

Upgrade notes:

- **Sign-in requires a verified email by default.** External sign-ins to MJServer and the MCP server (bearer tokens and the OAuth proxy) must carry a verified email claim (`email_verified` or Entra ID `xms_edov`). To keep the old behaviour, set `userHandling.requireVerifiedEmail: false`, or list a provider by name or issuer in `userHandling.verifiedEmailOptionalProviders`. Microsoft Entra ID tokens include neither claim unless the tenant is configured to send `xms_edov`. Entra ID installs that do not send it need `requireVerifiedEmail: false`, or the provider listed in `verifiedEmailOptionalProviders` when its tokens carry an `email` claim.
- **Listed providers still need an email claim.** When the rule is on, a provider in `verifiedEmailOptionalProviders` is admitted only through its `email` claim. Tokens whose only address is `preferred_username`, `upn` or `unique_name` are refused.
- **Verification claims must be readable.** A present `email_verified` or `xms_edov` claim that is not a recognised true or false value (for example `null` or a blank string) counts as not verified.
- **Templates render as the calling user.** `{% template %}` and `{% AIPrompt %}` tags need a render user. Prompt runs, message sends, template runs and the other server callers now pass the user they already have. Custom code that calls `RenderTemplate` or `RenderTemplateSimple` should pass `ContextUser`.
- **Error messages are generic.** GraphQL and REST clients get a fixed message and code for server failures. Validation refusals keep their text. Clients that parsed raw error text need to read the code instead.
- **New default limits.** Views and queries return at most 10,000 rows unless `limits.resourceGuards` raises the limit. Batch item and byte limits, a vector batch size cap, and GraphQL depth and alias limits also apply.
- **Daily usage caps.** The defaults are 100 message recipients per user per day, $10 of direct model spend per day, and $0.10 reserved per prompt that has no estimate. Set them in the `usage` config. `RequireRedis` defaults to false.
- **Inactive actions are refused**, including on entity-action and scheduled paths. An action also stops when its filters decline it.
- **Scheduled jobs run as their owner.** The owner must be an active user with access to the job's action. At startup, active jobs with no owner are assigned to the system user. "Execute Scheduled Job Now" needs the job's owner or an Owner.
- **Owner-only config writes.** Only Owners can change artifact types, MCP servers, entity action params, action filters, authorizations and similar config entities.
- **Multi-tenancy with header context** returns 400 for requests that have no valid tenant header, except for the system user. Mapped tenant columns must be real fields.
- **CodeGen defaults** no longer give the UI role read access on new entities.
