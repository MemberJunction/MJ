# @memberjunction/db-auto-doc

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
  - @memberjunction/server-bootstrap-lite@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/ai@5.51.12

## 5.51.11

### Patch Changes

- 524a3c1: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [bad64c0]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/server-bootstrap-lite@5.51.11
  - @memberjunction/ai@5.51.11

## 5.51.10

### Patch Changes

- Updated dependencies [1b04a9d]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [3610088]
- Updated dependencies [b49986a]
  - @memberjunction/core@5.51.10
  - @memberjunction/server-bootstrap-lite@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/global@5.51.10

## 5.51.9

### Patch Changes

- Updated dependencies [64eabbf]
  - @memberjunction/core@5.51.9
  - @memberjunction/server-bootstrap-lite@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/global@5.51.9

## 5.51.8

### Patch Changes

- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/server-bootstrap-lite@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/global@5.51.8

## 5.51.7

### Patch Changes

- Updated dependencies [1065e96]
  - @memberjunction/core@5.51.7
  - @memberjunction/server-bootstrap-lite@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/global@5.51.7

## 5.51.6

### Patch Changes

- Updated dependencies [8dcd058]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [dc33c7f]
  - @memberjunction/global@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/server-bootstrap-lite@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [5115043]
  - @memberjunction/core@5.51.5
  - @memberjunction/server-bootstrap-lite@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/global@5.51.5

## 5.51.4

### Patch Changes

- Updated dependencies [4349a70]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [3e25fab]
- Updated dependencies [6901aaa]
- Updated dependencies [c3ab75e]
- Updated dependencies [75e94d7]
- Updated dependencies [7ed8f3d]
- Updated dependencies [612f08e]
- Updated dependencies [05a3b17]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
  - @memberjunction/core@5.51.4
  - @memberjunction/server-bootstrap-lite@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/ai@5.51.4

## 5.51.3

### Patch Changes

- b82415e: DBAutoDoc now writes detected transitive bridge views in the analyzed database's SQL dialect.

  The bridge-view body DBAutoDoc emits into additionalSchemaInfo (`TransitiveView.SQL`) was always
  bracket-quoted SQL Server syntax, and CodeGen executes that body verbatim — so organic keys detected
  on a PostgreSQL database produced a bridge view PostgreSQL could not create. Identifiers are now
  quoted per `database.provider`: brackets on SQL Server (unchanged), double quotes on PostgreSQL and
  Oracle, backticks on MySQL. On PostgreSQL the quoting also preserves mixed-case names, which would
  otherwise fold to lower case and stop matching the catalog. Companion to the CodeGen fix for #4409.

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [ebe2f88]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/server-bootstrap-lite@5.51.3
  - @memberjunction/ai@5.51.3

## 5.51.2

### Patch Changes

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/server-bootstrap-lite@5.51.2

## 5.51.1

### Patch Changes

- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/server-bootstrap-lite@5.51.1
  - @memberjunction/ai@5.51.1

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/server-bootstrap-lite@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [623dfc5]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core@5.50.0
  - @memberjunction/server-bootstrap-lite@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/server-bootstrap-lite@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/ai@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [c20723a]
  - @memberjunction/core@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/server-bootstrap-lite@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/server-bootstrap-lite@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
  - @memberjunction/core@5.46.0
  - @memberjunction/server-bootstrap-lite@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/server-bootstrap-lite@5.45.1
- @memberjunction/ai@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/server-bootstrap-lite@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [5396d90]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [2f9b863]
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/server-bootstrap-lite@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/server-bootstrap-lite@5.43.0

## 5.42.0

### Patch Changes

- 63d7610: App-level PostgreSQL support (code-only — no schema/metadata changes):
  - **open-app-engine**: `mj app install/upgrade/remove` now work on PostgreSQL — the CLI orchestrator
    builds a `PostgreSQLDataProvider` when `dbPlatform=postgresql` (was hardcoded to SQL Server), and
    the installer selects the platform-specific migration directory (`<dir>-pg` / `migrations.directoryPostgres`)
    so PG apps run plpgsql migrations instead of T-SQL.
  - **db-auto-doc**: dialect-aware description write-back — emits PostgreSQL `COMMENT ON` statements
    (double-quoted identifiers, no `sp_addextendedproperty` / `GO`) when the configured provider is postgresql.

- Updated dependencies [9b9b484]
- Updated dependencies [2f225e4]
- Updated dependencies [0fa3cbc]
  - @memberjunction/core@5.42.0
  - @memberjunction/server-bootstrap-lite@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ai@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
  - @memberjunction/core@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/server-bootstrap-lite@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- 3da89ef: Add configurable CORS origins and opt-in rate limiting to MJ Server, add client-side permission evaluation for component artifacts, and fix CI publish failures in light-command and db-auto-doc bootstrap
  - @memberjunction/server-bootstrap-lite@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/server-bootstrap@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/server-bootstrap@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [3c53858]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/server-bootstrap@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0

## 5.38.0

### Patch Changes

- 275afda: DBAutoDoc organic-key detection + PR #2193 per-column normalization:
  - **Organic-key detection phase** in DBAutoDoc's analyze pipeline (optional, off by default): prefilter → per-table LLM normalize (business-space descriptions + concept names + per-column normalization strategy + organic-key gate) → embed → agglomerative cluster → concept-name split → FK-graph transitive bridges → emit to `additionalSchemaInfo.json`. Runs on MemberJunction's AI infrastructure (`BaseLLM` / `BaseEmbeddings` via the ClassFactory), no standalone provider clients.
  - **Per-column normalization**: each emitted `EntityOrganicKey` carries its own normalization function for its column, so a cluster of differently-formatted columns (e.g. phone numbers across systems) each canonicalize to a shared form. Runtime (`EntityInfo.BuildOrganicKeyViewParams`) applies each side's own expression at match time, looking up the spoke entity's organic key by name.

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
  - @memberjunction/core@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/server-bootstrap@5.38.0
  - @memberjunction/ai@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [464f30c]
- Updated dependencies [4f15f31]
  - @memberjunction/server-bootstrap@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [1c0fce9]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server-bootstrap@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [c1f1cad]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/server-bootstrap@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ai@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/server-bootstrap@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/server-bootstrap@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- 8836d2d: Add enum/value-list detection for databases without CHECK constraints — deterministic pre-filter gates identify candidate columns, LLM verdicts are emitted in additionalSchemaInfo Fields[], and CodeGen consumes them to populate EntityFieldValue rows (patch)
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/server-bootstrap@5.33.0
  - @memberjunction/ai@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/server-bootstrap@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/ai@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/server-bootstrap@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/server-bootstrap@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [366e646]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/server-bootstrap@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
  - @memberjunction/server-bootstrap@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/server-bootstrap@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/server-bootstrap@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/server-bootstrap@5.27.0
- @memberjunction/ai@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/server-bootstrap@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
  - @memberjunction/core@5.25.0
  - @memberjunction/server-bootstrap@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/server-bootstrap@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/server-bootstrap@5.23.0
  - @memberjunction/ai@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/server-bootstrap@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ai@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/server-bootstrap@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/server-bootstrap@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/server-bootstrap@5.19.0
- @memberjunction/ai@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/global@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/server-bootstrap@5.18.0
- @memberjunction/ai@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/global@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [bbfbf5e]
- Updated dependencies [ecf8b77]
- Updated dependencies [9881045]
  - @memberjunction/server-bootstrap@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/server-bootstrap@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/server-bootstrap@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/core@5.14.0
  - @memberjunction/server-bootstrap@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [9474e4a]
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/server-bootstrap@5.13.0
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/server-bootstrap@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/global@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [194ddf2]
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ai@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/global@5.4.1

## 5.4.0

### Patch Changes

- @memberjunction/ai-provider-bundle@5.4.0
- @memberjunction/ai@5.4.0
- @memberjunction/core@5.4.0
- @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/global@5.3.1

## 5.3.0

### Patch Changes

- @memberjunction/ai-provider-bundle@5.3.0
- @memberjunction/ai@5.3.0
- @memberjunction/core@5.3.0
- @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/core@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/global@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai@4.2.0
- @memberjunction/ai-provider-bundle@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/global@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- 9fab8ca: ESM Compatibility
- Updated dependencies [77839a9]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/global@4.0.0

## 3.4.0

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- Updated dependencies [d596467]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ai-provider-bundle@3.3.0
- @memberjunction/ai@3.3.0
- @memberjunction/core@3.3.0
- @memberjunction/global@3.3.0

## 3.2.0

### Minor Changes

- 454d2dd: Add new AI providers and set Gemini as default

### Patch Changes

- @memberjunction/ai-provider-bundle@3.2.0
- @memberjunction/ai@3.2.0
- @memberjunction/core@3.2.0
- @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai@3.1.1
- @memberjunction/ai-provider-bundle@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/global@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai@3.0.0
- @memberjunction/ai-provider-bundle@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/global@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-provider-bundle@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-provider-bundle@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-provider-bundle@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- 8884553: Complete v3.0 auth abstraction with MSAL token refresh, add Vertex AI support to DBAutoDoc, and fix Run Suite button in tab mode
  - @memberjunction/ai@2.130.1
  - @memberjunction/ai-provider-bundle@2.130.1
  - @memberjunction/core@2.130.1
  - @memberjunction/global@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-provider-bundle@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/ai-provider-bundle@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
- Updated dependencies [5f70858]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-provider-bundle@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-provider-bundle@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai@2.126.1
- @memberjunction/ai-provider-bundle@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/global@2.126.1

## 2.126.0

### Patch Changes

- eae1a1f: Add Phase B component linter fixtures, reorganize test structure, refactor financial analytics components, and fix OpenEntityRecord event propagation in artifacts and collections
- Updated dependencies [703221e]
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-provider-bundle@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/ai-provider-bundle@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
  - @memberjunction/core@2.124.0
  - @memberjunction/ai-provider-bundle@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai@2.123.1
- @memberjunction/ai-provider-bundle@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/global@2.123.1

## 2.123.0

### Patch Changes

- @memberjunction/ai-provider-bundle@2.123.0
- @memberjunction/ai@2.123.0
- @memberjunction/core@2.123.0
- @memberjunction/global@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
  - @memberjunction/ai-provider-bundle@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai@2.122.1
- @memberjunction/ai-provider-bundle@2.122.1
- @memberjunction/global@2.122.1

## 2.122.0

### Patch Changes

- 6de83ec: Add component linter enhancements with type inference and control flow analysis, DBAutoDoc query generation features, MCP server diagnostic tools, metadata sync improvements, and enhanced JWKS client with HTTP keep-alive connections and connection pooling to prevent socket hangups
  - @memberjunction/ai-provider-bundle@2.122.0
  - @memberjunction/ai@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- a2bef0a: Refactor component-linter with fixture-based testing infrastructure, fix agent execution error handling and payload propagation, add Gemini API parameter fixes, and improve vendor failover with VendorValidationError type
- Updated dependencies [a2bef0a]
  - @memberjunction/ai@2.121.0
  - @memberjunction/ai-provider-bundle@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- @memberjunction/ai@2.120.0
- @memberjunction/ai-provider-bundle@2.120.0
- @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- ed2394c: Add sample query generation feature with configurable maxTokens and maxTables options, fix config validation errors for commands that don't need database connection, and update DBAutoDoc documentation
  - @memberjunction/ai@2.119.0
  - @memberjunction/ai-provider-bundle@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Minor Changes

- a2901ff: migration
- a49a7a8: migration

### Patch Changes

- @memberjunction/ai@2.118.0
- @memberjunction/ai-provider-bundle@2.118.0
- @memberjunction/global@2.118.0
