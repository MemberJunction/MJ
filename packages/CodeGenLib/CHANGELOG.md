# Change Log - @memberjunction/codegen-lib

## 5.51.12

### Patch Changes

- a03f691: Security hardening for the 5.x line: hardens template compiling, action authorization, transport boundaries, error and credential redaction, GraphQL and payload limits, runtime policies, and sign-in email checks on MJServer and the MCP server.

  Upgrade notes:
  - **New setting: require a verified email to sign in.** `userHandling.requireVerifiedEmail` (default off, as on next) makes external sign-ins to MJServer and the MCP server (bearer tokens and the OAuth proxy) carry a verified email claim (`email_verified` or Entra ID `xms_edov`). Before turning it on, check your sign-in provider: Microsoft Entra ID tokens include neither claim unless the tenant is configured to send `xms_edov`. List such a provider by name (for example `'azure'`) or issuer URL in `userHandling.verifiedEmailOptionalProviders` to keep it working. A claim that says the address is not verified is always refused, whatever the setting.
  - **Listed providers sign in with the address their provider reads.** On MJServer, a provider in `verifiedEmailOptionalProviders` whose token has no verification claim is admitted through the address its provider class reads; for Entra ID (`msal`) that is `email`, or `preferred_username` when `email` is missing. The MCP server (bearer tokens and the OAuth proxy) still needs the `email` claim for listed providers. A claim that says the address is not verified is always refused, and a per-provider `requireVerifiedEmail: true` still needs a verified `email` claim.
  - **Verification claims must be readable.** An `email_verified` or `xms_edov` claim that is not a recognised true or false value (for example `0` or `'nope'`) counts as not verified. A `null` or blank claim counts as missing.
  - **Templates render as the calling user.** `{% template %}` and `{% AIPrompt %}` tags need a render user. Prompt runs, message sends, template runs and the other server callers now pass the user they already have. Custom code that calls `RenderTemplate` or `RenderTemplateSimple` should pass `ContextUser`.
  - **Error messages are generic.** GraphQL and REST clients get a fixed message and code for server failures. Validation refusals keep their text. Clients that parsed raw error text need to read the code instead.
  - **New default limits.** Views and queries that clients request through GraphQL, REST, MCP and A2A return at most 10,000 rows unless `limits.resourceGuards` raises the limit. An entity's own `UserViewMaxRows` always applies, even above that limit. Ad-hoc SQL keeps the limit wherever it runs. Server code that reads outside a client request, engine cache loads and Predictive Studio training and scoring reads still read their full record sets. A cache refresh whose changes exceed the limit reloads the full view. Batch item and byte limits, a vector batch size cap, and GraphQL depth and alias limits also apply.
  - **Daily usage caps.** The defaults are 100 message recipients per user per day and $10 of direct model spend per day. Set them in the `usage` config. `RequireRedis` defaults to false. Before each model call the server holds an estimate based on the prompt's size and the model's price, then settles to the real cost. Prompts and embeddings run as the system user are not held. `{% AIPrompt %}` template tags count toward the same caps. A refusal names the cap that was reached.
  - **Send Single Message has a default cap when no server is running.** CLI and other standalone hosts get the same 100 recipients per day. Non-email channels (for example SMS or chat IDs) accept their own recipient formats.
  - **Template content saves check permissions.** Saving template content needs write permission on the template content entity through a role other than the shipped `UI` role (Owners always pass).
  - **Inactive actions are refused**, including on entity-action and scheduled paths. An action also stops when its filters decline it. Actions an agent calls from inside another action, and actions added to an agent for one run, are checked against the calling agent's grants; an explicit revocation on the agent still wins. Code run through a runtime action bridge runs its listed actions as part of the outer action only when that action is a stored, active, approved runtime action; other callers (such as Execute Code) have each invoked action checked on its own.
  - **Scheduled jobs run as their owner.** The owner must be an active user with access to the job's action. At startup, active jobs with no owner are assigned to the System user, even when polling starts under a custom system user; jobs that stay without an owner are logged. An Owner who activates a job with no owner becomes its owner. "Execute Scheduled Job Now" needs the job's owner or an Owner.
  - **API keys.** Owners can revoke the key of a deactivated user; reassigning or reactivating a key still needs an active user. In the API key dialog, non-Owners enter the exact name of one entity they can read; the key is limited to it.
  - **Owner-only config writes.** Only Owners can change artifact types, MCP servers, entity action params, action filters, authorizations and similar config entities.
  - **Multi-tenancy with header context** returns 400 for requests that have no valid tenant header, except for the system user. Mapped tenant columns must be real fields. Entities that are not tenant-scoped can be saved and deleted without a tenant context.
  - **CodeGen defaults** no longer give the UI role read access on new entities.

- Updated dependencies [e32362c]
- Updated dependencies [a03f691]
  - @memberjunction/core@5.51.12
  - @memberjunction/core-entities-server@5.51.12
  - @memberjunction/server-bootstrap-lite@5.51.12
  - @memberjunction/actions@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/generic-database-provider@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/aiengine@5.51.12
  - @memberjunction/external-data-sources@5.51.12
  - @memberjunction/external-data-source-mongodb@5.51.12
  - @memberjunction/external-data-source-mysql@5.51.12
  - @memberjunction/external-data-source-oracle@5.51.12
  - @memberjunction/external-data-source-postgres@5.51.12
  - @memberjunction/external-data-source-sqlserver@5.51.12
  - @memberjunction/external-data-source-snowflake@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/postgresql-dataprovider@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/ai@5.51.12
  - @memberjunction/cli-core@5.51.12
  - @memberjunction/ai-provider-bundle@5.51.12
  - @memberjunction/config@5.51.12
  - @memberjunction/sql-dialect@5.51.12
  - @memberjunction/sql-parser@5.51.12

## 5.51.11

### Patch Changes

- 524a3c1: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [30b52d9]
- Updated dependencies [03d98dd]
- Updated dependencies [f63e5ca]
- Updated dependencies [fa1dad3]
- Updated dependencies [816dc6b]
- Updated dependencies [5ec5c82]
- Updated dependencies [5ec5c82]
- Updated dependencies [bad64c0]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/actions-base@5.51.11
  - @memberjunction/actions@5.51.11
  - @memberjunction/generic-database-provider@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/postgresql-dataprovider@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/core-entities-server@5.51.11
  - @memberjunction/sql-parser@5.51.11
  - @memberjunction/sql-dialect@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/aiengine@5.51.11
  - @memberjunction/external-data-sources@5.51.11
  - @memberjunction/external-data-source-mongodb@5.51.11
  - @memberjunction/external-data-source-mysql@5.51.11
  - @memberjunction/external-data-source-oracle@5.51.11
  - @memberjunction/external-data-source-postgres@5.51.11
  - @memberjunction/external-data-source-sqlserver@5.51.11
  - @memberjunction/external-data-source-snowflake@5.51.11
  - @memberjunction/server-bootstrap-lite@5.51.11
  - @memberjunction/ai@5.51.11
  - @memberjunction/cli-core@5.51.11
  - @memberjunction/ai-provider-bundle@5.51.11
  - @memberjunction/config@5.51.11

## 5.51.10

### Patch Changes

- d062e45: Class-registration manifests are written in chunks of 200 entries (backport d7354073d8). A single array of more than about 1,000 classes stops compiling with `TS2590: Expression produces a union type that is too complex to represent`. `CLASS_REGISTRATIONS` keeps the same contents in the same order.
- Updated dependencies [1b04a9d]
- Updated dependencies [0eb8b26]
- Updated dependencies [2a5b6f5]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [86f0ebe]
- Updated dependencies [3610088]
- Updated dependencies [707a010]
- Updated dependencies [00d8e94]
- Updated dependencies [b49986a]
- Updated dependencies [9fdb8f0]
- Updated dependencies [1567335]
- Updated dependencies [e1f383d]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/core-entities-server@5.51.10
  - @memberjunction/aiengine@5.51.10
  - @memberjunction/server-bootstrap-lite@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/generic-database-provider@5.51.10
  - @memberjunction/postgresql-dataprovider@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/actions@5.51.10
  - @memberjunction/external-data-sources@5.51.10
  - @memberjunction/external-data-source-mongodb@5.51.10
  - @memberjunction/external-data-source-mysql@5.51.10
  - @memberjunction/external-data-source-oracle@5.51.10
  - @memberjunction/external-data-source-postgres@5.51.10
  - @memberjunction/external-data-source-sqlserver@5.51.10
  - @memberjunction/external-data-source-snowflake@5.51.10
  - @memberjunction/ai-provider-bundle@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/cli-core@5.51.10
  - @memberjunction/config@5.51.10
  - @memberjunction/global@5.51.10
  - @memberjunction/sql-dialect@5.51.10
  - @memberjunction/sql-parser@5.51.10

## 5.51.9

### Patch Changes

- 0f70265: Security fix in MJServer API-key scope checks, REST entity lists, and the server's choice of system user for startup, CodeGen and CLI work (backport of #6295).
- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/core-entities-server@5.51.9
  - @memberjunction/server-bootstrap-lite@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/aiengine@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/actions@5.51.9
  - @memberjunction/external-data-sources@5.51.9
  - @memberjunction/external-data-source-mongodb@5.51.9
  - @memberjunction/external-data-source-mysql@5.51.9
  - @memberjunction/external-data-source-oracle@5.51.9
  - @memberjunction/external-data-source-postgres@5.51.9
  - @memberjunction/external-data-source-sqlserver@5.51.9
  - @memberjunction/external-data-source-snowflake@5.51.9
  - @memberjunction/generic-database-provider@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/postgresql-dataprovider@5.51.9
  - @memberjunction/ai-provider-bundle@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/cli-core@5.51.9
  - @memberjunction/config@5.51.9
  - @memberjunction/global@5.51.9
  - @memberjunction/sql-dialect@5.51.9
  - @memberjunction/sql-parser@5.51.9

## 5.51.8

### Patch Changes

- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/core-entities-server@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/aiengine@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/actions@5.51.8
  - @memberjunction/external-data-sources@5.51.8
  - @memberjunction/external-data-source-mongodb@5.51.8
  - @memberjunction/external-data-source-mysql@5.51.8
  - @memberjunction/external-data-source-oracle@5.51.8
  - @memberjunction/external-data-source-postgres@5.51.8
  - @memberjunction/external-data-source-sqlserver@5.51.8
  - @memberjunction/external-data-source-snowflake@5.51.8
  - @memberjunction/generic-database-provider@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/postgresql-dataprovider@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/server-bootstrap-lite@5.51.8
  - @memberjunction/ai-provider-bundle@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/cli-core@5.51.8
  - @memberjunction/config@5.51.8
  - @memberjunction/global@5.51.8
  - @memberjunction/sql-dialect@5.51.8
  - @memberjunction/sql-parser@5.51.8

## 5.51.7

### Patch Changes

- Updated dependencies [323f5bf]
- Updated dependencies [1065e96]
- Updated dependencies [b868da8]
  - @memberjunction/generic-database-provider@5.51.7
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/core-entities-server@5.51.7
  - @memberjunction/postgresql-dataprovider@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/aiengine@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/actions@5.51.7
  - @memberjunction/external-data-sources@5.51.7
  - @memberjunction/external-data-source-mongodb@5.51.7
  - @memberjunction/external-data-source-mysql@5.51.7
  - @memberjunction/external-data-source-oracle@5.51.7
  - @memberjunction/external-data-source-postgres@5.51.7
  - @memberjunction/external-data-source-sqlserver@5.51.7
  - @memberjunction/external-data-source-snowflake@5.51.7
  - @memberjunction/server-bootstrap-lite@5.51.7
  - @memberjunction/ai-provider-bundle@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/cli-core@5.51.7
  - @memberjunction/config@5.51.7
  - @memberjunction/global@5.51.7
  - @memberjunction/sql-dialect@5.51.7
  - @memberjunction/sql-parser@5.51.7

## 5.51.6

### Patch Changes

- Updated dependencies [14adf22]
- Updated dependencies [8dcd058]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [fade0f4]
- Updated dependencies [dc33c7f]
- Updated dependencies [fade0f4]
  - @memberjunction/sql-parser@5.51.6
  - @memberjunction/global@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/generic-database-provider@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/postgresql-dataprovider@5.51.6
  - @memberjunction/external-data-sources@5.51.6
  - @memberjunction/core-entities-server@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/aiengine@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/actions@5.51.6
  - @memberjunction/cli-core@5.51.6
  - @memberjunction/external-data-source-mongodb@5.51.6
  - @memberjunction/external-data-source-mysql@5.51.6
  - @memberjunction/external-data-source-oracle@5.51.6
  - @memberjunction/external-data-source-postgres@5.51.6
  - @memberjunction/external-data-source-sqlserver@5.51.6
  - @memberjunction/external-data-source-snowflake@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/server-bootstrap-lite@5.51.6
  - @memberjunction/ai-provider-bundle@5.51.6
  - @memberjunction/config@5.51.6
  - @memberjunction/sql-dialect@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [1db5794]
- Updated dependencies [5115043]
  - @memberjunction/core@5.51.5
  - @memberjunction/generic-database-provider@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/aiengine@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/actions@5.51.5
  - @memberjunction/external-data-sources@5.51.5
  - @memberjunction/external-data-source-mongodb@5.51.5
  - @memberjunction/external-data-source-mysql@5.51.5
  - @memberjunction/external-data-source-oracle@5.51.5
  - @memberjunction/external-data-source-postgres@5.51.5
  - @memberjunction/external-data-source-sqlserver@5.51.5
  - @memberjunction/external-data-source-snowflake@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/core-entities-server@5.51.5
  - @memberjunction/postgresql-dataprovider@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/server-bootstrap-lite@5.51.5
  - @memberjunction/ai-provider-bundle@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/cli-core@5.51.5
  - @memberjunction/config@5.51.5
  - @memberjunction/global@5.51.5
  - @memberjunction/sql-dialect@5.51.5
  - @memberjunction/sql-parser@5.51.5

## 5.51.4

### Patch Changes

- 3fa4b09: Security hardening across the data layer: escape/validate composite-key values before SQL interpolation, enforce CanRead on subquery/ad-hoc query entity targets, SELECT-only validation on GetData, bracket-safe SQL Server identifier quoting, and JSON-safe codegen description emission.
- Updated dependencies [4349a70]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [59e42d5]
- Updated dependencies [3e25fab]
- Updated dependencies [7ea6fe6]
- Updated dependencies [a907eae]
- Updated dependencies [6901aaa]
- Updated dependencies [c3ab75e]
- Updated dependencies [75e94d7]
- Updated dependencies [7ed8f3d]
- Updated dependencies [612f08e]
- Updated dependencies [d120f2e]
- Updated dependencies [05a3b17]
- Updated dependencies [6140c8f]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [d59ca3f]
- Updated dependencies [714400d]
- Updated dependencies [adf661f]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
- Updated dependencies [5f9df91]
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/sql-dialect@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/core-entities-server@5.51.4
  - @memberjunction/server-bootstrap-lite@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/actions@5.51.4
  - @memberjunction/generic-database-provider@5.51.4
  - @memberjunction/sql-parser@5.51.4
  - @memberjunction/postgresql-dataprovider@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/aiengine@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/external-data-sources@5.51.4
  - @memberjunction/external-data-source-mongodb@5.51.4
  - @memberjunction/external-data-source-mysql@5.51.4
  - @memberjunction/external-data-source-oracle@5.51.4
  - @memberjunction/external-data-source-postgres@5.51.4
  - @memberjunction/external-data-source-sqlserver@5.51.4
  - @memberjunction/external-data-source-snowflake@5.51.4
  - @memberjunction/ai-provider-bundle@5.51.4
  - @memberjunction/ai@5.51.4
  - @memberjunction/cli-core@5.51.4
  - @memberjunction/config@5.51.4

## 5.51.3

### Patch Changes

- b82415e: CodeGen now creates organic-key `TransitiveView` bridge views on PostgreSQL (#4409).

  The DDL was hardcoded as SQL Server's `CREATE OR ALTER VIEW`, which PostgreSQL rejects, so any
  PostgreSQL deployment declaring a `TransitiveView` got neither the view nor the organic key it
  backs — and the run still reported success, because the failure is caught per key and logged.

  The statement now comes from a new provider hook, `CodeGenDatabaseProvider.generateCreateOrReplaceViewSQL`:
  - **SQL Server** — `CREATE OR ALTER VIEW`, unchanged in behavior.
  - **PostgreSQL** — `CREATE OR REPLACE VIEW`, falling back to drop-and-recreate when the body changes
    the column list (SQLSTATE `42P16`). The drop is not `CASCADE`: if a user-owned object depends on
    the view, the run fails with PostgreSQL's dependency error instead of silently destroying it.

  Also fixed: on SQL Server the view was logged to the `CodeGen_Run_*.sql` migration without a `GO`
  after it, so replaying that migration failed on the next statement. The view body is now documented
  as dialect-specific — on PostgreSQL it is not auto-quoted, so mixed-case identifiers must be quoted.

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [21b5425]
- Updated dependencies [896268b]
- Updated dependencies [896268b]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/generic-database-provider@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/postgresql-dataprovider@5.51.3
  - @memberjunction/aiengine@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/actions@5.51.3
  - @memberjunction/external-data-sources@5.51.3
  - @memberjunction/external-data-source-mongodb@5.51.3
  - @memberjunction/external-data-source-mysql@5.51.3
  - @memberjunction/external-data-source-oracle@5.51.3
  - @memberjunction/external-data-source-postgres@5.51.3
  - @memberjunction/external-data-source-sqlserver@5.51.3
  - @memberjunction/external-data-source-snowflake@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/core-entities-server@5.51.3
  - @memberjunction/server-bootstrap-lite@5.51.3
  - @memberjunction/ai@5.51.3
  - @memberjunction/cli-core@5.51.3
  - @memberjunction/ai-provider-bundle@5.51.3
  - @memberjunction/config@5.51.3
  - @memberjunction/sql-dialect@5.51.3
  - @memberjunction/sql-parser@5.51.3

## 5.51.2

### Patch Changes

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/aiengine@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/actions@5.51.2
  - @memberjunction/cli-core@5.51.2
  - @memberjunction/external-data-sources@5.51.2
  - @memberjunction/external-data-source-mongodb@5.51.2
  - @memberjunction/external-data-source-mysql@5.51.2
  - @memberjunction/external-data-source-oracle@5.51.2
  - @memberjunction/external-data-source-postgres@5.51.2
  - @memberjunction/external-data-source-sqlserver@5.51.2
  - @memberjunction/external-data-source-snowflake@5.51.2
  - @memberjunction/generic-database-provider@5.51.2
  - @memberjunction/core-entities-server@5.51.2
  - @memberjunction/postgresql-dataprovider@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/server-bootstrap-lite@5.51.2
  - @memberjunction/ai-provider-bundle@5.51.2
  - @memberjunction/config@5.51.2
  - @memberjunction/sql-dialect@5.51.2
  - @memberjunction/sql-parser@5.51.2

## 5.51.1

### Patch Changes

- Updated dependencies [c0c3a0d]
- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/actions@5.51.1
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/generic-database-provider@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/server-bootstrap-lite@5.51.1
  - @memberjunction/ai@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/aiengine@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/cli-core@5.51.1
  - @memberjunction/external-data-sources@5.51.1
  - @memberjunction/external-data-source-mongodb@5.51.1
  - @memberjunction/external-data-source-mysql@5.51.1
  - @memberjunction/external-data-source-oracle@5.51.1
  - @memberjunction/external-data-source-postgres@5.51.1
  - @memberjunction/external-data-source-sqlserver@5.51.1
  - @memberjunction/external-data-source-snowflake@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/core-entities-server@5.51.1
  - @memberjunction/postgresql-dataprovider@5.51.1
  - @memberjunction/ai-provider-bundle@5.51.1
  - @memberjunction/config@5.51.1
  - @memberjunction/sql-dialect@5.51.1
  - @memberjunction/sql-parser@5.51.1

## 5.51.0

### Patch Changes

- 1e048ef: Fix MJ Explorer lazy module loading: chunks are now deduped by an explicit `chunkId` instead of loader source text (which collapsed all 18 chunks into one and stopped lazy-only registrations like `FeaturePipelinesResource` from ever loading), and lookups fall back to the subclass key alone so resolution survives build-mode renames of the base class (`_BaseResourceComponent`, `BaseResourceComponent2`). Failed chunk imports now retry on the next navigation instead of caching the rejection for the rest of the session. Downstream apps must regenerate their lazy config (`mj codegen manifest --lazy-config …`) after upgrading — generated entries changed shape from a loader function to `{ chunkId, load }`, and `GetSnapshot().chunkCount` was renamed `loadedChunkCount`.
- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/server-bootstrap-lite@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/external-data-sources@5.51.0
  - @memberjunction/external-data-source-mongodb@5.51.0
  - @memberjunction/external-data-source-mysql@5.51.0
  - @memberjunction/external-data-source-oracle@5.51.0
  - @memberjunction/external-data-source-postgres@5.51.0
  - @memberjunction/external-data-source-sqlserver@5.51.0
  - @memberjunction/external-data-source-snowflake@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/postgresql-dataprovider@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/cli-core@5.51.0
  - @memberjunction/config@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0
  - @memberjunction/sql-parser@5.51.0

## 5.50.0

### Minor Changes

- 54a037f: Gate reverse-relationship emission on actual GraphQL type availability, and add an opt-in `includeSchemas` scope.
  - **Reverse-relationship emission is now decided by the generated entity set, not a schema/package heuristic.** A reverse-relationship (child-array) `@Field`/`@FieldResolver` references the related entity's GraphQL type by bare class name, so it only compiles when that class is declared in the file being generated. `isRelatedTypeOutOfScope` now answers that from `GeneratedTypeAvailability` — the exact set of entities handed to the generator for the file — with one exception: a core (`__mj`) related entity in a non-core file, which resolves through the `mj_core_schema_server_object_types` namespace import. The previous predicate inferred the set from the `entityPackageName` schema→package map alone, but `runCodeGen` narrows the generated entities by _both_ that map and the `excludeSchemas`/inclusion filters, so anything dropped by the latter still produced a dangling reference (`TS2304: Cannot find name`) — the break seen when a base Open App is generated alongside a dependent app that foreign-keys into it. The gate emits exactly the compilable subset of prior output, so any run that compiled before is unaffected.
  - **New opt-in `includeSchemas` config (positive scope).** When set, CodeGen processes only the listed schemas. It is resolved into `excludeSchemas` — pure sugar over the existing exclude mechanism (in-scope ⇔ named in `includeSchemas` and not in `excludeSchemas`; no implicit includes, so the core schema must be listed explicitly). The authoritative resolution runs in `ManageMetadataBase.manageMetadata` against the **database's** schema list, so schemas MJ has never seen are excluded before `createNewEntities()` discovers their tables; a second idempotent pass in `runCodeGen` keeps the scope applied on the `--skipdb` path. Lets an Open App scope its CodeGen to its own schema without hand-maintaining an exclude list of every other installed app. Absent/empty leaves classic exclude-only behavior unchanged.

  Both `GraphQLServerGeneratorBase` signature changes are additive (a new optional trailing `availability` parameter), so existing subclasses and callers keep compiling and retain their previous behavior.

### Patch Changes

- a3bd648: Fix two External Data Sources read/codegen bugs.

  External read paths now resolve the remote object name via a new per-driver `ResolveObjectName(entity)` method on `BaseExternalDataSourceDriver`. SQL drivers (`BaseSqlExternalDataSourceDriver`) schema-qualify a bare name with the entity's `SchemaName` so objects in a non-default schema (e.g. medallion bronze/silver/gold, or any multi-schema source) resolve correctly; non-SQL drivers (e.g. MongoDB) return the name verbatim as a literal collection. The read router (`ExternalDataSourceReadRouterImpl`) no longer schema-qualifies the name itself, so a schema-qualified name can never reach a driver that treats the name literally — fixing a case where a MongoDB collection read would target a non-existent `schema.collection`.

  CodeGen entity-subclass generation now hoists and de-duplicates the base-class import (e.g. `ReadOnlyExternalBaseEntity`) into the file header once per file instead of once per entity, fixing a TS2300 duplicate-identifier error in generated files that contain 2+ external entities. The import is hoisted only for entities that actually emit a class (those with a primary key), so a skipped PK-less entity can't leave a dangling import.

- 76c0ffb: Exclude externally-owned entity schemas from generated GraphQL server code. `generateGraphQLServerCode` received the unfiltered `nonCoreEntities` list, so a package configured with external schemas emitted `@ObjectType` classes for entities owned by sibling packages. When two such packages were loaded together, `buildSchemaSync` threw `Schema must contain uniquely named types but contains multiple types named "..."` and the API crash-looped at boot. GraphQL generation now uses the same external-schema-filtered list already used for entity subclass and Angular generation.

  Withholding those entities also withholds their `@ObjectType` class declarations, so relationship members that named them would have been dangling identifiers. A local entity with a one-to-many to an externally-owned entity emitted `@Field(() => [<external>_])` and a matching `@FieldResolver`, neither of which resolves once the class is no longer declared in the file — turning the boot crash into a TypeScript compile error. Those members are now omitted (with a comment naming the relationship) when the related entity's schema is owned by another package. MJ-core related entities are unaffected: they resolve through the `mj_core_schema_server_object_types` namespace import rather than a local declaration.

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/server-bootstrap-lite@5.50.0
  - @memberjunction/external-data-sources@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/config@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/external-data-source-mongodb@5.50.0
  - @memberjunction/external-data-source-mysql@5.50.0
  - @memberjunction/external-data-source-oracle@5.50.0
  - @memberjunction/external-data-source-postgres@5.50.0
  - @memberjunction/external-data-source-sqlserver@5.50.0
  - @memberjunction/external-data-source-snowflake@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/postgresql-dataprovider@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/cli-core@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0
  - @memberjunction/sql-parser@5.50.0

## 5.49.0

### Minor Changes

- 70113b1: Align the integrations framework — resolution overlay, EM/EFM lifecycle, sync locking, watermark backfill, and the U1–U5/U7/U10/U11 upstream defects.

  **Engine (`integration-engine`)**
  - U1: `IntrospectSchema`/creation-pipeline mappings propagate `undefined` PK/FK flags instead of coercing to `false` — a sample's silence can no longer wipe a declared primary key (`SourceFieldInfo.IsPrimaryKey/IsForeignKey` widened to optional).
  - Semantic overlay (`decideSemanticOverlay`): Description / DisplayName / IncrementalWatermarkField are external-wins-when-present, curated-fallback-when-silent (per-attribute overlay precedence).
  - Content-hash basis: the content-hash match/write covers MAPPED fields only — a newly-appearing custom key no longer forces a row rewrite. Custom-key candidates + sizing statistics are aggregated in-memory per sync (`SyncResult.CustomKeyStats`, `foldCustomKeyStats`, `inferColumnTypeFromStats`) and flow to the promotion callback regardless of row skips. **Operational note (one-time):** because the content-hash basis becomes mapped-only, the first sync after this deploys re-hashes and re-writes every overflow-carrying row exactly once — a bounded one-time load spike plus Record-Changes churn — after which stored hashes converge and steady-state (skip-unchanged) writes resume.
  - Maintenance lock (`AcquireMaintenanceLock`/`ReleaseMaintenanceLock`/`GetMaintenanceLock`): syncs refuse while a metadata refresh / schema evolution / RSU pipeline runs for the connection.
  - U3: live sync progress is monotonic under concurrency (`RatchetProgressSnapshot`).
  - U11: `IntrospectSchemaOptions.OnProgress` — determinate discovery progress (scanned/total).

  **Server (`server`)**
  - `IntegrationSchemaEvolution` is now the full re-resolution refresh: re-resolution → diff → removed objects' entity/field maps disabled (data kept) → changed objects' field maps reconciled + Pull watermarks reset (U10, backfills new columns) → new objects' tables created with entity maps born DISABLED (`autoEnableNewObjects` opts in) → RSU. Extended output: NewObjects/RemovedObjects/ChangedObjects/WatermarksReset.
  - `IntegrationApplyAll`/`ApplyAllBatch`: `UnselectedAction` ('disable' default) — objects absent from the selection get their entity + field maps disabled; re-selection re-enables both. First-ever apply defaults to a FULL sync.
  - U7: schedule creation is unique per (connection, job kind) — update-in-place instead of duplicates.
  - U5: boot-time assert when RSU's additionalSchemaInfo write path diverges from CodeGen's read path.
  - DAG exposure: `IntegrationListSourceObjects` items carry `DependsOn` parent names.
  - U11: RSU status/progress expose CurrentStepName/StepIndex/StepTotal; pipeline steps carry StepIndex/StepTotal.

  **SchemaEngine / schema-builder**
  - additionalSchemaInfo per-table REPLACE semantics for soft FKs (`ClearForeignKeysForTables`) — a refresh's resolution replaces the prior run's FK entries for its tables.
  - `RSUPendingWork`: `UnselectedAction` + `CreateDisabled` for the post-restart consumer; U11 step-index fields.

  **CodeGenLib / PostgreSQLDataProvider**
  - U2: `spUpdateExistingEntityFieldsFromSchema` honors `IsSoftPrimaryKey` on BOTH dialects (PG emitter + SQL Server migration) — schema sync no longer wipes resolved soft PKs.
  - U4: a keyless entity now throws a named "has no primary key" error instead of emitting malformed record-change SQL.

- 7d6e8fb: Large-schema CodeGen fix (PostgreSQL): filter system namespaces (`pg_catalog`, `information_schema`, `pg_toast*`, `pg_temp*`) in the four catalog-introspection views (`vwForeignKeys`, `vwTablePrimaryKeys`, `vwTableUniqueKeys`, `vwSQLTablesAndEntities`). They previously scanned the entire cluster catalog with no namespace filter, so `vwSQLColumnsAndEntityFields` paid per-column introspection for every system relation — a cost that grows as CodeGen inflates the catalog mid-run. MJ entities can never live in system namespaces, so no legitimate row is dropped.

  The fix is applied in BOTH channels so it survives a PG baseline regeneration: the migration patches the deployed views, and `@memberjunction/sql-converter`'s `CatalogViewRule` (the generator that emits these views when a PG baseline is cut) now emits the same filter — previously only the migration carried it, so the next regenerated baseline would have silently reverted the fix.

- fc1c693: SQL Server large-schema CodeGen fix: materialize the catalog-introspection views into #temp tables in `spUpdateExistingEntityFieldsFromSchema` before the reconciliation join. Joined directly, these views (over the `sys.*` catalog) get poor cardinality estimates and the optimizer nested-loops, going super-linear as CodeGen inflates the catalog mid-run — a single call measured 140s at 600 tables. #temp tables auto-get statistics so the join hash-joins (140s → 1.1s in isolation). Mirrors the pattern `spDeleteUnneededEntityFields` already uses. Migration only; behavior otherwise identical.

### Patch Changes

- 486b276: Advanced-generation (AI) CodeGen robustness + CPU hygiene:
  - **Credential circuit breaker.** The advanced-generation path had no rate-limit, retry, or circuit-breaker and swallowed per-entity errors, so a keyless / mis-credentialed CodeGen run attempted a doomed LLM call for _every_ entity ("Invalid Vertex AI credentials" ×N) before finishing. `AdvancedGeneration` now trips a per-run circuit after 3 consecutive credential/authentication failures: it logs one clear message and the batch driver skips the remaining entities (no further round-trips, no error-log spam). A successful call resets the counter; non-credential errors don't trip it.
  - **Field grouping.** The per-entity `allFields.filter(...)` in the advanced-generation batch driver was O(entities × fields) over the full pooled array (and dropped to the slow UUID-compare path on SQL Server upper-case IDs). Fields are now grouped into a `Map` by normalized EntityID once (O(total fields)), turning the per-entity lookup into O(1).

  No behavior change on a normally-credentialed run beyond the CPU win; advanced generation is unchanged for entities that succeed.

- a7733a9: Make CodeGen's auto-created application metadata idempotent. When CodeGen encounters a new schema it seeds an `__mj.Application` row plus its default `__mj.ApplicationRole` rows; these INSERTs were emitted bare into the generated migration, so replaying that block against a database where the rows already exist (e.g. after a schema teardown that leaves the app rows behind, an app reinstall, or a re-baseline) collided on `PK_Application_ID` / `UQ_ApplicationRole_App_Role`. Both INSERTs are now wrapped in the existing dialect-aware `conditionalInsert` guard (SQL Server `IF NOT EXISTS`, PostgreSQL `DO`-block) — the Application guarded on `ID`, the ApplicationRole on `(ApplicationID, RoleID)` — so the emitted SQL is safe to re-run. The guard is a no-op on a fresh database, matching the idempotency convention already used for the other folded metadata blocks.
- 3b23275: feat(codegen): validate declared IS-A (Table-Per-Type) relationships.

  IS-A intent is **declared, never inferred** — via the `additionalSchemaInfo` `ISARelationships` config or an `@lookup` on `Entity.ParentID` in a metadata-sync file. CodeGen now verifies that the declaration actually qualifies, instead of leaving a malformed one to fail confusingly at runtime.

  **Gated on declared intent.** The check reads only entities with a non-null `ParentID`, so it is channel-agnostic (one check covers `ISARelationships`, `@lookup`, and any future mechanism) and has no blast radius: schema nobody declared as IS-A — including customer or external schema — is never examined and cannot be false-positived. There is no schema-shape inference anywhere in this change. On a 385-entity install it inspects 3 rows in ~9ms.

  It reports **only provable-cannot-work defects** — never inference. A declared IS-A either passes silently or hard-fails on a certain defect: a composite PK on the child or the parent (the runtime routes one shared PK value and has no model for a multi-column subtype key), or a child PK type ≠ parent PK type (parent and child share one PK value, so it must be legal as both). Shapes that merely "look off" but still function — no physical FK to the parent, an FK to a different entity, a soft FK — pass silently: the runtime keys off `ParentID`, not the child PK's FK metadata, so those are valid working declarations and flagging them would misfire on correct schema.

  Also included: an unresolvable-`ParentID` guard, kept as defense-in-depth only and documented as such — `FK_Entity_ParentID` makes that state unstorable, but the parent JOIN must be a `LEFT JOIN` regardless, and without the guard an unresolved parent would silently skip the remaining checks rather than fail.

- ebe5b88: FK auto-indexing is now ON by default. `autoIndexForeignKeys()` previously returned `false`
  when the `auto_index_foreign_keys` setting was absent, so any deployment that never set it
  explicitly — including distribution installs, where the setting shipped commented out —
  generated no `IDX_AUTO_MJ_FKEY_*` indexes at all.

  **Notable behavior change:** after upgrading, a CodeGen run on a deployment that never set the
  setting will begin emitting FK index DDL for new/modified entities where it previously emitted
  none. The generated DDL is idempotent (`IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`), so
  re-runs are no-ops. On large existing tables the initial index creation takes a lock and should
  be scheduled accordingly. To keep the old behavior, set
  `{ name: 'auto_index_foreign_keys', value: false }` explicitly in your config.

  Rationale: neither SQL Server nor PostgreSQL auto-indexes FK columns, and MJ leans on them
  heavily — generated base views join FK relationships, `RunView` filters on them, and CodeGen
  emits cascade-delete logic that walks children by FK. A missing FK index degrades silently and
  is hard to diagnose; a surplus index is cheap and trivially reversible.

  `distribution.config.cjs` now ships the setting explicitly enabled so downstream installs are
  immune to future default drift.

  Additionally, `generateForeignKeyIndexes` moved from an `abstract` declaration to a template
  method on `CodeGenDatabaseProvider`. Every dialect-independent decision — which fields qualify
  as indexable foreign keys, and how the index name is composed and truncated — now lives in the
  base class once; dialects supply only `formatIndexStatement`, `tableToken`, `columnToken`,
  `indexPrefix`, and `maxIdentifierLength`.

  This fixes a drift bug: the primary-key and virtual-field exclusions existed only in the
  PostgreSQL provider, so SQL Server would emit a redundant index for a PK-that-is-also-FK (1:1
  extension tables) and an invalid `CREATE INDEX` for a virtual field with no underlying column.
  Both dialects now share the exclusions by construction. **Generated DDL is otherwise unchanged
  and byte-identical** — index naming is deliberately NOT converged across dialects (SQL Server
  names from `BaseTableCodeName`/`CodeName`, PostgreSQL from snake-cased `BaseTable`/`Name`), since
  renaming would orphan every existing index in deployed databases.

- 38c69a6: Large-schema CodeGen efficiency: batch the per-field metadata INSERTs in `createNewEntityFieldsFromSchema`. Previously one INSERT + one synchronous migration-log append per field (~40k on a 2k-table install, ~37s); now flushed in chunks through the existing `LogSQLBatchAndExecute`, preserving the exact per-row SQL and replayable migration output. createNew 37s → 10.6s. Both dialects.

  Chunk size is configurable via the new top-level `metadataInsertBatchSize` CodeGen config field (default 250) for installs that want to tune round-trip size.

- b64efd1: Large-schema CodeGen efficiency (PostgreSQL): route `executeSQLFileViaShell` / `regenerateBaseView` / `executeEntityPhased` through a pooled client instead of opening a fresh `new pg.Client()` per entity (~2,000 connection handshakes on a 2k-table install; far worse over a network-attached Aurora). Also applies the codegen `statement_timeout` GUC the ad-hoc clients lacked.
- d23aa89: Large-schema CodeGen fix (PostgreSQL): eliminate the metadata-reconciliation quadratic. `spUpdateExistingEntityFieldsFromSchema` now materializes the catalog-introspection views into temp tables + `ANALYZE` before the reconciliation join (nested-loop → hash join; one call 77.8s → 0.5s at 600 tables), and `spDeleteUnneededEntityFields` uses `SET LOCAL enable_nestloop = off` to survive stale `pg_catalog` statistics in codegen Pass 2 (502s → 0.58s). Net: PG codegen at 2,000 tables ~87 min → ~85s.

  Also carries the PostgreSQL half of the U2 soft-PK guard on this same sproc (a field with `IsSoftPrimaryKey` — resolved from `additionalSchemaInfo`, with no physical PK/unique constraint — is excluded from the PK/unique material-change predicate and its flags are frozen in the UPDATE, so the physical-schema sync no longer wipes it). The guard lives here, with the sproc it guards; the SQL Server half ships as a migration in the RSU-lifecycle PR.

- 70c658c: Add configurable startup mode ('full' | 'task') for fast CLI/script boot. StartupManager.Startup() accepts startup options; 'task' mode skips all @RegisterForStartup engine pre-warm (engines lazy-load on first touch) while 'full' preserves existing behavior. Mode resolves via a shared four-level precedence chain (MJ_STARTUP_MODE env var > programmatic option > mj.config.cjs startup.mode > entry-point default). MJAPI defaults to 'full'; MJCLI, mj-sync, and CodeGen default to 'task'. Measured 14x CPU reduction on mj sync validate.
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [38c220c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/server-bootstrap-lite@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/sql-parser@5.49.0
  - @memberjunction/postgresql-dataprovider@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/external-data-sources@5.49.0
  - @memberjunction/external-data-source-mongodb@5.49.0
  - @memberjunction/external-data-source-mysql@5.49.0
  - @memberjunction/external-data-source-oracle@5.49.0
  - @memberjunction/external-data-source-postgres@5.49.0
  - @memberjunction/external-data-source-sqlserver@5.49.0
  - @memberjunction/external-data-source-snowflake@5.49.0
  - @memberjunction/cli-core@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0
  - @memberjunction/config@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Patch Changes

- 09e1b4b: Fix Apply to my Form (resolve spec code, handle Pending overrides, improve # typeahead), auto-add app schemas to excludeSchemas on OpenApp install/upgrade, surface RenderedSQL through RunQueryResult and TestQuerySQL, strip ORDER BY before outer-wrapping unparseable SQL in MaxRows, fix lazy-config loader variable name collisions in codegen manifest, and add read-only provider support and missing SQL function keywords in PostgreSQL provider
- a94bd16: Fix `mj codegen manifest --lazy-config` generating invalid TypeScript when build tooling entered the app's dependency tree. Two fixes: (1) the lazy-config dependency walk now follows runtime `dependencies` only — packages reachable solely through a root `devDependency` (e.g. `@memberjunction/cli` and its server-side tree) no longer contribute browser lazy chunks; (2) loader variable names are package-qualified when two packages expose the same subpath export, so `./plugins` in two packages can never again emit duplicate `const loadPlugins` declarations (TS2451). Broke `next` after #3139 declared the CLI as a devDependency of MJExplorer.
- Updated dependencies [09e1b4b]
- Updated dependencies [80223ad]
- Updated dependencies [c20723a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/postgresql-dataprovider@5.48.0
  - @memberjunction/external-data-source-sqlserver@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/external-data-sources@5.48.0
  - @memberjunction/external-data-source-mongodb@5.48.0
  - @memberjunction/external-data-source-mysql@5.48.0
  - @memberjunction/external-data-source-oracle@5.48.0
  - @memberjunction/external-data-source-postgres@5.48.0
  - @memberjunction/external-data-source-snowflake@5.48.0
  - @memberjunction/server-bootstrap-lite@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/cli-core@5.48.0
  - @memberjunction/config@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0
  - @memberjunction/sql-parser@5.48.0

## 5.47.0

### Minor Changes

- 92ecbf8: Fix two PostgreSQL CodeGen bugs that turned every `mj codegen` run into a full ~380-entity regeneration instead of a differential (emitting ~184k lines of byte-identical views/sprocs each run):
  1. **Base-view false "changed" detection.** `checkBaseViewChangedInDB` compared the generated view text against PostgreSQL's `pg_get_viewdef()`, which re-qualifies columns and normalizes whitespace/casing — so it never byte-matched and reported ~314/380 base views as "changed." On PostgreSQL this now compares the view's exposed **column set** (`information_schema.columns`) against the entity's expected fields instead of text: deterministic, immune to `pg_get_viewdef` reformatting, and it still catches a stale view whose columns drifted from metadata (the v5.46 OpenApp outage — a migration adds a column + metadata but doesn't re-bake the view) plus the missing-view self-heal (empty column set → force-recreate). SQL Server keeps its verbatim-definition text comparison.
  2. **Sequence-renumber over-regeneration.** `spUpdateExistingEntityFieldsFromSchema` flagged an entity as modified for a pure `Sequence` renumber (a freshly-added field's temp `100037` → `19`), forcing a byte-identical view+sproc regen for dozens of entities. The renumber is still applied, but a Sequence-only change no longer marks the entity for regeneration.

  Net: a fresh-migrated PG database regenerates only genuinely-changed entities, and a stale view (columns not matching metadata) is still healed.

### Patch Changes

- f4dce92: Fix PostgreSQL CRUD save/update/delete/cascade failing on entities whose primary key has a multi-word (camelCase/PascalCase) name.

  The PG CodeGen provider declared CRUD function parameters with the canonical flat builder (`ParameterRef` → `p_<lower>`, e.g. `p_recordkey`) but _referenced_ the primary key in several body clauses via `toSnakeCase` (`p_record_key`). Because `toLowerCase()` and `toSnakeCase()` produce the _same_ string for single-word/`ID` keys, this was invisible on every `ID`-keyed entity — but a table keyed on a multi-word soft-PK (e.g. a connector's `recordKey`) generated a function that declared `p_recordkey` and referenced `p_record_key`, so every save/update/delete failed on PostgreSQL with `column "p_record_key" does not exist`.

  All parameter names now route through the single `ParameterRef` builder in both `PostgreSQLCodeGenProvider` (create/update/delete/cascade bodies) and `PostgreSQLDataProvider` (the save-call binding). This is a no-op for `ID`/single-word keys and fixes multi-word keys. Regenerate CRUD functions (`mj codegen`) after upgrading to apply the fix — no data migration required.

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [f4dce92]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/postgresql-dataprovider@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/external-data-sources@5.47.0
  - @memberjunction/external-data-source-mongodb@5.47.0
  - @memberjunction/external-data-source-mysql@5.47.0
  - @memberjunction/external-data-source-oracle@5.47.0
  - @memberjunction/external-data-source-postgres@5.47.0
  - @memberjunction/external-data-source-sqlserver@5.47.0
  - @memberjunction/external-data-source-snowflake@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/server-bootstrap-lite@5.47.0
  - @memberjunction/sql-parser@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/cli-core@5.47.0
  - @memberjunction/config@5.47.0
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
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/external-data-sources@5.46.0
  - @memberjunction/external-data-source-mongodb@5.46.0
  - @memberjunction/external-data-source-mysql@5.46.0
  - @memberjunction/external-data-source-oracle@5.46.0
  - @memberjunction/external-data-source-postgres@5.46.0
  - @memberjunction/external-data-source-sqlserver@5.46.0
  - @memberjunction/external-data-source-snowflake@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/postgresql-dataprovider@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/server-bootstrap-lite@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/cli-core@5.46.0
  - @memberjunction/config@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0
  - @memberjunction/sql-parser@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
- Updated dependencies [00e573c]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/external-data-sources@5.45.1
  - @memberjunction/external-data-source-sqlserver@5.45.1
  - @memberjunction/external-data-source-mongodb@5.45.1
  - @memberjunction/external-data-source-oracle@5.45.1
  - @memberjunction/external-data-source-postgres@5.45.1
  - @memberjunction/external-data-source-mysql@5.45.1
  - @memberjunction/external-data-source-snowflake@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/server-bootstrap-lite@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/postgresql-dataprovider@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/cli-core@5.45.1
  - @memberjunction/config@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/sql-parser@5.45.1

## 5.45.0

### Minor Changes

- b7cf50f: CodeGen-integrated external-entity field sync (`manageExternalEntities`).

  CodeGen now introspects the **remote** schema of external-data-source entities and syncs their `EntityField` metadata — the remote analogue of how it already manages view-backed `VirtualEntity` fields from `INFORMATION_SCHEMA`. This removes the manual-field-definition limitation for external entities.
  - **`@memberjunction/core`**: the schema-introspection contracts (`ExternalObjectType` / `ExternalSchemaColumn` / `ExternalSchemaObject` / `ExternalSchemaDescriptor`) move here from the engine; `ExternalDataSourceReadRouter` gains abstract `IntrospectExternalSchema(externalDataSourceID, schemaName?, contextUser?, provider?)` — so build-time consumers reference them without a hard dependency on the engine/driver SDKs.
  - **`@memberjunction/external-data-sources`**: `ExternalDataSourceReadRouterImpl.IntrospectExternalSchema` resolves the driver and delegates to its `IntrospectSchema`.
  - **`@memberjunction/codegen-lib`**: a new `manageExternalEntities` / `manageSingleExternalEntity` pass (mirroring `manageSingleVirtualEntity`) introspects each external entity's remote object, maps native types to MJ types (`mapExternalNativeTypeToMJ` — best-effort across PostgreSQL/Snowflake/MongoDB, falling back to `nvarchar(MAX)`), and creates/updates/deletes `EntityField` rows, reusing the virtual-entity field machinery. Real PK info from introspection is honored (falling back to first-column-as-PK).

  The pass resolves the router via `MJGlobal.ClassFactory`, so it requires the EDS engine + the relevant driver to be loaded in the CodeGen process; when none is registered it logs a clear message and skips (no effect on non-external entities). Native-type→MJ mapping is best-effort and refined by the existing LLM field-decoration pass + review.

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

- e370816: External-schema introspection: relationships (foreign keys), PascalCase contract, and Postgres FK discovery.
  - **Relationships seam** — `ExternalSchemaObject` gains an optional, additive `Relationships?: ExternalSchemaRelationship[]`: referencing-side foreign-key descriptors with composite-key support via `ExternalSchemaRelationshipColumn` (`Column` → `ReferencedColumn` pairings, plus `ReferencedObject` / `ReferencedSchema` / optional constraint `Name`).
  - **PascalCase contract** — the whole introspection contract (`ExternalSchemaColumn` / `ExternalSchemaObject` / `ExternalSchemaDescriptor` / the new relationship types) now uses PascalCase members (`Name`, `NativeType`, `Nullable`, `IsPrimaryKey`, `Columns`, `Objects`, `Database`, …), matching MJ's convention for public/exported members (every other exported `@memberjunction/core` interface is PascalCase). The three shipped drivers and CodeGen's `manageExternalEntities` are updated accordingly; contained to the EDS subsystem.
  - **Postgres FK introspection** — the PostgreSQL driver now populates `Relationships` from `information_schema` (referential_constraints + key_column_usage paired via the unique-constraint position, so composite keys map correctly). MongoDB has no foreign keys, and Snowflake's `INFORMATION_SCHEMA` does not expose them reliably, so those leave `Relationships` empty.
  - **CodeGen FK consumption (baseline)** — `manageExternalEntities` now consumes the introspected `Relationships`: for each single-column FK whose referenced remote object is _also_ an imported external entity in the same data source, it sets the FK field's `RelatedEntityID` + `RelatedEntityFieldName` + `IsSoftForeignKey`, then a second `manageEntityRelationships` pass materializes them into `EntityRelationship` records (the external FKs are processed after the main relationship pass, so they get their own). Composite FKs and references to non-imported objects are skipped with a log — that hardening is the follow-on. Verified end-to-end via CodeGen against a live Postgres source (an external `orders.customer_id → customers.id` FK becomes a Demo Customers → Demo Orders relationship). CodeGen also now loads the SQL Server / MySQL / Oracle driver packages so external entities backed by those sources can be introspected.
  - **Connection model** — confirmed (and unit-tested) that a single driver instance holds one connection pool per configured data source (`Map<dataSourceId, pool>`), so any number of independent connections per driver type is supported.

- e370816: Fix external-data-source single-record `Load` through the GraphQL transport (Explorer full-record forms).

  The generated single-record GraphQL query resolver ran `SELECT * FROM <baseView>` directly, which has no analogue for external-data-source entities — their data is proxied live from a remote system and no MJ view exists — so opening an external record's **full** form in Explorer failed (`InnerLoad returned false`), even though the grid (`RunView`) and the provider-level single-record `Load` already routed externally.
  - **`@memberjunction/server`**: new `ResolverBase.LoadExternalRecordByKey` loads an external record by primary key through a `BaseEntity` object, which the data provider dispatches to the external read router (the same path the grid uses), applying the same RLS gate and row post-processing (field decryption / datetime normalization) as the MJ-DB path.
  - **`@memberjunction/codegen-lib`**: the single-record resolver template now branches on `ExternalDataSourceID` — external entities call `LoadExternalRecordByKey`, while every MJ-DB entity keeps the identical `SELECT * FROM <baseView>` path (the branch is inert without the feature). Record-access audit logging (`AuditRecordAccess`) is preserved on the external branch.

  Verified end-to-end in Explorer against a live PostgreSQL source — the full read-only record form now renders the remote row.

- b18fcd0: Preserve external-data-source entities through CodeGen's metadata management.

  External-data-source entities (`Entity.ExternalDataSourceID` set) have no physical MJ table or view — their data is proxied live from a remote system — so CodeGen's `manage-metadata` pass would otherwise treat them as orphaned and prune them on every run, and never provision their fields. These guards are added, each the analogue of an existing `VirtualEntity` exclusion (found and fixed via an end-to-end CodeGen run against a live external source):
  - **Entity pruning:** `checkAndRemoveMetadataForDeletedTables` skips entities whose `ExternalDataSourceID` is set via a single, dialect-agnostic code guard (the analogue of the `VirtualEntity` exclusion, kept in code rather than the per-dialect filter so it applies uniformly to SQL Server and PostgreSQL). Such entities always appear in `vwEntitiesWithMissingBaseTables` (no base table in `INFORMATION_SCHEMA`). The guard alone was firing as a no-op because that view is a `SELECT e.*` whose cached column list predated `ExternalDataSourceID` — so the v5.42 migration **recreates `vwEntitiesWithMissingBaseTables`** (re-expanding `*`) solely to re-expose the column to the guard. The view stays semantically unchanged — a pure "missing base table" detector — and the exclusion lives only in the code guard, not duplicated in the view.
  - **Field pruning:** the `spDeleteUnneededEntityFields` stored proc (re-created in the v5.42 migration) excludes external-data-source entities, so their `EntityField` rows aren't deleted for being absent from the SQL catalog (`vwSQLColumnsAndEntityFields`).
  - **Field provisioning:** `manageExternalEntities` now refreshes the in-memory metadata cache before syncing fields. Without it, `EntityByName()` returned null for entities created/seeded after CodeGen's startup load and field sync was silently skipped — so external entities never got their introspected fields. This mirrors the existing refresh for config-created virtual entities.
  - **System-column ensuring:** `ensureCreatedAtUpdatedAtFieldsExist` skips external entities — they have no physical base table to add `__mj_CreatedAt/UpdatedAt/DeletedAt` columns to.

  The create-new-fields-from-schema and `spUpdateExistingEntityFieldsFromSchema` paths are unaffected — they INNER JOIN to the SQL catalog, which yields no rows for external entities.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [bc085e0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/server-bootstrap-lite@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/external-data-sources@5.45.0
  - @memberjunction/external-data-source-sqlserver@5.45.0
  - @memberjunction/external-data-source-mysql@5.45.0
  - @memberjunction/external-data-source-oracle@5.45.0
  - @memberjunction/external-data-source-postgres@5.45.0
  - @memberjunction/external-data-source-snowflake@5.45.0
  - @memberjunction/external-data-source-mongodb@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/postgresql-dataprovider@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/cli-core@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0
  - @memberjunction/config@5.45.0
  - @memberjunction/sql-dialect@5.45.0
  - @memberjunction/sql-parser@5.45.0

## 5.44.0

### Minor Changes

- 7279819: Fixes PostgreSQL lowercase-schema entity class names breaking mixed-case OpenApp builds.

### Patch Changes

- e315b2f: IS-A Relationship codegen patch
- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/server-bootstrap-lite@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/postgresql-dataprovider@5.44.0
  - @memberjunction/cli-core@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0
  - @memberjunction/config@5.44.0
  - @memberjunction/sql-dialect@5.44.0
  - @memberjunction/sql-parser@5.44.0

## 5.43.0

### Patch Changes

- d94275b: refactor(codegen-lib): multi-provider `SetupDataSource` + PostgreSQL pool symmetry

  **Why patch (not minor):** under the convention recent `@memberjunction/codegen-lib` entries
  follow (see `5.42.0` — minor for `2f225e4` / `b7092ca`, both of which carried SQL migrations;
  patch for `ded7a20`, which restructured `db-connection.ts` and added `getSqlConfig()` with no
  migration), the semver bump is driven by whether the change ships a DB migration or schema
  modification. This PR has no migration, no metadata changes, and no DB schema changes — it is
  a pure code refactor + new optional `codegenPool` knobs + a new abstract `SetupDataSource()`
  on the provider base. End-user behavior is unchanged when the new optional APIs / config keys
  aren't touched, and no external code depends on the new exports yet — so `patch` is consistent
  with the recent precedent.
  - `RunCodeGenBase.setupDataSource()` now dispatches via `MJGlobal.Instance.ClassFactory.CreateInstance(CodeGenDatabaseProvider, dbPlatform)` instead of a hard-coded `if (platform === 'postgresql')` switch. Adding a new platform is a single `@RegisterClass` registration — no orchestrator change.
  - `CodeGenDatabaseProvider` gains an abstract `SetupDataSource()` method; `SQLServerCodeGenProvider` and `PostgreSQLCodeGenProvider` own their respective implementations. The shared `DataSourceResult` interface moved to the base class.
  - New `Config/pg-connection.ts` mirrors `Config/db-connection.ts`'s shape for PostgreSQL: lazy + module-cached pool via `PGConnectionManager`, plus a `getPgConfig()` accessor. Eliminates the previous function-local `pg.Pool` that was rebuilt on every `setupDataSource()`.
  - New optional `codegenPool` config block (max, min, idleTimeoutMillis, connectionTimeoutMillis, statementTimeoutMs). When unset, underlying driver defaults apply — fully backwards compatible. `statementTimeoutMs` applies to both providers: it maps to mssql's `requestTimeout` and to PG's per-connection `statement_timeout` GUC.
  - PG env vars (`PG_HOST` / `PG_PORT` / `PG_DATABASE` / `PG_USERNAME` / `PG_PASSWORD`) are now resolved once in `DEFAULT_CODEGEN_CONFIG` and flow through `configInfo`. When a PG*\* env var differs from its `DB*\*`counterpart, a`logWarning`records which one is winning and which one was overridden — silent precedence was the cause of "I set DB_HOST but it's still connecting to localhost" reports during dev. The provider reads`configInfo.dbHost` etc. directly — no second env-resolution layer at the connection site.

  Documented in CLAUDE.md under "CodeGen Database Connections (SQL Server + PostgreSQL)".

- fe89e68: Post-merge follow-up to PR #2854 (`refactor(codegen-lib): multi-provider SetupDataSource + PostgreSQL pool symmetry`), addressing review feedback. Bug-fix scope only — no migration, no schema changes — so this is patch under the same convention PR #2854 followed.

  **Behavior fixes (silent regressions introduced by PR #2854):**
  - **PG\_\* env-var precedence regressed when `dbPlatform` was set only in `mj.config.cjs`.** `_resolveConnEnv()` keyed its PG\** check on `_IS_PG_DEFAULT`, which derives from `process.env.DB_PLATFORM` alone. A user who set `dbPlatform: 'postgresql'` in their `mj.config.cjs` (no `DB_PLATFORM` env var) and supplied the host via `PG_HOST` would silently connect to `localhost`. New helper `applyPlatformDependentEnvVars()` runs *after\* `mergeConfigs(DEFAULT_CODEGEN_CONFIG, userConfig)` to re-apply PG\*\* precedence to any field the user didn't explicitly set in `mj.config.cjs`, restoring the pre-refactor behavior (`process.env.PG_HOST ?? configInfo.dbHost`). Wired into both the module-load merge and `initializeConfig()`.
  - **SSL silently flipped on in `NODE_ENV=production`.** PR #2854's `buildPgConfig()` didn't set `SSL`, so `PGConnectionManager.Initialize()`'s `ssl: config.SSL ?? (process.env.NODE_ENV === 'production')` default kicked in — flipping codegen against non-SSL/locally-bridged PostgreSQL from off (the pre-refactor inline `pg.Pool` behavior) to on under any production shell. `buildPgConfig()` now passes `SSL: false` by default and exposes a new optional `codegenPool.ssl` knob (boolean or pg-ssl object) for callers that genuinely need SSL.
  - **`statement_timeout` GUC missed the verify-SELECT-1 connection.** The runtime `connect` listener was attached _after_ `PGConnectionManager.Initialize()` had already opened, used, and released the first physical connection for its `SELECT 1` health check. That first warm client gets reused later without the GUC. The fix carries the timeout via the libpq `-c statement_timeout=<ms>` startup option (new optional `PGConnectionConfig.Options` field, threaded into the `pg.Pool` config), so every backend honors it from query #1 — including the verify connection. The runtime listener is removed entirely; the connect-string path is both correct and simpler.

  **Warning hygiene:**
  - The PG*\*/DB*\* precedence `console.warn` is now de-duplicated across the
    module-load merge, the post-merge `applyPlatformDependentEnvVars` pass,
    and any subsequent `initializeConfig()` calls. Without de-dup, a single
    env-var divergence would emit 2–3 identical warnings; now it emits once
    per `<pgEnv>:<ssEnv>` pair per process. A module-level set tracks which
    pairs have already warned.

  **Doc / API clarity:**
  - `codegenPool` JSDoc + CLAUDE.md now spell out per-provider applicability: `statementTimeoutMs` is cross-platform; `max` / `min` / `idleTimeoutMillis` / `connectionTimeoutMillis` / `ssl` are PG-only today. Previously the docs claimed cross-platform application of pool-sizing knobs, but only `statementTimeoutMs` is wired into `buildSqlConfig()` — so a user setting `codegenPool.max: 50` for SQL Server was silently ignored.
  - Added a `KEEP IN SYNC` comment near `DEFAULT_CODEGEN_CONFIG` pointing to `applyPlatformDependentEnvVars`'s `overrides` table — the two share the same set of PG*\*/DB*\* env-var pairs and must be updated together.
  - Fixed JSDoc typo `@memberjunction/postgresql-data-provider` → `@memberjunction/postgresql-dataprovider`.

  **Test quality:**
  - `setupDataSource.test.ts` now exercises the actual `resolveCodeGenDatabaseProvider()` function the orchestrator delegates to, instead of re-implementing the factory call inline. The orchestrator's "not registered → throw with descriptive message" branch is now genuinely covered — previously the assertions would have kept passing even if the real method had drifted. The dispatch logic was extracted from `RunCodeGenBase.setupDataSource()` into a free function on `codeGenDatabaseProvider.ts` to make this possible without forcing the test to import the heavy `runCodeGen.ts` module.
  - New `db-connection.test.ts` covers the SQL Server `codegenPool.statementTimeoutMs` → `dbRequestTimeout` → 120000 precedence chain — previously only validated E2E. `buildSqlConfig` is exported for the test (sole production caller remains `MSSQLConnection()`).
  - New `applyPlatformDependentEnvVars.test.ts` covers the helper added by this PR: short-circuit on non-PG `dbPlatform`, PG\_\* override semantics, user-explicit precedence, non-numeric PG_PORT handling, and warning de-dup (single warning across multiple `initializeConfig()` calls). The function is exported solely for testing — production code only calls it internally.

  **`@memberjunction/postgresql-dataprovider`:** additive — `PGConnectionConfig` gains an optional `Options` field threaded into `pg.PoolConfig.options`. Existing consumers that don't set it see identical behavior.

- Updated dependencies [40eb4e0]
- Updated dependencies [fe89e68]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/postgresql-dataprovider@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/server-bootstrap-lite@5.43.0
  - @memberjunction/cli-core@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0
  - @memberjunction/sql-parser@5.43.0
  - @memberjunction/config@5.43.0

## 5.42.0

### Minor Changes

- 2f225e4: CodeGen + SS→PG converter type-correctness on PostgreSQL:
  - **codegen-lib / core / actions-base**: core + codegen type correctness on PostgreSQL, plus a
    PG-only migration repairing TypeScript that the SS→PG baseline conversion corrupted in
    GeneratedCode rows. _(migration → minor)_
  - **sql-converter**: never quote identifiers inside string literals during SS→PG conversion. _(code → patch)_

- b7092ca: PostgreSQL runtime correctness, found during fresh-DB PG end-to-end testing:
  - **codegen-lib**: clean MJAPI engine load on PostgreSQL — `AutoUpdatePath` written as a
    dialect-correct boolean literal, plus a PG-only migration removing orphan related-entity-name
    virtual EntityField rows whose column the generated PG base view never emits (these crashed
    EntityActionEngine / AI Credential Bindings / Scheduling with `column "..." does not exist`).
  - **open-app-engine**: app uninstall now deletes all FK-dependent metadata (Entity Field Values,
    Entity Settings) in dependency order and reports a real failure instead of swallowing errors
    into a false "success".
  - **postgresql-dataprovider**: dialect-correct per-field entity-search predicate (no `N'...'`
    literal prefix, no `ESCAPE` clause) — fixes `syntax error at or near "ESCAPE"` on live search.

### Patch Changes

- ded7a20: Install-pipeline + codegen-lib bug fixes surfaced during E2E testing.

  **Installer (`@memberjunction/installer`):**
  - **ConfigurePhase** — checkpoint resume no longer corrupts `.env` on restart. The resume path now reads-then-merges instead of re-writing empty defaults, so a partially-completed install can pick up where it left off without losing user-entered credentials.
  - **ConfigurePhase** — `syncEnvFieldsFromRoot()` now propagates `PG_HOST` / `PG_PORT` / `PG_DATABASE` / `PG_USERNAME` / `PG_PASSWORD` in addition to the SQL-Server-style `DB_*` keys, so a PostgreSQL install whose root `.env` uses PG-prefixed env vars keeps the MJAPI `.env` in sync on re-run.
  - **ConfigurePhase / DependencyPhase** — `tagToNpmVersion()` does strict semver validation and falls back to `latest` for non-semver tags, so branch refs like `feature/some-branch` no longer get passed to `npm install --tag` (npm interprets those as GitHub shorthand and ssh-clones).
  - **DatabaseProvisionPhase** — `mj-db-setup.sql` skips `CREATE LOGIN`, `CREATE USER`, `ALTER ROLE`, and `GRANT EXECUTE` when the configured DB user is a SQL Server built-in sysadmin (`sa`). `isBuiltInSysadmin()` guard added with 5 unit tests.
  - **MigratePhase** — migration timeout is now configurable via the `MJ_INSTALL_MIGRATE_TIMEOUT_MIN` env var, with an accurate error message on timeout.
  - **PreflightPhase + DatabaseProvisionPhase** — both phases now honor the actual `.env` target path during connectivity preflight, reading `PG_HOST` / `PG_PORT` first then falling back to `DB_HOST` / `DB_PORT`. Matches `codegen-lib`'s `DEFAULT_CODEGEN_CONFIG` precedence so a PG `.env` doesn't yield a false-negative "missing credentials" warning.
  - **models/InstallConfig** — accept user-facing `AuthProviderValues` key shapes (`ClientID` / `TenantID` for entra, `Domain` / `ClientID` for auth0) and add a legacy-alias compat layer so existing camelCase `install.config.json` files (`dbUrl` / `codeGenLogin` / `msalWebClientId` / etc.) keep working alongside the new PascalCase shape.

  **CodeGen-lib (`@memberjunction/codegen-lib`):**
  - **`Config/db-connection.ts`** — mssql config is now built lazily inside `MSSQLConnection()` instead of destructured at module load. The previous behavior captured empty defaults before `initializeConfig()` populated them, producing `"config.server property is required"` at codegen time. The exported mutable `sqlConfig` `let` was refactored into a `getSqlConfig()` accessor function (no exposed mutable storage). JSDoc explicitly clarifies the file is SQL-Server-only.
  - **`Config/config.ts`** — schema-validation failures in `initializeConfig()` now surface via `LogError`. A visible error beats a silent empty `configInfo` plus a downstream `"config.server"` crash.
  - **`runCodeGen.ts`** — single consumer updated to use the new `getSqlConfig()` accessor instead of importing `sqlConfig` directly.

- 6ac8ca4: feat(integration): v2 integration framework + unified connector set (GrowthZone, OpenWater, ORCID, PropFuel, Path LMS)

  Consolidated integration-v2 work — framework hardening + five connectors — proven end-to-end via the
  GraphQL stand-up path (clean DB, CreateConnection → ApplyAll → StartSync) on SQL Server.

  **Integration core (`integration-engine`, `integration-engine-base`, `integration-schema-builder`):**
  - Deterministic §4 content-hash identity stamp for keyless rows (stable storage key + idempotent re-sync).
  - Door-before-child dependency ordering derived from soft-FK `parentObjectName`/`ReferencedType` — children
    land in one pass (no ZERO_PARENTS, no second-sync self-heal).
  - Adaptive rate-limit hooks (`RateLimitAcquire`/`Report`/`MaxConcurrency`) on `FetchContext`.
  - Shared `auth-helpers` (`OAuth2TokenManager`); `KeySerialization`/`RecordFlatten` committed (were
    imported-but-untracked — fresh clones could not build); `IntegrationEngineBase.SeedForTesting` for
    offline replay harnesses.

  **Schema correctness + sizing (`integration-engine`, `integration-schema-builder`):**
  - `json`/`text`/`array`/`object` and unsized strings map to `NVARCHAR(MAX)`/unbounded text instead of
    being collapsed to `nvarchar(255)` — a nested-array JSON or long field routinely exceeds 255 and was
    dropped at sync time (OpenWater `Program.rounds` went from **0** rows to all of them). Bounded scalar
    strings keep a small, space-efficient size (255 floor; declared length + headroom when the source
    reports one; PK strings capped at the dialect index-key limit). Soft-PK columns are emitted nullable.
  - String-overflow is **skip-and-surface** (`STRING_OVERFLOW_SKIPPED` SyncWarning via the new
    `StringOverflowError`), not truncate or fail-the-batch.
  - **Active-only materialization (phantom-skip):** `buildSourceSchemaFromPersistedRows` materializes only
    `Status='Active'` objects/fields — no empty phantom tables, no wasted per-entity CodeGen/advancedGen cost.

  **StartSync honesty (`server`):**
  - `IntegrationStartSync` no longer returns optimistic `{Success:true, RunID:null}` for fast/no-op syncs;
    it resolves the run by recency over a bounded poll (real `RunID`), and returns `Success:false` with a
    message when no run record appears.

  **Soft-PK config cache (`codegen-lib`):**
  - `RunInProcess` invalidates `ManageMetadataBase`'s soft-PK/FK config cache per in-process run — the
    path-keyed cache went stale in the long-lived MJAPI RSU CodeGen path ("No primary key found" → entity
    never created → 0 rows synced until restart). Deterministic; the CLI `Run()` path is unchanged.

  **Unified connector set (`integration-connectors`):**
  - **GrowthZone** — OAuth2, 38 objects, idempotency + probe-amended pagination metadata.
  - **OpenWater** — 25 objects, OpenAPI-complete.
  - **ORCID** — 12 per-record objects, public-API live-verified.
  - **PropFuel** — file-feed slice (rich REST API documented out-of-scope).
  - **Path LMS (Blue Sky eLearn)** — GraphQL Reporting API, pull-only; GraphQL over `/graphql`, two-step
    app-credential → bearer auth; credential-free discovery from the public SpectaQL schema (84 record
    types / 1175 fields); per-object `AccessPath` walks the 16 GraphQL query doors to leaf records;
    content-hash idempotency.
  - All five validated under the v2 architecture (RealityProbe / completeness-diff / T12 idempotency).

  **Migration + metadata (additive schema → minor):** ships forward migration(s) + integration metadata
  seeds; additive only — no column drops, narrowing, renames, or new required params — backward-compatible
  **minor** per the publish-then-no-breaking-changes policy.

- 34152e1: Pluggable mj CLI with AI agent and automation friendly output: new cli-core package (BaseCLIPlugin + runtime host), json formatting for machine readable output and two tier progressive disclosure. with per-command runtime/timeout hints, and a fix for sync/push/pull hanging on DB-pool teardown after emitting results
- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
- Updated dependencies [34152e1]
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/server-bootstrap-lite@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/postgresql-dataprovider@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/cli-core@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0
  - @memberjunction/config@5.42.0
  - @memberjunction/sql-dialect@5.42.0
  - @memberjunction/sql-parser@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).

### Patch Changes

- a69b0fa: Fix CodeGen SP generation for PK-only entities, fix mj sync push exit code on failure, and use GetSystemUser for API Key scope checks
- Updated dependencies [8fd6f59]
- Updated dependencies [1e81848]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/server-bootstrap-lite@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/postgresql-dataprovider@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/config@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0
  - @memberjunction/sql-parser@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/server-bootstrap-lite@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/config@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/postgresql-dataprovider@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/sql-parser@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/postgresql-dataprovider@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/server-bootstrap-lite@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/config@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1
  - @memberjunction/sql-parser@5.40.1

## 5.40.0

### Patch Changes

- 804f9f6: Security audit fixes: parameterize SQL queries in GraphQL resolvers to prevent injection, validate entity read permissions on query execution, centralize permission logic in UserCanRun with recursive dependency checks, and fix UUID/multi-provider compliance violations.
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/server-bootstrap-lite@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/postgresql-dataprovider@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/config@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/sql-parser@5.40.0

## 5.39.0

### Patch Changes

- db4addf: feat(integration): Integration Framework Expansion — schema + metadata-driven CRUD base class, generated layer, cross-dialect hardening, and field-mapping cache

  End-to-end increment expanding the integration framework: new per-operation write metadata on the schema, a generic metadata-driven CRUD base class, the regenerated entity/GraphQL/form layers that expose it, plus the cross-dialect (PostgreSQL + SQL Server) bug fixes and a field-mapping performance cache found while proving it live.

  **Schema (v5.39.x migration)**
  - `IntegrationObject`: explicit per-operation write columns — `CreateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `UpdateAPIPath`/`Method`/`BodyShape`/`BodyKey`/`IDLocation`, `DeleteAPIPath`/`DeleteIDLocation`. The legacy `WriteAPIPath`/`WriteMethod` are kept one release as deprecated aliases.
  - `IntegrationObject`: `IncrementalWatermarkField` — vendor cursor/timestamp field name driving the incremental sync filter.
  - `IntegrationObject` + `IntegrationObjectField`: `MetadataSource` enum `{Declared, Discovered, Custom}` — provenance for merge precedence in `IntegrationSchemaSync`.

  All schema changes are additive (new nullable fields + a new enum field) — no existing field is removed, renamed, or narrowed — so the bumps are **minor**.

  **Engine / base class (`@memberjunction/integration-engine`)**
  - `ExternalFieldSchema`: add `IsPrimaryKey` (distinct from `IsUniqueKey`). Fixes an `IntrospectSchema` bug where `IsPrimaryKey` was incorrectly mapped from `IsUniqueKey` — an object can have multiple unique fields but only one primary key.
  - `BaseRESTIntegrationConnector`: new `TransformRecord` hook — optional per-record customization seam between `NormalizeResponse` and `ToExternalRecord` (default identity); override for vendor-specific record-level shape changes.
  - `BaseRESTIntegrationConnector`: generic metadata-driven CRUD — `CreateRecord`/`UpdateRecord`/`DeleteRecord`/`GetRecord` read the per-operation columns and execute generically. Concrete connectors override only when an API is genuinely idiosyncratic. Replaces the hand-rolled write logic previously duplicated across every concrete connector.
  - `FieldMappingEngine`: cache compiled `custom`-transform expressions instead of recompiling `new Function` once per field per record. A batch of N records sharing an expression compiles it once and executes the cached function N times, dropping per-record cost from `O(compile + execute)` to `O(execute)`. The cache stores a typed `CompiledExpression = (value, fields) => unknown` (no weak typing), caches compile failures too (a malformed expression is compiled once and the resulting `Error` re-thrown from cache per record, leaving `OnError` `Fail`/`Null`/`Skip` semantics unchanged), and is bounded by `MJLruCache` (1000-entry default) since the owning `IntegrationEngine` is a process-lifetime singleton.

  **Generated layer (CodeGen for the v5.39.x migration)**
  - `@memberjunction/core-entities` — `IntegrationObjectEntity` / `IntegrationObjectFieldEntity` gain strongly-typed accessors for the per-operation write columns, `IncrementalWatermarkField`, and the `MetadataSource` enum (`'Declared' | 'Discovered' | 'Custom'`).
  - `@memberjunction/server` — regenerated resolvers / GraphQL types expose the new fields.
  - `@memberjunction/ng-core-entity-forms` — regenerated `MJ: Integration Objects` / `MJ: Integration Object Fields` forms render the new fields.

  **Cross-dialect hardening (PostgreSQL + SQL Server)**

  Bugs found and fixed while proving the framework end-to-end on both dialects with live generated actions:
  - `@memberjunction/codegen-lib` — PostgreSQL CRUD generation emitted the primary-key column twice for composite-PK entities, so association/junction tables never synced on PG; `PostgreSQLCodeGenProvider` now treats a multi-column PK as strategy-handled. Soft-PK/FK application uses dialect-aware identifier quoting and boolean literals (`this.dialect.QuoteIdentifier` / `BooleanLiteral`) so the pass runs correctly on PostgreSQL.
  - `@memberjunction/server` — wired the PostgreSQL branch of the in-process CodeGen runner (`RuntimeSchemaManager.SetCodeGenRunner`) that previously existed only for SQL Server, so runtime schema sync no longer falls back to a hang-prone child process on PG. `IntegrationDiscoveryResolver` entity/field-map creation is now create-or-reuse (idempotent on re-apply), and its idempotency + operational list reads use `BypassCache` so create-vs-update decisions read committed state.
  - `@memberjunction/integration-engine` — `MatchEngine.FindRecordMapEntry` and the bulk record-map load now read committed state (`BypassCache`), fixing duplicate-create after a direct-DB change; watermark save/load is idempotent to avoid a transaction-abort on retry. `LoadRunConfiguration` and every remaining operational decision-read — the upsert-by-identity record-map lookup, field-maps, the full-vs-incremental gate, write-back external-id lookup, orphan-sweep, and orphaned-run resume — now also `BypassCache`. This closes a Postgres-only gap where a freshly-toggled entity-map `Configuration` (e.g. enabling partition/Merkle reconcile) was read stale → the ChangeToken rollup was silently never written on PG, and removes the broader read-stale-then-decide bug class so the read-your-own-writes pipeline always decides from committed state on both dialects.
  - `@memberjunction/core-actions` — the generated integration-action executor used stale entity names (`'Integrations'`, `'Company Integrations'`); corrected to `'MJ: Integrations'` / `'MJ: Company Integrations'` so `List`/`Get` invoke successfully.
  - `@memberjunction/core-entities-server` — declares its previously-undeclared `@memberjunction/integration-pk-classifier` dependency (used by the server-side LLM PK-detection callback), fixing the missing-dependency check; covers the integration server-entity behavior (`MJCompanyIntegrationEntityServer`, `IntegrationLLMPKCallback`).
  - Multi-provider safety — the post-pipeline metadata `Refresh()` calls in `IntegrationDiscoveryResolver` and `MJCompanyIntegrationEntityServer` now refresh the request's own provider (`provider ?? new Metadata()`) instead of the global default, satisfying the `MultiProviderCompliance` gate and refreshing the correct cache under a non-default provider.
  - Dialect layer (`@memberjunction/sql-dialect`) — statement splitting for runtime schema migrations is now a dialect concern: `SplitStatements` (naive `;`-split on the base, dollar-quote-aware override on PostgreSQL so `DO $$…$$` blocks stay intact) instead of living in the schema-engine runtime.

- Updated dependencies [26761b8]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [eaee99f]
- Updated dependencies [2d1b4e1]
- Updated dependencies [3c53858]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [8c39dd9]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [a2aecc7]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/postgresql-dataprovider@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/server-bootstrap-lite@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/config@5.39.0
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

- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/sql-parser@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/server-bootstrap-lite@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/postgresql-dataprovider@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0
  - @memberjunction/config@5.38.0

## 5.37.0

### Minor Changes

- baf3032: Add UNIQUE constraints to 17 pure junction tables in `__mj` so duplicate natural-key pairs fail loudly instead of silently accumulating. `__mj.Entity` has long had `UQ_Entity_Name` protecting its natural key, but the closely-related junction tables (ApplicationEntity, UserApplicationEntity, ActionLibrary, AIAgentArtifactType, AIModelAction, APIKeyApplication, AuthorizationRole, ComponentDependency, ComponentLibraryLink, EmployeeRole, EmployeeSkill, EntityAction, EntityCommunicationMessageType, FileEntityRecordLink, QueryPermission, ActionAuthorization, ActionContext) had no equivalent enforcement — CodeGen's blind `INSERT` paths and other writers could (and did, in production) accumulate semantic duplicates when input gating failed (entity delete/recreate cycles, parallel CodeGen runs, manual bootstrap scripts). Migration assumes the affected tables are free of duplicate `(FK1, FK2)` pairs before running; verified zero dups on the reference environment but databases with pre-existing duplicates must dedup before applying. Tightening change — writes producing duplicates now error rather than silently succeed.

### Patch Changes

- Updated dependencies [464f30c]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/server-bootstrap-lite@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/sql-parser@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/postgresql-dataprovider@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/config@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- e215af2: Stop related-entity grid panels in generated forms from fetching data on form open, and decouple panel-height persistence from expansion state.
  - `IsSectionExpanded()` now honors the collapsed default seeded by `initSections()` instead of falling back to the global expanded default, and the entity data grid defers its auto-load decision one microtask so a later `[AllowLoad]="false"` binding is applied before the load check runs.
  - Fixed the underlying bug where persisting a panel's height silently marked the section expanded: a `ResizeObserver` fired on initial measurement and `updateSectionState` merged `DEFAULT_SECTION_STATE` (`isExpanded: true`) into a height-only write, so on the next form open that persisted value won over the seeded collapsed default. `FormSectionState.isExpanded` is now optional (`undefined` = no explicit user choice), `updateSectionState` no longer seeds the default, and the `ResizeObserver` skips its initial fire and only persists while expanded.
  - Related-entity grids now lazy-load via an `IntersectionObserver` in `ExplorerEntityDataGridComponent`: a grid fetches only once its host scrolls into view, so off-screen and collapsed panels never fire a `RunView` on form open.
  - CodeGen now seeds all field panels expanded by default (except System Metadata), with related-entity grids collapsed. **Visible UX change:** generated forms that previously opened with related-entity sections expanded will now show those sections collapsed. Regenerate forms to pick up the new defaults.

- Updated dependencies [1c0fce9]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server-bootstrap-lite@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/postgresql-dataprovider@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/config@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0
  - @memberjunction/sql-parser@5.36.0

## 5.35.0

### Patch Changes

- 207cba4: Scope the Developer delete-permission grant migration to the `__mj` schema so it never touches customer-defined schemas, and flip CodeGen's default `CanDelete` for the Developer role to `true` so newly registered entities ship with the Developer role's full CRUD permissions.
- ac4b9a5: **Multi-tenant switching** (`@memberjunction/global`, `@memberjunction/ng-explorer-core`): Add `TenantChanged` event type to `MJEventType`. Add `clearCacheByPredicate()` on `ComponentCacheManager` for selective tenant-scoped cache clearing. Add `ClearComponentCache()` and `ReloadAllTabs()` on `TabContainerComponent` — destroys cached components and reloads the active tab immediately (inactive tabs reload lazily). Shell subscribes to `TenantChanged` with two-phase protocol: `TenantChanging` shows the loading screen, `TenantChanged` reloads tabs and hides it. Loading screen CSS made `position: fixed` with `z-index: 99999` to fully cover viewport during switches.

  **Open App fixes** (`@memberjunction/open-app-engine`): Make `mj app upgrade` idempotent when already at target version. Allow mixed-case schema names in Open App manifest validation.

  **CodeGen fix** (`@memberjunction/codegen-lib`): Emit `override` modifier on generated `Save()` method to satisfy strict TypeScript when entity subclasses override the base `Save()`.

  **AI Agents dashboard** (`@memberjunction/ng-dashboards`): Fix category filter not filtering results, make category filter extraction defensive, fix Reset Filters button. Rename Actions `ExecutionMonitoringComponent` to avoid name collision with dashboards package.

  **Scheduling** (`@memberjunction/server`): Warn loudly when a scheduled job is configured to run more often than every 5 minutes.

  **Palette** (`@memberjunction/ng-ui-components`): Add ARIA labels to icon-only buttons in dialogs and slides for accessibility compliance.

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/server-bootstrap-lite@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/postgresql-dataprovider@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/config@5.35.0
  - @memberjunction/sql-dialect@5.35.0
  - @memberjunction/sql-parser@5.35.0

## 5.34.1

### Patch Changes

- 16e799c: no migration/metadata
- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/postgresql-dataprovider@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/server-bootstrap-lite@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/config@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1
  - @memberjunction/sql-parser@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- 003317f: Add `EntityField.IsComputed` flag to distinguish SQL Server computed columns and PostgreSQL generated columns from view-only virtual columns. Both flavors continue to be flagged `IsVirtual = 1`, so every existing IsVirtual consumer (sproc generation, GraphQL input types, IS-A inheritance, RLS, form generation) is unchanged. The new flag refines base-view JOIN-target selection in CodeGen — when an FK's related Name Field is `IsComputed = 1`, the generated view joins to the related entity's base table instead of its view, avoiding unnecessary view materialization and unblocking self-referencing FKs whose Name Field is computed. Includes the SQL Server migration that adds the column, extends the `vwSQLColumnsAndEntityFields` metadata view, and updates `spUpdateExistingEntityFieldsFromSchema` to sync the flag from the catalog. The CodeGenLib PostgreSQL provider's pending-fields query already projects `IsComputed`; the corresponding PG view + sproc updates and the PG migration counterpart are produced by the version build / release pipeline (SQLConverter + pg-migrate skill) and are not included here. After deploying, run CodeGen once to repopulate `IsComputed` and regenerate base views that depend on entities with computed Name Fields.
- 5d6110f: Fix `generateInsertFieldString` silently dropping primary-key columns from generated `spCreate` statements for tables with composite primary keys or single non-UUID primary keys (e.g. string `Code` keys). The metadata discovery query hardcodes `AllowUpdateAPI=0` for every PK column — semantically correct for UPDATE (PKs aren't updatable via the API) but the CREATE-side filter was reading the same flag to decide what goes into the INSERT, which incorrectly stripped PKs the caller is _required_ to supply on create. Added an `isCallerSuppliedPK` exception that keeps PK columns in the INSERT when they're neither auto-generated (no IDENTITY, no UUID-with-default) nor explicitly excluded via `excludePrimaryKey=true`. The four other skip clauses (`excludePrimaryKey`, `autoGeneratedPrimaryKey`, `IsVirtual`, `AutoIncrement`) are unchanged — IDENTITY and UUID-with-default PKs are still stripped via their own dedicated clauses, and non-PK `AllowUpdateAPI=false` columns (audit timestamps, etc.) are still stripped because the new exception only fires when `IsPrimaryKey=true`. The `AllowUpdateAPI=0` metadata flag is left untouched — it correctly encodes "no API updates" for the UPDATE-side codegen. Five regression tests added covering composite PK, single non-UUID PK, and three canaries (IDENTITY PK omission, UUID-with-default PK omission, non-PK audit-column omission).
- 0caffca: Emit `override` modifier on CodeGen-generated `Delete()`. Consumers compiling with `noImplicitOverride: true` were hitting TS4114. Compile-time-only; no runtime change. Fixes #2588
- 1b258e6: Don't append ';' to logged SQL ending with a T-SQL 'GO' batch separator — 'GO;' is invalid in SSMS/sqlcmd.
- 6d8ee1a: no migration
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/config@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/postgresql-dataprovider@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sql-parser@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/server-bootstrap-lite@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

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

### Patch Changes

- 95eb27e: fix delete SP cascade updates to pass \_Clear flag for tolerant update SPs, preventing FK constraint violations when deleting conversations and other entities with nullable FK references (patch)
- 8836d2d: Add enum/value-list detection for databases without CHECK constraints — deterministic pre-filter gates identify candidate columns, LLM verdicts are emitted in additionalSchemaInfo Fields[], and CodeGen consumes them to populate EntityFieldValue rows (patch)
- af7180f: Disable view self-join for virtual NameField across all CodeGen providers. Flip `canSelfJoinViewForVirtualNameField()` default to `false` and drop the now-redundant PostgreSQL override; SQL Server already cannot support the self-reference because the base view emitter uses `DROP VIEW` then `CREATE VIEW` and SQL Server resolves view-body references at parse time. Behavior is unchanged for all currently emitted views.
- c8039b3: Make the CodeGen SQL request timeout configurable via `dbRequestTimeout` in `mj.config.cjs` or the `MJ_CODEGEN_REQUEST_TIMEOUT` environment variable. Default behavior is unchanged (120000ms); the config-file field name matches MJCLI's existing `dbRequestTimeout` so a single value covers both `mj migrate` and `mj codegen`.
- b0329f6: PG: JSON-arg CRUD sprocs for wide entities + Bug 5 four-pass fix + codegen lookup fixes (#2552)
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [f94ebd6]
- Updated dependencies [7add405]
- Updated dependencies [b0329f6]
- Updated dependencies [7716c98]
- Updated dependencies [fad046c]
  - @memberjunction/core@5.33.0
  - @memberjunction/generic-database-provider@5.33.0
  - @memberjunction/postgresql-dataprovider@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/server-bootstrap-lite@5.33.0
  - @memberjunction/sql-parser@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0
  - @memberjunction/config@5.33.0

## 5.32.0

### Minor Changes

- ef8f900: All nullable fields have \_Clear

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/server-bootstrap-lite@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/postgresql-dataprovider@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/config@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-dialect@5.32.0
  - @memberjunction/sql-parser@5.32.0

## 5.31.0

### Minor Changes

- 9457655: lift CRUD-routine generation to the base class via new SQLDialect abstractions (IsNull, ParameterRef, ParameterDefault, NullLiteral, EmptyUUIDLiteral) so SP generation logic lives once and dialects override only what's syntax-specific
- 3c5176f: Bring MJ to a state where it runs end-to-end on PostgreSQL — including managed PG services (RDS, Aurora, Cloud SQL, Azure) — on a developer machine and in self-hosted environments.

  **Runtime (`@memberjunction/postgresql-dataprovider`):** new `autoQuoteIdentifiers` tokenizer in `ExecuteSQL` auto-quotes mixed-case identifiers in raw SQL (PascalCase columns, `vw*` views) so hand-written queries from MJ resolvers, engines, and dashboards work on PG without per-call quoting. Conservative — only quotes PascalCase or lowercase-first identifiers preceded by `.` (object refs). 30 new tokenizer tests covering keywords, dollar-quoted blocks, positional `$N` params, string literals, `[bracketed]` SQL Server identifiers, and the regression cases from Memory Manager and ConversationEngine flows.

  **Converter (`@memberjunction/sql-converter`):** `quoteAsAliases` regex made case-insensitive on the `AS` keyword (caught the `vwEntityPermissions.RoleName` alias case-fold bug). `SequenceDeduplicator` now auto-detects and fixes EntityField sequence collisions as a post-conversion step. Heavy regression tests gated behind `process.env.CI === 'true'` (with `CI_HEAVY_REGRESSION=true` opt-out for nightly) — pg-migrations.yml workflow already does the equivalent gate at the workflow level.

  **CodeGen (`@memberjunction/codegen-lib`):** CodeGen audit SQL output now routes to `migrations-pg/v5/` when `dbPlatform=postgresql` (was always going to `migrations/v5/`).

  **CLI (`@memberjunction/cli`):** consumes published Skyway 0.6.0 multi-dialect packages (`skyway-core`, `skyway-sqlserver`, `skyway-postgres`).

  **Managed-PG support:** historical PG migrations rewritten to drop the `pg_cast` UPDATE that required superuser, with INSERT VALUES tuples / WHERE-comparisons / CHECK constraints rewritten to use BOOLEAN literals (`TRUE`/`FALSE`) directly. 50 files touched in the companion `pg-migration-files` PR; 10,967 INSERT tuples + 3,510 comparisons + 9 CHECK constraints fixed.

  The actual PG migration content — v5.0 baseline + every V\*.pg.sql for v5.0–v5.30 — ships in the companion `pg-migration-files` PR. The two PRs merge together.

  See `migrations-pg/TESTING_GUIDE.md` for the verification strategy used during this PR's development (per-migration audit, schema dump diff, snapshot scripts, autoQuoter coverage).

- 132ce24: Fix CodeGen dropping primary-key columns from `spCreate` INSERT statements for tables with composite (multi-column) primary keys. The existing single-PK uniqueidentifier workaround that re-injects the PK column into the generated INSERT was gated on `entity.PrimaryKeys.length === 1`, so composite-PK tables fell through to the else branch which only built the SELECT-back clause. Combined with metadata sync setting `AllowUpdateAPI=0` on every PK column (and `generateInsertFieldString` filtering on `!ef.AllowUpdateAPI`), every PK column was filtered out of the INSERT, producing broken stored procs that fail at runtime with `NOT NULL` violations on the missing PK columns. Both SQL Server and PostgreSQL providers now re-inject all PK columns and parameters into the INSERT column/value lists when `PrimaryKeys.length > 1`, mirroring what the single-PK branch already does for one key.

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- e545a51: tolerant spCreate/spUpdate signatures - SPs now accept NULL for non-required params with ISNULL merge semantics on update and \_Clear companions for nullable columns with non-NULL defaults
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/config@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/postgresql-dataprovider@5.31.0
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sql-parser@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/server-bootstrap-lite@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/config@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/postgresql-dataprovider@5.30.1
- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sql-parser@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/server-bootstrap-lite@5.30.1

## 5.30.0

### Patch Changes

- 8980b38: fix(codegen): native geo-field detection ignores virtual fields; relax strictTemplates on generated forms
  1. **Native geo-field detection now excludes virtual fields.** The view-introspection pass synthesizes virtual `__mj_Latitude`/`__mj_Longitude` EntityField rows that an in-file UPDATE intentionally tags with `ExtendedType=GeoLatitude/Longitude` (so downstream consumers can introspect them as geo data — by design). Without this fix, the native-vs-JOIN view-shape detector mistook those tags for real native table columns on the next CodeGen run, switched to native-path DDL, and tried to `SELECT e.__mj_Longitude FROM dbo.<Table> e` — column doesn't exist on the table, view CREATE fails. Because CodeGen drops the existing view before recreating, the failed CREATE left the entity with no view at all, cascading into broken stored procs. Detection now enforces the precondition the native path requires: `ExtendedType=Geo*` AND `IsVirtual=false`. Virtual rows stay tagged for downstream consumers; they just no longer mislead the table-vs-JOIN switch, so geo-eligible entities correctly fall through to the LEFT JOIN against `vwRecordGeoCodes`.
  2. **`strictTemplates: false` on `@memberjunction/ng-core-entity-forms`.** Forms in that package are emitted by CodeGen, one per entity. Supertype entities with many inbound FKs (Salesforce User, Account, Contact frequently exceed 1000) generate a single template with one `<mj-collapsible-panel>` per related entity. With `strictTemplates: true`, Angular generates a Type Check Block representing the whole template as one TypeScript expression — at ~150+ panels the TCB exceeds TypeScript's expression-complexity limit (TS2563 "Excessive complexity in this expression"), failing the build. Type safety on these templates is guaranteed by CodeGen construction (bindings come from the same metadata that generates the component class), so the trade is acceptable to remove the form-generator's hard scale ceiling. Runtime behavior, render perf, and bundle size are unchanged.

- fe35537: Scope CodeGen Pass 2 entity field management to changed entities. Adds optional `@EntityIDs` (comma-delimited UUID list) parameter to `spDeleteUnneededEntityFields` and `spUpdateExistingEntityFieldsFromSchema`; adds `--forced-advanced-gen` CLI flag for bypassing scoped behavior in regression testing.
- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [366e646]
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/server-bootstrap-lite@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/postgresql-dataprovider@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/config@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-dialect@5.30.0
  - @memberjunction/sql-parser@5.30.0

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
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/server-bootstrap-lite@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/sql-parser@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/postgresql-dataprovider@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/config@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- 0779734: fix(codegen): whitelist LLM-supplied codeType against CK_EntityField_CodeType

  Advanced Generation's Form Layout + Virtual Entity Decoration prompts occasionally return `codeType` values outside the six the DB's `CK_EntityField_CodeType` CHECK constraint allows (`CSS`, `HTML`, `JavaScript`, `SQL`, `TypeScript`, `Other`) — e.g. `Python`, `Markdown`, `javascript` (wrong case). Because `applyFieldCategories` batches every field's UPDATE for an entity into one execution, a single bad value previously aborted the entire batch, losing all the AI-assigned categories, display names, and extended types for that entity.

  Adds a runtime whitelist (`sanitizeCodeType`) at the single point where `CodeType` is written. Out-of-enum values are coerced to `Other` and logged so prompt drift stays visible instead of silently failing at the DB. Both the regular entity pipeline and the VE decoration pipeline converge on `applyFieldCategories`, so one choke point covers both paths.

  Also tightens the `CodeGen: Form Layout Generation` and `CodeGen: Virtual Entity Field Decoration` prompt templates with an explicit case-sensitive strict-enum directive and an explicit fallback-to-`Other` rule for any other language.

- 1d62875: feat: bidirectional sync engine, HubSpot/YM connector improvements, RSU #2239 fixes
  - Integration engine now respects SyncDirection (Pull/Push/Bidirectional) on entity maps
  - Push sync uses Record Changes to detect MJ-side modifications, reverse-maps fields, and calls connector CRUD methods
  - Separate Push watermarks tracked alongside Pull watermarks
  - New IntegrationWriteRecord GraphQL mutation for ad-hoc writes to any connector
  - HubSpot: 130 objects with full field metadata; association CRUD via v4 PUT/DELETE API; composite hs_object_id for association sync
  - YourMembership: 228 objects with accurate PKs across all endpoints; 400 errors now surfaced (not silently swallowed); DateTime.MinValue → null conversion
  - SchemaBuilder logs DDL history to \_\_mj_integration.SchemaHistory (separate schema, not surfaced as MJ Application)
  - IntegrationObject.IsCustom column added to distinguish static vs runtime-discovered objects
  - RSU #2239: in-process SQL execution for CodeGen (no sqlcmd dependency)
  - RSU #2239: RSU_RESTART_COMMAND env var override for non-PM2 environments
  - SQLServerDataProvider: incremental schema sync improvements

- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/postgresql-dataprovider@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/server-bootstrap-lite@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/config@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-dialect@5.28.0
  - @memberjunction/sql-parser@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/postgresql-dataprovider@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/server-bootstrap-lite@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1
  - @memberjunction/config@5.27.1
  - @memberjunction/sql-dialect@5.27.1
  - @memberjunction/sql-parser@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/sql-parser@5.27.0
  - @memberjunction/server-bootstrap-lite@5.27.0
  - @memberjunction/postgresql-dataprovider@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/config@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/sql-dialect@5.27.0

## 5.26.0

### Minor Changes

- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/server-bootstrap-lite@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/postgresql-dataprovider@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/config@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-dialect@5.26.0
  - @memberjunction/sql-parser@5.26.0

## 5.25.0

### Minor Changes

- 4f8e980: migration

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/server-bootstrap-lite@5.25.0
  - @memberjunction/sql-parser@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/postgresql-dataprovider@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/config@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-dialect@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/server-bootstrap-lite@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/postgresql-dataprovider@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/config@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-dialect@5.24.0
  - @memberjunction/sql-parser@5.24.0

## 5.23.0

### Minor Changes

- 44bc22b: JSONType strong typing system: adds JSONType, JSONTypeIsArray, and JSONTypeDefinition metadata.

### Patch Changes

- 247df16: Fix server-side RunView cache write asymmetry that caused repeated DB queries during metadata sync, add deterministic Nunjucks template parameter extraction via AST, support comma-delimited multi-value fields in validation, and redesign QueryPagingEngine to append paging directly instead of wrapping in CTEs (fixing ORDER BY on non-projected columns and apostrophe-in-comments bugs).
- 37dc301: Remove Kendo LayoutModule from CodeGen Angular form template, replace with angular-split
- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/postgresql-dataprovider@5.23.0
  - @memberjunction/server-bootstrap-lite@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0
  - @memberjunction/config@5.23.0
  - @memberjunction/sql-dialect@5.23.0
  - @memberjunction/sql-parser@5.23.0

## 5.22.0

### Patch Changes

- f2a6bec: Universal lazy loading via ClassFactory async API. Fixes HomeApplication being tree-shaken by moving lazy loading from consumer-specific retry patterns into ClassFactory itself with RegisterLazyLoader, CreateInstanceAsync, and GetRegistrationAsync. Lazy config now uses compound keys (BaseClassName::Key) to support any base class. Adds coverage audit to codegen to detect gaps.
- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/sql-parser@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/server-bootstrap-lite@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/postgresql-dataprovider@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/config@5.22.0
  - @memberjunction/sql-dialect@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/server-bootstrap-lite@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/postgresql-dataprovider@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/config@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-dialect@5.21.0
  - @memberjunction/sql-parser@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/postgresql-dataprovider@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/server-bootstrap-lite@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/config@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-dialect@5.20.0
  - @memberjunction/sql-parser@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/server-bootstrap-lite@5.19.0
- @memberjunction/ai@5.19.0
- @memberjunction/ai-core-plus@5.19.0
- @memberjunction/aiengine@5.19.0
- @memberjunction/ai-prompts@5.19.0
- @memberjunction/ai-provider-bundle@5.19.0
- @memberjunction/actions-base@5.19.0
- @memberjunction/actions@5.19.0
- @memberjunction/config@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/core-entities-server@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/postgresql-dataprovider@5.19.0
- @memberjunction/sql-dialect@5.19.0
- @memberjunction/sql-parser@5.19.0
- @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [48f7296]
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/sql-parser@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/server-bootstrap-lite@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/postgresql-dataprovider@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/config@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/sql-dialect@5.18.0

## 5.17.0

### Patch Changes

- 001fd3e: no migration
- Updated dependencies [4b6fd2a]
- Updated dependencies [9881045]
  - @memberjunction/sql-parser@5.17.0
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/postgresql-dataprovider@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/server-bootstrap-lite@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/config@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-dialect@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/postgresql-dataprovider@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/server-bootstrap-lite@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/config@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/sql-dialect@5.16.0
  - @memberjunction/sql-parser@5.16.0

## 5.15.0

### Patch Changes

- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/sql-parser@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/postgresql-dataprovider@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/server-bootstrap-lite@5.15.0
  - @memberjunction/config@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/sql-dialect@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/server-bootstrap-lite@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/postgresql-dataprovider@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/config@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/sql-dialect@5.14.0
  - @memberjunction/sql-parser@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/postgresql-dataprovider@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/server-bootstrap-lite@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0
  - @memberjunction/config@5.13.0
  - @memberjunction/sql-dialect@5.13.0

## 5.12.0

### Minor Changes

- 257512b: feat: Integration scheduled job type, YM/HubSpot connector improvements, CodeGen custom view refresh
  - Add ScheduledJobRunID FK to CompanyIntegrationRun and ScheduledJobID FK to CompanyIntegration (migration v5.12.x)
  - Add Integration Sync scheduled job type metadata
  - Pass contextUser through HubSpot credential loading for proper server-side data isolation
  - Make YM connector performance defaults (retries, timeouts, batch size, throttle) overrideable per Configuration JSON
  - CodeGen now auto-emits sp_refreshview for custom base views (BaseViewGenerated=false) so devs don't need to add it manually to migrations
  - BaseIntegrationPointAction scaffold for future write-back actions

- 1e5d181: migration

### Patch Changes

- 217bca4: no migration
- 21a04c1: Support per-schema entity package resolution in CodeGen for OpenApp multi-package distribution
- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [8ca8698]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/server-bootstrap-lite@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/postgresql-dataprovider@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/config@5.12.0
  - @memberjunction/global@5.12.0
  - @memberjunction/sql-dialect@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/postgresql-dataprovider@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/server-bootstrap-lite@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/config@5.11.0
  - @memberjunction/global@5.11.0
  - @memberjunction/sql-dialect@5.11.0

## 5.10.1

### Patch Changes

- a4ac83d: no migration
  - @memberjunction/ai@5.10.1
  - @memberjunction/ai-core-plus@5.10.1
  - @memberjunction/aiengine@5.10.1
  - @memberjunction/ai-prompts@5.10.1
  - @memberjunction/ai-provider-bundle@5.10.1
  - @memberjunction/actions-base@5.10.1
  - @memberjunction/actions@5.10.1
  - @memberjunction/config@5.10.1
  - @memberjunction/core@5.10.1
  - @memberjunction/core-entities@5.10.1
  - @memberjunction/core-entities-server@5.10.1
  - @memberjunction/global@5.10.1
  - @memberjunction/postgresql-dataprovider@5.10.1
  - @memberjunction/sql-dialect@5.10.1
  - @memberjunction/sqlserver-dataprovider@5.10.1
  - @memberjunction/server-bootstrap-lite@5.10.1

## 5.10.0

### Patch Changes

- f2df653: Add ExternalReferenceID column to AIAgentRun for cross-system run correlation and wire it through Skip proxy. Fix CodeGen validator duplicate generation and cleanup existing duplicates.
- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/postgresql-dataprovider@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/server-bootstrap-lite@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/config@5.10.0
  - @memberjunction/global@5.10.0
  - @memberjunction/sql-dialect@5.10.0

## 5.9.0

### Patch Changes

- f991f6d: Fix manifest generator to detect @RegisterClass in npm packages that only ship dist/ by falling back to scanning compiled JS files for \_\_decorate patterns
- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/postgresql-dataprovider@5.9.0
  - @memberjunction/server-bootstrap-lite@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0
  - @memberjunction/config@5.9.0
  - @memberjunction/sql-dialect@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/postgresql-dataprovider@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/server-bootstrap-lite@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/config@5.8.0
  - @memberjunction/global@5.8.0
  - @memberjunction/sql-dialect@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/server-bootstrap-lite@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/postgresql-dataprovider@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/config@5.7.0
  - @memberjunction/global@5.7.0
  - @memberjunction/sql-dialect@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/postgresql-dataprovider@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/server-bootstrap-lite@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/config@5.6.0
  - @memberjunction/global@5.6.0
  - @memberjunction/sql-dialect@5.6.0

## 5.5.0

### Minor Changes

- 6421543: migration

### Patch Changes

- bf2c142: no migration
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/server-bootstrap-lite@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/postgresql-dataprovider@5.5.0
  - @memberjunction/sql-dialect@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/config@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/config@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/server-bootstrap-lite@5.4.1

## 5.4.0

### Patch Changes

- c9a760c: no migration
- Updated dependencies [c9a760c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/server-bootstrap-lite@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/config@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/config@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/server-bootstrap-lite@5.3.1

## 5.3.0

### Minor Changes

- 24d54d2: metadata and migrations

### Patch Changes

- Updated dependencies [1692c53]
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/server-bootstrap-lite@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/config@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Minor Changes

- 8d26189: migration

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server-bootstrap-lite@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/config@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- f426d43: Fix CodeGen to apply excludeSchemas filter consistently across all generators (TypeScript, Angular, GraphQL), not just SQL generation. Also adds cleanup for orphaned Angular entity form directories when entities are renamed or deleted.
- ae7e9e7: Fix DELETE cascade behavior for nullable foreign keys in composite unique constraints
- Updated dependencies [f426d43]
- Updated dependencies [61079e9]
  - @memberjunction/server-bootstrap-lite@5.1.0
  - @memberjunction/global@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0
  - @memberjunction/config@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/server-bootstrap-lite@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/config@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/server-bootstrap-lite@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/config@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- 86f6f48: no migration
  - @memberjunction/ai@4.3.1
  - @memberjunction/ai-core-plus@4.3.1
  - @memberjunction/aiengine@4.3.1
  - @memberjunction/ai-prompts@4.3.1
  - @memberjunction/ai-provider-bundle@4.3.1
  - @memberjunction/actions-base@4.3.1
  - @memberjunction/actions@4.3.1
  - @memberjunction/config@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/core-entities@4.3.1
  - @memberjunction/core-entities-server@4.3.1
  - @memberjunction/global@4.3.1
  - @memberjunction/sqlserver-dataprovider@4.3.1
  - @memberjunction/server-bootstrap-lite@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/server-bootstrap-lite@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/config@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Minor Changes

- 65ac988: mgration

### Patch Changes

- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/aiengine@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-provider-bundle@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/config@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/core-entities-server@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0
- @memberjunction/server-bootstrap-lite@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/server-bootstrap-lite@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/config@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/aiengine@4.0.0
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/config@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/server-bootstrap-lite@4.0.0

## 3.4.0

### Minor Changes

- a3961d5: feat(codegen): Add soft PK/FK support for messy databases

### Patch Changes

- b0944c9: Add multi-schema support with configurable schema placeholders to MJCLI migrate command, add configurable entity package name to CodeGen, and fix node-flyway diagnostic issues
- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- e552e5f: no migration
- 38d9596: no migration - and this was actually a change for CodeGenAPI
- Updated dependencies [d596467]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/config@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ca551dd]
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai-provider-bundle@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/config@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai-provider-bundle@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/config@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/aiengine@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-provider-bundle@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/config@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/core-entities-server@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/config@3.0.0
  - @memberjunction/ai@3.0.0
  - @memberjunction/ai-core-plus@3.0.0
  - @memberjunction/aiengine@3.0.0
  - @memberjunction/ai-prompts@3.0.0
  - @memberjunction/ai-provider-bundle@3.0.0
  - @memberjunction/actions-base@3.0.0
  - @memberjunction/actions@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/core-entities@3.0.0
  - @memberjunction/core-entities-server@3.0.0
  - @memberjunction/global@3.0.0
  - @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai-provider-bundle@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai-provider-bundle@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai-provider-bundle@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-provider-bundle@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-provider-bundle@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Patch Changes

- 0fb62af: Move GraphQL type name utilities to @memberjunction/core and clean up unused imports
- 7d42aa5: Fix non-deterministic entity ordering in metadata system and remove redundant entity sorting in CodeGen
- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-provider-bundle@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
- Updated dependencies [5f70858]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-provider-bundle@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-provider-bundle@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-provider-bundle@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/core-entities-server@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [703221e]
  - @memberjunction/core@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai-provider-bundle@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai-provider-bundle@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai-provider-bundle@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-provider-bundle@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/ai-provider-bundle@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/ai-provider-bundle@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-provider-bundle@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- 390070c: Fix CodeGen View Generation for Table-Per-Type Inheritance Pattern
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/ai-provider-bundle@2.122.0
  - @memberjunction/ai@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/ai-provider-bundle@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/ai@2.120.0
  - @memberjunction/ai-provider-bundle@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Minor Changes

- 139fd77: migration

### Patch Changes

- ed2394c: Add sample query generation feature with configurable maxTokens and maxTables options, fix config validation errors for commands that don't need database connection, and update DBAutoDoc documentation
- Updated dependencies [7dd7cca]
  - @memberjunction/core@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/ai@2.119.0
  - @memberjunction/ai-provider-bundle@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [264c57a]
- Updated dependencies [096ece6]
- Updated dependencies [78721d8]
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/ai@2.118.0
  - @memberjunction/ai-provider-bundle@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Minor Changes

- 24b0734: migration

### Patch Changes

- Updated dependencies [8c092ec]
  - @memberjunction/core@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/ai@2.117.0
  - @memberjunction/ai-provider-bundle@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Minor Changes

- 85542e4: migration

### Patch Changes

- 723a32d: Handle special characters in sql server connection parameters for sqlcmd on Mac and Windows
- a860a7d: fix(agents): Pass dataSource context to agent execution.

  feat(codegen): Sync SchemaInfo from database schemas with extended properties. CodeGen now automatically synchronizes SchemaInfo records from database schemas, capturing MS_Description extended properties as schema descriptions. This includes a new Description column on SchemaInfo table, vwSQLSchemas view for querying schemas with extended properties, spUpdateSchemaInfoFromDatabase stored procedure for automatic sync, and integration into the CodeGen workflow to run on every execution.

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/ai@2.116.0
  - @memberjunction/ai-provider-bundle@2.116.0

## 2.115.0

### Minor Changes

- c29e21b: migration

### Patch Changes

- Updated dependencies [2e0fe8b]
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/ai@2.115.0
  - @memberjunction/ai-provider-bundle@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0

## 2.114.0

### Patch Changes

- 8f91cbe: Bug fixes and logging improvements to codegen
  - @memberjunction/ai@2.114.0
  - @memberjunction/aiengine@2.114.0
  - @memberjunction/ai-provider-bundle@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/ai@2.113.2
  - @memberjunction/ai-provider-bundle@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/ai@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/ai-provider-bundle@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai@2.110.1
- @memberjunction/aiengine@2.110.1
- @memberjunction/ai-provider-bundle@2.110.1
- @memberjunction/actions@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/core-entities-server@2.110.1
- @memberjunction/global@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Patch Changes

- 02d72ff: - Sort Zod schema entity field values by sequence in CodeGen for consistent ordering
  - Add unique constraints to QueryCategory and Query tables to prevent duplicates
  - Improve concurrent query creation handling in CreateQueryResolver
  - Fix metadata provider usage in entity server classes
  - Remove automatic error logging from SQLServerDataProvider
- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/core-entities-server@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/ai@2.110.0
  - @memberjunction/ai-provider-bundle@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/ai@2.109.0
  - @memberjunction/ai-provider-bundle@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [687e2ae]
- Updated dependencies [656d86c]
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-provider-bundle@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai@2.107.0
- @memberjunction/aiengine@2.107.0
- @memberjunction/ai-provider-bundle@2.107.0
- @memberjunction/actions@2.107.0
- @memberjunction/core@2.107.0
- @memberjunction/core-entities@2.107.0
- @memberjunction/core-entities-server@2.107.0
- @memberjunction/global@2.107.0
- @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Minor Changes

- 3ca1b36: Fix: Database default value handling in CodeGen and MetadataSync This changeset fixes issues with non-nullable fields that have database-defined default values. CodeGen now properly handles NULL parameters for these fields by wrapping them in ISNULL checks in stored procedures, and MetadataSync correctly applies defaults from .mj-sync.json configuration files.

### Patch Changes

- @memberjunction/ai@2.106.0
- @memberjunction/aiengine@2.106.0
- @memberjunction/ai-provider-bundle@2.106.0
- @memberjunction/actions@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/core-entities-server@2.106.0
- @memberjunction/global@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0

## 2.105.0

### Minor Changes

- f215288: Add Root fkeys via CodeGen Run - migration

### Patch Changes

- dc50349: Add graphql support for datetime2, smalldatetime
- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai@2.105.0
  - @memberjunction/aiengine@2.105.0
  - @memberjunction/ai-provider-bundle@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 883933e: CodeGen SQL Dependency Ordering and Cascade Delete Fixes Fix critical CodeGen bugs causing SQL dependency errors and preventing cascade delete regeneration for modified entities.
  - Add TempBatchFile utility class for dependency-ordered SQL execution
  - Temp batch files maintain CodeGen log order (correct dependency order) for execution
  - Combined \_all_entities.sql files remain alphabetical for clean git diffs
  - Add SQL Server severity handling with -V 17 flag (only fail on severity ≥17 system errors)
  - Fix EntityField sequence collisions with dynamic offset based on max existing sequence per entity
  - Skip self-referential FKs in cascade delete dependency analysis
    Enhance topological sort to handle circular dependencies gracefully
  - Add proper cleanup of temp files on success and error paths
- 6e7f14a: Fix stored procedure name construction for entities with special characters in
  names. Changed fallback logic to use `BaseTableCodeName` instead of `ClassName`
  when `spCreate`, `spUpdate`, or `spDelete` fields are null. This prevents
  incorrect SP names like `spUpdateMJ_ComponentLibraries` (from ClassName) and
  ensures correct names like `spUpdateComponentLibrary` (from BaseTableCodeName)
  that match actual database stored procedures.
- Updated dependencies [aafa827]
- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [6e7f14a]
  - @memberjunction/ai-anthropic@2.104.0
  - @memberjunction/ai-openai@2.104.0
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai@2.104.0
  - @memberjunction/aiengine@2.104.0
  - @memberjunction/ai-groq@2.104.0
  - @memberjunction/ai-mistral@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/ai-anthropic@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/ai-mistral@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/ai-openai@2.103.0
  - @memberjunction/ai-groq@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/aiengine@2.103.0
  - @memberjunction/global@2.103.0
  - @memberjunction/ai@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/aiengine@2.100.3
- @memberjunction/actions@2.100.3
- @memberjunction/core-entities-server@2.100.3
- @memberjunction/sqlserver-dataprovider@2.100.3
- @memberjunction/ai@2.100.3
- @memberjunction/ai-anthropic@2.100.3
- @memberjunction/ai-groq@2.100.3
- @memberjunction/ai-mistral@2.100.3
- @memberjunction/ai-openai@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai@2.100.2
- @memberjunction/aiengine@2.100.2
- @memberjunction/ai-anthropic@2.100.2
- @memberjunction/ai-groq@2.100.2
- @memberjunction/ai-mistral@2.100.2
- @memberjunction/ai-openai@2.100.2
- @memberjunction/actions@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/core-entities-server@2.100.2
- @memberjunction/global@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai@2.100.1
- @memberjunction/aiengine@2.100.1
- @memberjunction/ai-anthropic@2.100.1
- @memberjunction/ai-groq@2.100.1
- @memberjunction/ai-mistral@2.100.1
- @memberjunction/ai-openai@2.100.1
- @memberjunction/actions@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/core-entities-server@2.100.1
- @memberjunction/global@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/aiengine@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/ai@2.100.0
  - @memberjunction/ai-anthropic@2.100.0
  - @memberjunction/ai-groq@2.100.0
  - @memberjunction/ai-mistral@2.100.0
  - @memberjunction/ai-openai@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/aiengine@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/ai@2.99.0
  - @memberjunction/ai-anthropic@2.99.0
  - @memberjunction/ai-groq@2.99.0
  - @memberjunction/ai-mistral@2.99.0
  - @memberjunction/ai-openai@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai@2.98.0
- @memberjunction/aiengine@2.98.0
- @memberjunction/ai-anthropic@2.98.0
- @memberjunction/ai-groq@2.98.0
- @memberjunction/ai-mistral@2.98.0
- @memberjunction/ai-openai@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/global@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/core-entities@2.97.0
- @memberjunction/aiengine@2.97.0
- @memberjunction/actions@2.97.0
- @memberjunction/core-entities-server@2.97.0
- @memberjunction/sqlserver-dataprovider@2.97.0
- @memberjunction/ai@2.97.0
- @memberjunction/ai-anthropic@2.97.0
- @memberjunction/ai-groq@2.97.0
- @memberjunction/ai-mistral@2.97.0
- @memberjunction/ai-openai@2.97.0
- @memberjunction/core@2.97.0
- @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/aiengine@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/ai@2.96.0
  - @memberjunction/ai-anthropic@2.96.0
  - @memberjunction/ai-groq@2.96.0
  - @memberjunction/ai-mistral@2.96.0
  - @memberjunction/ai-openai@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/aiengine@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/ai@2.95.0
  - @memberjunction/ai-anthropic@2.95.0
  - @memberjunction/ai-groq@2.95.0
  - @memberjunction/ai-mistral@2.95.0
  - @memberjunction/ai-openai@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/aiengine@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/ai@2.94.0
- @memberjunction/ai-anthropic@2.94.0
- @memberjunction/ai-groq@2.94.0
- @memberjunction/ai-mistral@2.94.0
- @memberjunction/ai-openai@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- 103e4a9: Added comprehensive tracking fields to AI execution entities:
  - **AIAgentRun**: Added `RunName`, `Comment`, and `ParentID` fields for better run identification and hierarchical tracking
  - **AIPromptRun**: Added `RunName`, `Comment`, and `ParentID` fields for consistent tracking across prompt executions
  - **AIAgentRunStep**: Added `Comment` and `ParentID` fields for detailed step-level tracking
  - **Flow Agent Type**: Added support for Chat message handling to properly bubble up messages from sub-agents to users
  - **Action Execution**: Enhanced action execution logging by capturing input data (action name and parameters) in step entities
  - **CodeGen SQL Execution**: Fixed QUOTED_IDENTIFIER issues by adding `-I` flag to sqlcmd execution (required for indexed views and computed columns)
  - **MetadataSync Push Service**: Improved error reporting with detailed context for field processing failures, lookup failures, and save errors
  - Database migration `V202508231445__v2.93.0` adds the new tracking fields with proper constraints and metadata
  - Updated all generated entity classes, GraphQL types, and Angular forms to support the new fields
  - Enhanced error diagnostics in push service to help identify root causes of sync failures

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/aiengine@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/ai@2.93.0
  - @memberjunction/ai-anthropic@2.93.0
  - @memberjunction/ai-groq@2.93.0
  - @memberjunction/ai-mistral@2.93.0
  - @memberjunction/ai-openai@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/aiengine@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/ai@2.92.0
  - @memberjunction/ai-anthropic@2.92.0
  - @memberjunction/ai-groq@2.92.0
  - @memberjunction/ai-mistral@2.92.0
  - @memberjunction/ai-openai@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- 70bf265: Fixed CodeGen Database Schema JSON generation errors caused by unescaped control characters
  - Added comprehensive JSON string escaping function to handle all control characters (newlines, tabs, carriage returns, etc.)
  - Fixed null reference errors when dbSchemaJSONOutput configuration is missing or incomplete
  - Applied proper escaping to all string fields in JSON output (entity names, descriptions, field names, types, etc.)
  - Ensures generated JSON files are valid and can be parsed without errors

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/aiengine@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/ai@2.91.0
  - @memberjunction/ai-anthropic@2.91.0
  - @memberjunction/ai-groq@2.91.0
  - @memberjunction/ai-mistral@2.91.0
  - @memberjunction/ai-openai@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/aiengine@2.90.0
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/core-entities-server@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/ai@2.90.0
  - @memberjunction/ai-anthropic@2.90.0
  - @memberjunction/ai-groq@2.90.0
  - @memberjunction/ai-mistral@2.90.0
  - @memberjunction/ai-openai@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/aiengine@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/ai@2.89.0
  - @memberjunction/ai-anthropic@2.89.0
  - @memberjunction/ai-groq@2.89.0
  - @memberjunction/ai-mistral@2.89.0
  - @memberjunction/ai-openai@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/aiengine@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/ai@2.88.0
  - @memberjunction/ai-anthropic@2.88.0
  - @memberjunction/ai-groq@2.88.0
  - @memberjunction/ai-mistral@2.88.0
  - @memberjunction/ai-openai@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/aiengine@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/ai@2.87.0
  - @memberjunction/ai-anthropic@2.87.0
  - @memberjunction/ai-groq@2.87.0
  - @memberjunction/ai-mistral@2.87.0
  - @memberjunction/ai-openai@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/aiengine@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/ai@2.86.0
  - @memberjunction/ai-anthropic@2.86.0
  - @memberjunction/ai-groq@2.86.0
  - @memberjunction/ai-mistral@2.86.0
  - @memberjunction/ai-openai@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [a96c1a7]
- Updated dependencies [747455a]
  - @memberjunction/ai@2.85.0
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/aiengine@2.85.0
  - @memberjunction/ai-anthropic@2.85.0
  - @memberjunction/ai-groq@2.85.0
  - @memberjunction/ai-mistral@2.85.0
  - @memberjunction/ai-openai@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [75badca]
- Updated dependencies [0b9d691]
- Updated dependencies [25e3697]
  - @memberjunction/ai-openai@2.84.0
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/aiengine@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/ai@2.84.0
  - @memberjunction/ai-anthropic@2.84.0
  - @memberjunction/ai-groq@2.84.0
  - @memberjunction/ai-mistral@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
- Updated dependencies [1eebeda]
  - @memberjunction/core@2.83.0
  - @memberjunction/aiengine@2.83.0
  - @memberjunction/ai-groq@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/ai@2.83.0
  - @memberjunction/ai-anthropic@2.83.0
  - @memberjunction/ai-mistral@2.83.0
  - @memberjunction/ai-openai@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- 2ebf9c7: Fix spDelete stored procedure generation for new tables

  Fixed a bug introduced in PR #1229 where spDelete stored procedures were not being generated for new tables. The condition logic was incorrectly requiring spDeleteGenerated to be true AND other conditions, when it should have been OR. This prevented new tables from getting their delete stored procedures created during CodeGen.

  The fix aligns the spDelete generation logic with spCreate and spUpdate, ensuring new tables properly get all their stored procedures generated.

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/aiengine@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/ai@2.82.0
  - @memberjunction/ai-anthropic@2.82.0
  - @memberjunction/ai-groq@2.82.0
  - @memberjunction/ai-mistral@2.82.0
  - @memberjunction/ai-openai@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Minor Changes

- 76cf3e3: migration associated with this, change itself is just code

### Patch Changes

- 6d2d478: feat: AI Agent UI improvements and server-side context fixes
  - Enhanced AI Agent dialogs with resizable and draggable functionality
    using Kendo UI Window component
  - Improved dialog positioning with consistent center placement and proper
    container context
  - Fixed prompt selector in AI Agent form for better user experience
  - Added missing contextUser parameter to GetEntityObject calls in
    BaseResolver for proper multi-user isolation
  - Fixed createRecordAccessAuditLogRecord calls in generated resolvers to
    include provider argument
  - Added JSDoc documentation to ViewInfo class properties for better code
    documentation
  - Applied consistent dialog styling across all AI Agent management
    components

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/aiengine@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/ai@2.81.0
  - @memberjunction/ai-anthropic@2.81.0
  - @memberjunction/ai-groq@2.81.0
  - @memberjunction/ai-mistral@2.81.0
  - @memberjunction/ai-openai@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai@2.80.1
- @memberjunction/aiengine@2.80.1
- @memberjunction/ai-anthropic@2.80.1
- @memberjunction/ai-groq@2.80.1
- @memberjunction/ai-mistral@2.80.1
- @memberjunction/ai-openai@2.80.1
- @memberjunction/actions@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/core-entities-server@2.80.1
- @memberjunction/global@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/aiengine@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/ai@2.80.0
  - @memberjunction/ai-anthropic@2.80.0
  - @memberjunction/ai-groq@2.80.0
  - @memberjunction/ai-mistral@2.80.0
  - @memberjunction/ai-openai@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [bad1a60]
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai@2.79.0
  - @memberjunction/ai-anthropic@2.79.0
  - @memberjunction/ai-groq@2.79.0
  - @memberjunction/ai-mistral@2.79.0
  - @memberjunction/ai-openai@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/aiengine@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- d9abd67: feat(codegen-lib): Add cascade delete dependency tracking for
  stored procedures

  When an entity's schema changes (e.g., new columns added), any
  delete stored procedures that reference its update SP via cascade
  operations need to be regenerated to include the new parameters.
  This prevents runtime failures when cascade delete operations
  reference outdated stored procedure signatures.
  - Track cascade delete dependencies during SQL generation
  - Detect entities with schema changes from metadata management
    phase
  - Automatically mark dependent delete SPs for regeneration
  - Ensure SQL logging captures cascade dependency regenerations
  - Respect spDeleteGenerated flag - never modify custom stored
    procedures

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/aiengine@2.78.0
  - @memberjunction/ai-anthropic@2.78.0
  - @memberjunction/ai-groq@2.78.0
  - @memberjunction/ai-mistral@2.78.0
  - @memberjunction/ai-openai@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Minor Changes

- d8f14a2: significant changes in all of these

### Patch Changes

- 8ee0d86: Fix: Query parameter validation and cascade delete transaction handling
  - Added validation to ensure query parameters are JSON objects rather than arrays in GraphQL system user client
  - Implemented automatic transaction wrapping for entities with CascadeDeletes enabled
  - For database providers (server-side), delete operations are wrapped in
    BeginTransaction/CommitTransaction/RollbackTransaction
  - For network providers (client-side), deletes pass through as cascade handling occurs server-side
  - Ensures atomicity of cascade delete operations

- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/core-entities-server@2.77.0
  - @memberjunction/aiengine@2.77.0
  - @memberjunction/actions@2.77.0
  - @memberjunction/ai@2.77.0
  - @memberjunction/ai-anthropic@2.77.0
  - @memberjunction/ai-groq@2.77.0
  - @memberjunction/ai-mistral@2.77.0
  - @memberjunction/ai-openai@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core-entities-server@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/aiengine@2.76.0
  - @memberjunction/actions@2.76.0
  - @memberjunction/ai@2.76.0
  - @memberjunction/ai-anthropic@2.76.0
  - @memberjunction/ai-groq@2.76.0
  - @memberjunction/ai-mistral@2.76.0
  - @memberjunction/ai-openai@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Minor Changes

- 9ccd145: migration

### Patch Changes

- 4ee29f2: Fix ordering of emitted validation code
  - @memberjunction/actions@2.75.0
  - @memberjunction/core-entities-server@2.75.0
  - @memberjunction/sqlserver-dataprovider@2.75.0
  - @memberjunction/ai@2.75.0
  - @memberjunction/aiengine@2.75.0
  - @memberjunction/ai-anthropic@2.75.0
  - @memberjunction/ai-groq@2.75.0
  - @memberjunction/ai-mistral@2.75.0
  - @memberjunction/ai-openai@2.75.0
  - @memberjunction/core@2.75.0
  - @memberjunction/core-entities@2.75.0
  - @memberjunction/global@2.75.0

## 2.74.0

### Minor Changes

- b70301e: migrations

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core-entities-server@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/aiengine@2.74.0
  - @memberjunction/actions@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0
  - @memberjunction/ai@2.74.0
  - @memberjunction/ai-anthropic@2.74.0
  - @memberjunction/ai-groq@2.74.0
  - @memberjunction/ai-mistral@2.74.0
  - @memberjunction/ai-openai@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [26c2b03]
- Updated dependencies [e99336f]
- Updated dependencies [eebfb9a]
  - @memberjunction/aiengine@2.73.0
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai@2.73.0
  - @memberjunction/actions@2.73.0
  - @memberjunction/core-entities-server@2.73.0
  - @memberjunction/sqlserver-dataprovider@2.73.0
  - @memberjunction/ai-anthropic@2.73.0
  - @memberjunction/ai-groq@2.73.0
  - @memberjunction/ai-mistral@2.73.0
  - @memberjunction/ai-openai@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/aiengine@2.72.0
  - @memberjunction/actions@2.72.0
  - @memberjunction/core-entities-server@2.72.0
  - @memberjunction/sqlserver-dataprovider@2.72.0
  - @memberjunction/ai@2.72.0
  - @memberjunction/ai-anthropic@2.72.0
  - @memberjunction/ai-groq@2.72.0
  - @memberjunction/ai-mistral@2.72.0
  - @memberjunction/ai-openai@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai@2.71.0
  - @memberjunction/aiengine@2.71.0
  - @memberjunction/ai-anthropic@2.71.0
  - @memberjunction/ai-groq@2.71.0
  - @memberjunction/ai-mistral@2.71.0
  - @memberjunction/ai-openai@2.71.0
  - @memberjunction/actions@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/core-entities-server@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai@2.70.0
  - @memberjunction/aiengine@2.70.0
  - @memberjunction/ai-anthropic@2.70.0
  - @memberjunction/ai-groq@2.70.0
  - @memberjunction/ai-mistral@2.70.0
  - @memberjunction/ai-openai@2.70.0
  - @memberjunction/actions@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/core-entities-server@2.70.0
  - @memberjunction/sqlserver-dataprovider@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/aiengine@2.69.1
  - @memberjunction/actions@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/core-entities-server@2.69.1
  - @memberjunction/sqlserver-dataprovider@2.69.1
  - @memberjunction/ai@2.69.1
  - @memberjunction/ai-anthropic@2.69.1
  - @memberjunction/ai-groq@2.69.1
  - @memberjunction/ai-mistral@2.69.1
  - @memberjunction/ai-openai@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/actions@2.69.0
  - @memberjunction/core-entities-server@2.69.0
  - @memberjunction/aiengine@2.69.0
  - @memberjunction/core-entities@2.69.0
  - @memberjunction/sqlserver-dataprovider@2.69.0
  - @memberjunction/ai@2.69.0
  - @memberjunction/ai-anthropic@2.69.0
  - @memberjunction/ai-groq@2.69.0
  - @memberjunction/ai-mistral@2.69.0
  - @memberjunction/ai-openai@2.69.0

## 2.68.0

### Minor Changes

- 23250f1: Refactored and Changed logic for spDelete proc generation - this PR will include regenerating all \_\_mj Entity spDelete procs too (as of this writing, doesn't have that yet)

### Patch Changes

- Updated dependencies [a6b43d0]
- Updated dependencies [b10b7e6]
- Updated dependencies [0f38a61]
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/core@2.68.0
  - @memberjunction/core-entities-server@2.68.0
  - @memberjunction/actions@2.68.0
  - @memberjunction/aiengine@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/ai@2.68.0
  - @memberjunction/ai-anthropic@2.68.0
  - @memberjunction/ai-groq@2.68.0
  - @memberjunction/ai-mistral@2.68.0
  - @memberjunction/ai-openai@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/core-entities-server@2.67.0
  - @memberjunction/ai@2.67.0
  - @memberjunction/aiengine@2.67.0
  - @memberjunction/ai-anthropic@2.67.0
  - @memberjunction/ai-groq@2.67.0
  - @memberjunction/ai-mistral@2.67.0
  - @memberjunction/ai-openai@2.67.0
  - @memberjunction/actions@2.67.0
  - @memberjunction/core@2.67.0
  - @memberjunction/core-entities@2.67.0
  - @memberjunction/global@2.67.0

## 2.66.0

### Minor Changes

- 7e22e3e: Child Generated Actions - completed implementation!

### Patch Changes

- Updated dependencies [7e22e3e]
  - @memberjunction/actions@2.66.0
  - @memberjunction/core-entities-server@2.66.0
  - @memberjunction/aiengine@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/ai@2.66.0
  - @memberjunction/ai-anthropic@2.66.0
  - @memberjunction/ai-groq@2.66.0
  - @memberjunction/ai-mistral@2.66.0
  - @memberjunction/ai-openai@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Minor Changes

- b029c5d: Added fields to AIAgent table

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/aiengine@2.65.0
  - @memberjunction/ai-anthropic@2.65.0
  - @memberjunction/ai-groq@2.65.0
  - @memberjunction/ai-mistral@2.65.0
  - @memberjunction/ai-openai@2.65.0
  - @memberjunction/actions@2.65.0
  - @memberjunction/core@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/aiengine@2.64.0
  - @memberjunction/actions@2.64.0
  - @memberjunction/sqlserver-dataprovider@2.64.0
  - @memberjunction/ai@2.64.0
  - @memberjunction/ai-anthropic@2.64.0
  - @memberjunction/ai-groq@2.64.0
  - @memberjunction/ai-mistral@2.64.0
  - @memberjunction/ai-openai@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai@2.63.1
  - @memberjunction/aiengine@2.63.1
  - @memberjunction/ai-anthropic@2.63.1
  - @memberjunction/ai-groq@2.63.1
  - @memberjunction/ai-mistral@2.63.1
  - @memberjunction/ai-openai@2.63.1
  - @memberjunction/actions@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/sqlserver-dataprovider@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/aiengine@2.63.0
  - @memberjunction/actions@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0
  - @memberjunction/ai@2.63.0
  - @memberjunction/ai-anthropic@2.63.0
  - @memberjunction/ai-groq@2.63.0
  - @memberjunction/ai-mistral@2.63.0
  - @memberjunction/ai-openai@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/ai@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/actions@2.62.0
  - @memberjunction/aiengine@2.62.0
  - @memberjunction/ai-anthropic@2.62.0
  - @memberjunction/ai-groq@2.62.0
  - @memberjunction/ai-mistral@2.62.0
  - @memberjunction/ai-openai@2.62.0
  - @memberjunction/sqlserver-dataprovider@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/actions@2.61.0
  - @memberjunction/aiengine@2.61.0
  - @memberjunction/sqlserver-dataprovider@2.61.0
  - @memberjunction/ai@2.61.0
  - @memberjunction/ai-anthropic@2.61.0
  - @memberjunction/ai-groq@2.61.0
  - @memberjunction/ai-mistral@2.61.0
  - @memberjunction/ai-openai@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- 6eabd10: Update spCreate generation for uniqueidentifier fields with newid(), newsequentialID() default values
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/aiengine@2.60.0
  - @memberjunction/actions@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0
  - @memberjunction/ai@2.60.0
  - @memberjunction/ai-anthropic@2.60.0
  - @memberjunction/ai-groq@2.60.0
  - @memberjunction/ai-mistral@2.60.0
  - @memberjunction/ai-openai@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ai@2.59.0
- @memberjunction/aiengine@2.59.0
- @memberjunction/ai-anthropic@2.59.0
- @memberjunction/ai-groq@2.59.0
- @memberjunction/ai-mistral@2.59.0
- @memberjunction/ai-openai@2.59.0
- @memberjunction/actions@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0
- @memberjunction/sqlserver-dataprovider@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/ai@2.58.0
  - @memberjunction/ai-groq@2.58.0
  - @memberjunction/aiengine@2.58.0
  - @memberjunction/actions@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/ai-anthropic@2.58.0
  - @memberjunction/ai-mistral@2.58.0
  - @memberjunction/ai-openai@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/aiengine@2.57.0
  - @memberjunction/actions@2.57.0
  - @memberjunction/ai@2.57.0
  - @memberjunction/ai-anthropic@2.57.0
  - @memberjunction/ai-groq@2.57.0
  - @memberjunction/ai-mistral@2.57.0
  - @memberjunction/ai-openai@2.57.0

## 2.56.0

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/actions@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0
  - @memberjunction/aiengine@2.56.0
  - @memberjunction/ai@2.56.0
  - @memberjunction/ai-anthropic@2.56.0
  - @memberjunction/ai-groq@2.56.0
  - @memberjunction/ai-mistral@2.56.0
  - @memberjunction/ai-openai@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- 9232ce9: Revert to prior method for naming conflicting entities (e.g. where same table name already has an entity in another schema)
- Updated dependencies [c3a49ff]
- Updated dependencies [659f892]
  - @memberjunction/ai@2.55.0
  - @memberjunction/sqlserver-dataprovider@2.55.0
  - @memberjunction/aiengine@2.55.0
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ai-anthropic@2.55.0
  - @memberjunction/ai-groq@2.55.0
  - @memberjunction/ai-mistral@2.55.0
  - @memberjunction/ai-openai@2.55.0
  - @memberjunction/actions@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
- Updated dependencies [a6f553e]
- Updated dependencies [dfca664]
- Updated dependencies [0f6e995]
- Updated dependencies [1273b07]
- Updated dependencies [0046359]
  - @memberjunction/core@2.54.0
  - @memberjunction/aiengine@2.54.0
  - @memberjunction/sqlserver-dataprovider@2.54.0
  - @memberjunction/actions@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/ai@2.54.0
  - @memberjunction/ai-anthropic@2.54.0
  - @memberjunction/ai-groq@2.54.0
  - @memberjunction/ai-mistral@2.54.0
  - @memberjunction/ai-openai@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- Updated dependencies [bddc4ea]
- Updated dependencies [390f587]
- Updated dependencies [b5560c0]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/actions@2.53.0
  - @memberjunction/aiengine@2.53.0
  - @memberjunction/sqlserver-dataprovider@2.53.0
  - @memberjunction/ai@2.53.0
  - @memberjunction/ai-anthropic@2.53.0
  - @memberjunction/ai-groq@2.53.0
  - @memberjunction/ai-mistral@2.53.0
  - @memberjunction/ai-openai@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
- Updated dependencies [760e844]
  - @memberjunction/ai@2.52.0
  - @memberjunction/aiengine@2.52.0
  - @memberjunction/ai-anthropic@2.52.0
  - @memberjunction/ai-groq@2.52.0
  - @memberjunction/ai-mistral@2.52.0
  - @memberjunction/ai-openai@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/actions@2.52.0
  - @memberjunction/sqlserver-dataprovider@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Patch Changes

- Updated dependencies [4a79606]
- Updated dependencies [faf513c]
- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
- Updated dependencies [0ddb438]
  - @memberjunction/ai@2.51.0
  - @memberjunction/aiengine@2.51.0
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/actions@2.51.0
  - @memberjunction/ai-anthropic@2.51.0
  - @memberjunction/ai-groq@2.51.0
  - @memberjunction/ai-mistral@2.51.0
  - @memberjunction/ai-openai@2.51.0
  - @memberjunction/sqlserver-dataprovider@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ai@2.50.0
- @memberjunction/aiengine@2.50.0
- @memberjunction/ai-anthropic@2.50.0
- @memberjunction/ai-groq@2.50.0
- @memberjunction/ai-mistral@2.50.0
- @memberjunction/ai-openai@2.50.0
- @memberjunction/actions@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0
- @memberjunction/sqlserver-dataprovider@2.50.0

## 2.49.0

### Minor Changes

- 72cbb2c: Fix code gen field sequencing issues re: migrations, see commit
- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [2f974e2]
- Updated dependencies [cc52ced]
- Updated dependencies [ca3365f]
- Updated dependencies [b5d9fbd]
- Updated dependencies [db17ed7]
- Updated dependencies [62cf1b6]
  - @memberjunction/core-entities@2.49.0
  - @memberjunction/core@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/sqlserver-dataprovider@2.49.0
  - @memberjunction/actions@2.49.0
  - @memberjunction/ai@2.49.0
  - @memberjunction/aiengine@2.49.0
  - @memberjunction/ai-anthropic@2.49.0
  - @memberjunction/ai-groq@2.49.0
  - @memberjunction/ai-mistral@2.49.0
  - @memberjunction/ai-openai@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/aiengine@2.48.0
  - @memberjunction/actions@2.48.0
  - @memberjunction/sqlserver-dataprovider@2.48.0
  - @memberjunction/ai@2.48.0
  - @memberjunction/ai-anthropic@2.48.0
  - @memberjunction/ai-groq@2.48.0
  - @memberjunction/ai-mistral@2.48.0
  - @memberjunction/ai-openai@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Minor Changes

- 6e60efe: Clean up code gen bugs and AIEngineBase

### Patch Changes

- 31afe2a: Fix CodeGen view refresh failure when foreign key columns are dropped
  Enhanced the `recompileAllBaseViews()` function to automatically detect and recover from view refresh
  failures. When `sp_refreshview` fails due to dropped foreign key columns, the system now falls back
  to regenerating the view definition using current schema, preventing cascading CodeGen failures and
  metadata corruption.
- Updated dependencies [3f31192]
  - @memberjunction/sqlserver-dataprovider@2.47.0
  - @memberjunction/aiengine@2.47.0
  - @memberjunction/actions@2.47.0
  - @memberjunction/ai@2.47.0
  - @memberjunction/ai-anthropic@2.47.0
  - @memberjunction/ai-groq@2.47.0
  - @memberjunction/ai-mistral@2.47.0
  - @memberjunction/ai-openai@2.47.0
  - @memberjunction/core@2.47.0
  - @memberjunction/core-entities@2.47.0
  - @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ai@2.46.0
- @memberjunction/aiengine@2.46.0
- @memberjunction/ai-anthropic@2.46.0
- @memberjunction/ai-groq@2.46.0
- @memberjunction/ai-mistral@2.46.0
- @memberjunction/ai-openai@2.46.0
- @memberjunction/actions@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0
- @memberjunction/sqlserver-dataprovider@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [21d456d]
- Updated dependencies [556ee8d]
  - @memberjunction/ai@2.45.0
  - @memberjunction/aiengine@2.45.0
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ai-anthropic@2.45.0
  - @memberjunction/ai-groq@2.45.0
  - @memberjunction/ai-mistral@2.45.0
  - @memberjunction/ai-openai@2.45.0
  - @memberjunction/actions@2.45.0
  - @memberjunction/sqlserver-dataprovider@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- Updated dependencies [f7aec1c]
- Updated dependencies [fbc30dc]
- Updated dependencies [9f02cd8]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/aiengine@2.44.0
  - @memberjunction/ai@2.44.0
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/actions@2.44.0
  - @memberjunction/sqlserver-dataprovider@2.44.0
  - @memberjunction/ai-anthropic@2.44.0
  - @memberjunction/ai-groq@2.44.0
  - @memberjunction/ai-mistral@2.44.0
  - @memberjunction/ai-openai@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Minor Changes

- 1629c04: Templates Improvements + EntityField.Status Column added with related changes

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/aiengine@2.43.0
  - @memberjunction/actions@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/sqlserver-dataprovider@2.43.0
  - @memberjunction/ai@2.43.0
  - @memberjunction/ai-anthropic@2.43.0
  - @memberjunction/ai-groq@2.43.0
  - @memberjunction/ai-mistral@2.43.0
  - @memberjunction/ai-openai@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ai@2.42.1
- @memberjunction/aiengine@2.42.1
- @memberjunction/ai-anthropic@2.42.1
- @memberjunction/ai-groq@2.42.1
- @memberjunction/ai-mistral@2.42.1
- @memberjunction/ai-openai@2.42.1
- @memberjunction/actions@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1
- @memberjunction/sqlserver-dataprovider@2.42.1

## 2.42.0

### Patch Changes

- Updated dependencies [5c4ff39]
- Updated dependencies [d49f25c]
  - @memberjunction/sqlserver-dataprovider@2.42.0
  - @memberjunction/ai@2.42.0
  - @memberjunction/aiengine@2.42.0
  - @memberjunction/ai-anthropic@2.42.0
  - @memberjunction/ai-groq@2.42.0
  - @memberjunction/ai-mistral@2.42.0
  - @memberjunction/ai-openai@2.42.0
  - @memberjunction/actions@2.42.0
  - @memberjunction/core@2.42.0
  - @memberjunction/core-entities@2.42.0
  - @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [9d3b577]
- Updated dependencies [276371d]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/sqlserver-dataprovider@2.41.0
  - @memberjunction/ai@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/aiengine@2.41.0
  - @memberjunction/actions@2.41.0
  - @memberjunction/ai-anthropic@2.41.0
  - @memberjunction/ai-groq@2.41.0
  - @memberjunction/ai-mistral@2.41.0
  - @memberjunction/ai-openai@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- Updated dependencies [23d08d8]
- Updated dependencies [b6ce661]
- Updated dependencies [c9a8991]
  - @memberjunction/ai-groq@2.40.0
  - @memberjunction/ai@2.40.0
  - @memberjunction/ai-openai@2.40.0
  - @memberjunction/ai-mistral@2.40.0
  - @memberjunction/aiengine@2.40.0
  - @memberjunction/ai-anthropic@2.40.0
  - @memberjunction/actions@2.40.0
  - @memberjunction/sqlserver-dataprovider@2.40.0
  - @memberjunction/core@2.40.0
  - @memberjunction/core-entities@2.40.0
  - @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [f73ea0e]
- Updated dependencies [0583a20]
- Updated dependencies [e93f580]
- Updated dependencies [c9ccc36]
  - @memberjunction/ai@2.39.0
  - @memberjunction/ai-anthropic@2.39.0
  - @memberjunction/ai-openai@2.39.0
  - @memberjunction/aiengine@2.39.0
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ai-groq@2.39.0
  - @memberjunction/ai-mistral@2.39.0
  - @memberjunction/actions@2.39.0
  - @memberjunction/sqlserver-dataprovider@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
- Updated dependencies [e635eaa]
- Updated dependencies [3235b8b]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/ai-groq@2.38.0
  - @memberjunction/ai-mistral@2.38.0
  - @memberjunction/aiengine@2.38.0
  - @memberjunction/actions@2.38.0
  - @memberjunction/sqlserver-dataprovider@2.38.0
  - @memberjunction/ai@2.38.0
  - @memberjunction/ai-anthropic@2.38.0
  - @memberjunction/ai-openai@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ai@2.37.1
- @memberjunction/aiengine@2.37.1
- @memberjunction/ai-anthropic@2.37.1
- @memberjunction/ai-groq@2.37.1
- @memberjunction/ai-mistral@2.37.1
- @memberjunction/ai-openai@2.37.1
- @memberjunction/actions@2.37.1
- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1
- @memberjunction/sqlserver-dataprovider@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/aiengine@2.37.0
  - @memberjunction/actions@2.37.0
  - @memberjunction/sqlserver-dataprovider@2.37.0
  - @memberjunction/ai@2.37.0
  - @memberjunction/ai-anthropic@2.37.0
  - @memberjunction/ai-groq@2.37.0
  - @memberjunction/ai-mistral@2.37.0
  - @memberjunction/ai-openai@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [d9defc9]
- Updated dependencies [38db5e1]
- Updated dependencies [9d709e2]
- Updated dependencies [577cc6a]
  - @memberjunction/ai@2.36.1
  - @memberjunction/ai-mistral@2.36.1
  - @memberjunction/ai-openai@2.36.1
  - @memberjunction/core@2.36.1
  - @memberjunction/aiengine@2.36.1
  - @memberjunction/ai-anthropic@2.36.1
  - @memberjunction/ai-groq@2.36.1
  - @memberjunction/actions@2.36.1
  - @memberjunction/sqlserver-dataprovider@2.36.1
  - @memberjunction/core-entities@2.36.1
  - @memberjunction/global@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
- Updated dependencies [160f24f]
  - @memberjunction/ai-anthropic@2.36.0
  - @memberjunction/sqlserver-dataprovider@2.36.0
  - @memberjunction/ai-mistral@2.36.0
  - @memberjunction/ai-openai@2.36.0
  - @memberjunction/ai-groq@2.36.0
  - @memberjunction/actions@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/aiengine@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/ai@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/sqlserver-dataprovider@2.35.1
  - @memberjunction/aiengine@2.35.1
  - @memberjunction/actions@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/ai@2.35.1
  - @memberjunction/ai-anthropic@2.35.1
  - @memberjunction/ai-groq@2.35.1
  - @memberjunction/ai-mistral@2.35.1
  - @memberjunction/ai-openai@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- Updated dependencies [989a9b8]
- Updated dependencies [364f754]
  - @memberjunction/ai-openai@2.35.0
  - @memberjunction/sqlserver-dataprovider@2.35.0
  - @memberjunction/ai@2.35.0
  - @memberjunction/aiengine@2.35.0
  - @memberjunction/ai-anthropic@2.35.0
  - @memberjunction/ai-groq@2.35.0
  - @memberjunction/ai-mistral@2.35.0
  - @memberjunction/actions@2.35.0
  - @memberjunction/core@2.35.0
  - @memberjunction/core-entities@2.35.0
  - @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ai@2.34.2
- @memberjunction/aiengine@2.34.2
- @memberjunction/ai-anthropic@2.34.2
- @memberjunction/ai-groq@2.34.2
- @memberjunction/ai-mistral@2.34.2
- @memberjunction/ai-openai@2.34.2
- @memberjunction/actions@2.34.2
- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2
- @memberjunction/sqlserver-dataprovider@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ai@2.34.1
- @memberjunction/aiengine@2.34.1
- @memberjunction/ai-anthropic@2.34.1
- @memberjunction/ai-groq@2.34.1
- @memberjunction/ai-mistral@2.34.1
- @memberjunction/ai-openai@2.34.1
- @memberjunction/actions@2.34.1
- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1
- @memberjunction/sqlserver-dataprovider@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
- Updated dependencies [b48d6b4]
- Updated dependencies [4c7f532]
- Updated dependencies [54ac86c]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/ai@2.34.0
  - @memberjunction/ai-anthropic@2.34.0
  - @memberjunction/ai-groq@2.34.0
  - @memberjunction/ai-mistral@2.34.0
  - @memberjunction/ai-openai@2.34.0
  - @memberjunction/aiengine@2.34.0
  - @memberjunction/actions@2.34.0
  - @memberjunction/sqlserver-dataprovider@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [02d7391]
- Updated dependencies [efafd0e]
  - @memberjunction/sqlserver-dataprovider@2.33.0
  - @memberjunction/ai@2.33.0
  - @memberjunction/ai-anthropic@2.33.0
  - @memberjunction/ai-groq@2.33.0
  - @memberjunction/ai-mistral@2.33.0
  - @memberjunction/ai-openai@2.33.0
  - @memberjunction/aiengine@2.33.0
  - @memberjunction/actions@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ai@2.32.2
- @memberjunction/aiengine@2.32.2
- @memberjunction/ai-anthropic@2.32.2
- @memberjunction/ai-groq@2.32.2
- @memberjunction/ai-mistral@2.32.2
- @memberjunction/ai-openai@2.32.2
- @memberjunction/actions@2.32.2
- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2
- @memberjunction/sqlserver-dataprovider@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ai@2.32.1
- @memberjunction/aiengine@2.32.1
- @memberjunction/ai-anthropic@2.32.1
- @memberjunction/ai-groq@2.32.1
- @memberjunction/ai-mistral@2.32.1
- @memberjunction/ai-openai@2.32.1
- @memberjunction/actions@2.32.1
- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1
- @memberjunction/sqlserver-dataprovider@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ai@2.32.0
- @memberjunction/aiengine@2.32.0
- @memberjunction/ai-anthropic@2.32.0
- @memberjunction/ai-groq@2.32.0
- @memberjunction/ai-mistral@2.32.0
- @memberjunction/ai-openai@2.32.0
- @memberjunction/actions@2.32.0
- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0
- @memberjunction/sqlserver-dataprovider@2.32.0

## 2.31.0

### Minor Changes

- 946b64e: Added new metadata for Report Versions and Report User States, added plumbing for them and various bug fixes

### Patch Changes

- 45a552e: Update Entity Types to output correct nullable types
- Updated dependencies [67c0b7f]
  - @memberjunction/aiengine@2.31.0
  - @memberjunction/actions@2.31.0
  - @memberjunction/sqlserver-dataprovider@2.31.0
  - @memberjunction/ai@2.31.0
  - @memberjunction/ai-anthropic@2.31.0
  - @memberjunction/ai-groq@2.31.0
  - @memberjunction/ai-mistral@2.31.0
  - @memberjunction/ai-openai@2.31.0
  - @memberjunction/core@2.31.0
  - @memberjunction/core-entities@2.31.0
  - @memberjunction/global@2.31.0

## 2.30.0

### Minor Changes

- a3ab749: Updated CodeGen for more generalized CHECK constraint validation function generation and built new metadata constructs to hold generated code for future needs as well.

### Patch Changes

- 90dd865: Implement prefix/suffix rules for new entity names by schema
- Updated dependencies [97c69b4]
- Updated dependencies [8f71da0]
- Updated dependencies [a3ab749]
- Updated dependencies [63dc5a9]
  - @memberjunction/ai-mistral@2.30.0
  - @memberjunction/actions@2.30.0
  - @memberjunction/aiengine@2.30.0
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/sqlserver-dataprovider@2.30.0
  - @memberjunction/ai@2.30.0
  - @memberjunction/ai-anthropic@2.30.0
  - @memberjunction/ai-groq@2.30.0
  - @memberjunction/ai-openai@2.30.0
  - @memberjunction/core@2.30.0

## 2.29.2

### Patch Changes

- 07bde92: New CodeGen Advanced Generation Functionality and supporting metadata schema changes
- 598b9b5: Added physical column order check to determine if underlying base view matches the metadata's sequence in the Entity Field table
- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/sqlserver-dataprovider@2.29.2
  - @memberjunction/actions@2.29.2
  - @memberjunction/ai@2.29.2
  - @memberjunction/ai-anthropic@2.29.2
  - @memberjunction/ai-groq@2.29.2
  - @memberjunction/ai-mistral@2.29.2
  - @memberjunction/ai-openai@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
  - @memberjunction/core@2.28.0
  - @memberjunction/actions@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/sqlserver-dataprovider@2.28.0
  - @memberjunction/ai@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ai@2.27.1
- @memberjunction/actions@2.27.1
- @memberjunction/core@2.27.1
- @memberjunction/core-entities@2.27.1
- @memberjunction/global@2.27.1
- @memberjunction/sqlserver-dataprovider@2.27.1

## 2.27.0

### Patch Changes

- Updated dependencies [54ab868]
- Updated dependencies [b4d3cbc]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/ai@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/actions@2.27.0
  - @memberjunction/sqlserver-dataprovider@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- 896ada0: Only emit GRANT statements for permissions where MJ Roles have an underlying SQL Role
- a8ff81f: Mark optional input fields as nullable for graphql.

  This adds the `nullable: true` flag for the type-graphql decorators on optional input type fields.
  This allows the field to be `null` or undefined. If not defined, it will not be updated. If defined as
  `null`, then it should set the value of the column to `NULL` (provided that's permitted for the column).
  - @memberjunction/ai@2.26.1
  - @memberjunction/actions@2.26.1
  - @memberjunction/core@2.26.1
  - @memberjunction/core-entities@2.26.1
  - @memberjunction/global@2.26.1
  - @memberjunction/sqlserver-dataprovider@2.26.1

## 2.26.0

### Minor Changes

- 23801c5: Changes to use of TransactionGroup to use await at all times.Fixed up some metadata bugs in the \_\_mj schema that somehow existed from prior builds.Cleaned up SQL Server Data Provider handling of virtual fields in track record changesFixed CodeGen to not emit null wrapped as a string that was happening in some casesHardened MJCore.BaseEntity to treat a string with the word null in it as same as a true null value (in case someone throws that into the DB)

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/sqlserver-dataprovider@2.26.0
  - @memberjunction/actions@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/ai@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- fd07dcd: Sparse Updates for Create/Update Mutations via CodeGen
- Updated dependencies [0647504]
- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [824eca2]
- Updated dependencies [86e6d3b]
  - @memberjunction/sqlserver-dataprovider@2.25.0
  - @memberjunction/core@2.25.0
  - @memberjunction/actions@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/ai@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ai@2.24.1
- @memberjunction/actions@2.24.1
- @memberjunction/core@2.24.1
- @memberjunction/core-entities@2.24.1
- @memberjunction/global@2.24.1
- @memberjunction/sqlserver-dataprovider@2.24.1

## 2.24.0

### Minor Changes

- 871fa69: Tweaks to CodeGenLib + Migration to fix 2.21.x-2.23.x issues

### Patch Changes

- b5d480c: filter out base views that won't exist immediately after the new entities are created to avoid errors in the initial entity create process
- 93d3ee2: Verbose mode
- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/ai@2.24.0
  - @memberjunction/actions@2.24.0
  - @memberjunction/core@2.24.0
  - @memberjunction/sqlserver-dataprovider@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ai@2.23.2
- @memberjunction/actions@2.23.2
- @memberjunction/core@2.23.2
- @memberjunction/core-entities@2.23.2
- @memberjunction/global@2.23.2
- @memberjunction/sqlserver-dataprovider@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ai@2.23.1
- @memberjunction/actions@2.23.1
- @memberjunction/core@2.23.1
- @memberjunction/core-entities@2.23.1
- @memberjunction/global@2.23.1
- @memberjunction/sqlserver-dataprovider@2.23.1

## 2.23.0

### Patch Changes

- 38b7507: Fixed logic bugs in pluralization functionality in MJ Global and used new flags in CodeGenLib
- Updated dependencies [09d3fa9]
- Updated dependencies [38b7507]
  - @memberjunction/sqlserver-dataprovider@2.23.0
  - @memberjunction/global@2.23.0
  - @memberjunction/ai@2.23.0
  - @memberjunction/actions@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/actions@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/sqlserver-dataprovider@2.22.2
  - @memberjunction/ai@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ai@2.22.1
- @memberjunction/actions@2.22.1
- @memberjunction/core@2.22.1
- @memberjunction/core-entities@2.22.1
- @memberjunction/global@2.22.1
- @memberjunction/sqlserver-dataprovider@2.22.1

## 2.22.0

### Patch Changes

- 9660275: Improve pluralization in CodeGenLib
- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/actions@2.22.0
  - @memberjunction/core-entities@2.22.0
  - @memberjunction/sqlserver-dataprovider@2.22.0
  - @memberjunction/ai@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/actions to v2.21.0
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/sqlserver-dataprovider to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/ai to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/actions to v2.20.3
- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/sqlserver-dataprovider to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/ai to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/actions to v2.20.2
- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/sqlserver-dataprovider to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/ai to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/actions to v2.20.1
- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/sqlserver-dataprovider to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/actions to v2.20.0
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/sqlserver-dataprovider to v2.20.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/ai to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/actions to v2.19.5
- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/sqlserver-dataprovider to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/ai to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/actions to v2.19.4
- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/sqlserver-dataprovider to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/actions to v2.19.3
- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/sqlserver-dataprovider to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/actions to v2.19.2
- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/sqlserver-dataprovider to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/ai to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/actions to v2.19.1
- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/sqlserver-dataprovider to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/actions to v2.19.0
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/sqlserver-dataprovider to v2.19.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/ai to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/actions to v2.18.3
- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/sqlserver-dataprovider to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/ai to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/actions to v2.18.2
- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/sqlserver-dataprovider to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/ai to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/actions to v2.18.1
- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/sqlserver-dataprovider to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/actions to v2.18.0
- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/sqlserver-dataprovider to v2.18.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/actions to v2.17.0
- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/sqlserver-dataprovider to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:28 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/actions to v2.16.1
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/sqlserver-dataprovider to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/ai to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/actions to v2.16.0
- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/sqlserver-dataprovider to v2.16.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.15.2

Mon, 13 Jan 2025 18:14:29 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/actions to v2.15.2
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/sqlserver-dataprovider to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/ai to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/actions to v2.14.0
- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/sqlserver-dataprovider to v2.14.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/actions to v2.13.4
- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/sqlserver-dataprovider to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/actions to v2.13.3
- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/sqlserver-dataprovider to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/actions to v2.13.2
- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/sqlserver-dataprovider to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/ai to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/actions to v2.13.1
- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/sqlserver-dataprovider to v2.13.1

## 2.12.1

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/actions to v2.13.0
- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/sqlserver-dataprovider to v2.13.0

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/ai to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/actions to v2.12.0
- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/sqlserver-dataprovider to v2.12.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/actions to v2.11.0
- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/sqlserver-dataprovider to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Bump @memberjunction/ai to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/actions to v2.10.0
- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/sqlserver-dataprovider to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/ai to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/actions to v2.9.0
- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/sqlserver-dataprovider to v2.9.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Bump @memberjunction/ai to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/actions to v2.8.0
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/sqlserver-dataprovider to v2.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/ai to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/actions to v2.7.1
- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/sqlserver-dataprovider to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/actions to v2.7.0
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/sqlserver-dataprovider to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/ai to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/actions to v2.6.1
- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/sqlserver-dataprovider to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/actions to v2.6.0
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/sqlserver-dataprovider to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:03 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/actions to v2.5.2
- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/sqlserver-dataprovider to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/ai to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/actions to v2.5.1
- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/sqlserver-dataprovider to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/actions to v2.5.0
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/sqlserver-dataprovider to v2.5.0

### Patches

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/actions to v2.4.1
- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/sqlserver-dataprovider to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/actions to v2.4.0
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/sqlserver-dataprovider to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Minor changes

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/actions to v2.3.3
- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/sqlserver-dataprovider to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/actions to v2.3.2
- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/sqlserver-dataprovider to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/actions to v2.3.1
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/sqlserver-dataprovider to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Bump @memberjunction/ai to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/actions to v2.3.0
- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/sqlserver-dataprovider to v2.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Bump @memberjunction/ai to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/actions to v2.2.1
- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/sqlserver-dataprovider to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/ai to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/actions to v2.2.0
- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/sqlserver-dataprovider to v2.2.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/ai to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/actions to v2.1.5
- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/sqlserver-dataprovider to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/ai to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/actions to v2.1.4
- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/sqlserver-dataprovider to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/ai to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/actions to v2.1.3
- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/sqlserver-dataprovider to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/actions to v2.1.2
- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/sqlserver-dataprovider to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/ai to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/actions to v2.1.1
- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/sqlserver-dataprovider to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:27 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.8.1
- Bump @memberjunction/core to v1.8.1
- Bump @memberjunction/actions to v1.8.1
- Bump @memberjunction/core-entities to v1.8.1
- Bump @memberjunction/global to v1.8.1
- Bump @memberjunction/sqlserver-dataprovider to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:44 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.8.0
- Bump @memberjunction/core to v1.8.0
- Bump @memberjunction/actions to v1.8.0
- Bump @memberjunction/core-entities to v1.8.0
- Bump @memberjunction/global to v1.8.0
- Bump @memberjunction/sqlserver-dataprovider to v1.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.7.1

Wed, 12 Jun 2024 20:13:28 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.7.1
- Bump @memberjunction/core to v1.7.1
- Bump @memberjunction/actions to v1.7.1
- Bump @memberjunction/core-entities to v1.7.1
- Bump @memberjunction/global to v1.7.1
- Bump @memberjunction/sqlserver-dataprovider to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:38 GMT

### Minor changes

- Bump @memberjunction/ai to v1.7.0
- Bump @memberjunction/core to v1.7.0
- Bump @memberjunction/actions to v1.7.0
- Bump @memberjunction/core-entities to v1.7.0
- Bump @memberjunction/global to v1.7.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.2

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/ai to v1.6.1
- Bump @memberjunction/core to v1.6.1
- Bump @memberjunction/actions to v1.6.1
- Bump @memberjunction/core-entities to v1.6.1
- Bump @memberjunction/global to v1.6.1
- Bump @memberjunction/sqlserver-dataprovider to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/ai to v1.6.0
- Bump @memberjunction/core to v1.6.0
- Bump @memberjunction/actions to v1.6.0
- Bump @memberjunction/core-entities to v1.6.0
- Bump @memberjunction/global to v1.6.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.0

## 1.5.3

Tue, 11 Jun 2024 04:01:38 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.5.3
- Bump @memberjunction/core to v1.5.3
- Bump @memberjunction/actions to v1.5.3
- Bump @memberjunction/core-entities to v1.5.3
- Bump @memberjunction/global to v1.5.3
- Bump @memberjunction/sqlserver-dataprovider to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/ai to v1.5.2
- Bump @memberjunction/core to v1.5.2
- Bump @memberjunction/actions to v1.5.2
- Bump @memberjunction/core-entities to v1.5.2
- Bump @memberjunction/global to v1.5.2
- Bump @memberjunction/sqlserver-dataprovider to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/ai to v1.5.1
- Bump @memberjunction/core to v1.5.1
- Bump @memberjunction/actions to v1.5.1
- Bump @memberjunction/core-entities to v1.5.1
- Bump @memberjunction/global to v1.5.1
- Bump @memberjunction/sqlserver-dataprovider to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.5.0
- Bump @memberjunction/core to v1.5.0
- Bump @memberjunction/actions to v1.5.0
- Bump @memberjunction/core-entities to v1.5.0
- Bump @memberjunction/global to v1.5.0
- Bump @memberjunction/sqlserver-dataprovider to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:53 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.4.1
- Bump @memberjunction/core to v1.4.1
- Bump @memberjunction/actions to v1.4.1
- Bump @memberjunction/core-entities to v1.4.1
- Bump @memberjunction/global to v1.4.1
- Bump @memberjunction/sqlserver-dataprovider to v1.4.1

## 1.4.0

Sat, 25 May 2024 15:30:17 GMT

### Minor changes

- Updates to SQL scripts (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.4.0
- Bump @memberjunction/core to v1.4.0
- Bump @memberjunction/core-entities to v1.4.0
- Bump @memberjunction/global to v1.4.0
- Bump @memberjunction/sqlserver-dataprovider to v1.4.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.3.3

Thu, 23 May 2024 18:35:52 GMT

### Patches

- Bug fix for CodeGen relationships in MJAPI (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.3
- Bump @memberjunction/core to v1.3.3
- Bump @memberjunction/core-entities to v1.3.3
- Bump @memberjunction/global to v1.3.3
- Bump @memberjunction/sqlserver-dataprovider to v1.3.3

## 1.3.2

Thu, 23 May 2024 14:19:50 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.2
- Bump @memberjunction/core to v1.3.2
- Bump @memberjunction/core-entities to v1.3.2
- Bump @memberjunction/global to v1.3.2
- Bump @memberjunction/sqlserver-dataprovider to v1.3.2

## 1.3.1

Thu, 23 May 2024 02:29:25 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.3.1
- Bump @memberjunction/core to v1.3.1
- Bump @memberjunction/core-entities to v1.3.1
- Bump @memberjunction/global to v1.3.1
- Bump @memberjunction/sqlserver-dataprovider to v1.3.1

## 1.3.0

Wed, 22 May 2024 02:26:03 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.0
- Bump @memberjunction/core to v1.3.0
- Bump @memberjunction/core-entities to v1.3.0
- Bump @memberjunction/global to v1.3.0
- Bump @memberjunction/sqlserver-dataprovider to v1.3.0

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 1.2.2

Thu, 02 May 2024 19:46:38 GMT

### Patches

- Bump @memberjunction/ai to v1.2.2
- Bump @memberjunction/core to v1.2.2
- Bump @memberjunction/core-entities to v1.2.2
- Bump @memberjunction/global to v1.2.2
- Bump @memberjunction/sqlserver-dataprovider to v1.2.2

## 1.2.1

Thu, 02 May 2024 16:46:11 GMT

### Patches

- Bump @memberjunction/ai to v1.2.1
- Bump @memberjunction/core to v1.2.1
- Bump @memberjunction/core-entities to v1.2.1
- Bump @memberjunction/global to v1.2.1
- Bump @memberjunction/sqlserver-dataprovider to v1.2.1

## 1.2.0

Mon, 29 Apr 2024 18:51:58 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.2.0
- Bump @memberjunction/core to v1.2.0
- Bump @memberjunction/core-entities to v1.2.0
- Bump @memberjunction/global to v1.2.0
- Bump @memberjunction/sqlserver-dataprovider to v1.2.0

## 1.1.3

Fri, 26 Apr 2024 23:48:54 GMT

### Patches

- Bump @memberjunction/ai to v1.1.3
- Bump @memberjunction/core to v1.1.3
- Bump @memberjunction/core-entities to v1.1.3
- Bump @memberjunction/global to v1.1.3
- Bump @memberjunction/sqlserver-dataprovider to v1.1.3

## 1.1.2

Fri, 26 Apr 2024 21:11:21 GMT

### Patches

- Bump @memberjunction/ai to v1.1.2
- Bump @memberjunction/core to v1.1.2
- Bump @memberjunction/core-entities to v1.1.2
- Bump @memberjunction/global to v1.1.2
- Bump @memberjunction/sqlserver-dataprovider to v1.1.2

## 1.1.1

Fri, 26 Apr 2024 17:57:09 GMT

### Patches

- Bump @memberjunction/ai to v1.1.1
- Bump @memberjunction/core to v1.1.1
- Bump @memberjunction/core-entities to v1.1.1
- Bump @memberjunction/global to v1.1.1
- Bump @memberjunction/sqlserver-dataprovider to v1.1.1

## 1.1.0

Fri, 26 Apr 2024 15:23:26 GMT

### Minor changes

- Bump @memberjunction/ai to v1.1.0
- Bump @memberjunction/core to v1.1.0
- Bump @memberjunction/core-entities to v1.1.0
- Bump @memberjunction/global to v1.1.0
- Bump @memberjunction/sqlserver-dataprovider to v1.1.0

## 1.0.11

Wed, 24 Apr 2024 20:57:41 GMT

### Patches

- - Created mj-form-field component in the ng-base-forms package which is a higher order way of binding to a given field on an entity and it dynamically selects the needed control. Provides several advantages including the ability to easily upgrade functionality on forms and to conditionally render fields in their entirety only when needed (e.g. not show them at all when read only field and new record). _ Updated CodeGenLib to emit this new style of Angular Code _ Ran Code Gen (97354817+AN-BC@users.noreply.github.com)
- - bug fixes in Skip UI \* added exception handling to ReportResolver (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.0.11
- Bump @memberjunction/core to v1.0.11
- Bump @memberjunction/core-entities to v1.0.11
- Bump @memberjunction/global to v1.0.11
- Bump @memberjunction/sqlserver-dataprovider to v1.0.11

## 1.0.9

Sun, 14 Apr 2024 15:50:05 GMT

### Patches

- Bump @memberjunction/ai to v1.0.9
- Bump @memberjunction/core to v1.0.9
- Bump @memberjunction/core-entities to v1.0.9
- Bump @memberjunction/global to v1.0.9
- Bump @memberjunction/sqlserver-dataprovider to v1.0.9

## 1.0.8

Sat, 13 Apr 2024 02:32:44 GMT

### Patches

- Update build and publish automation (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.0.8
- Bump @memberjunction/core to v1.0.8
- Bump @memberjunction/core-entities to v1.0.8
- Bump @memberjunction/global to v1.0.8
- Bump @memberjunction/sqlserver-dataprovider to v1.0.8
