# @memberjunction/ai-mcp-server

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
  - @memberjunction/server@5.51.12
  - @memberjunction/server-bootstrap-lite@5.51.12
  - @memberjunction/encryption@5.51.12
  - @memberjunction/actions@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-agents@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/api-keys@5.51.12
  - @memberjunction/credentials@5.51.12
  - @memberjunction/generic-database-provider@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/aiengine@5.51.12
  - @memberjunction/auth-providers@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/ai@5.51.12
  - @memberjunction/ai-provider-bundle@5.51.12
  - @memberjunction/config@5.51.12

## 5.51.11

### Patch Changes

- 4a42eb2: Security fix in secret value handling (#6781).
  - Record Changes store the encrypted-value sentinel for fields marked for encryption, in the change JSON, the change description and create and update snapshots; a delete snapshot keeps the stored ciphertext. On PostgreSQL a delete snapshot uses the record's old values, as on SQL Server. The restore preview skips masked fields. Enable Field Encryption also scrubs earlier plaintext values of the field from Record Changes.
  - Reads of Record Changes mask unencrypted values of the recorded entity's encrypted fields and keep a stored encrypted value only for fields that send encrypted values or allow decryption in the API; the change description reads as the sentinel where it may describe a masked value. This covers RunView, record loads, the record history lookup and GraphQL. A Record Changes read that lists its columns also returns EntityID. Aggregates and ad-hoc SQL over `MJ: Record Changes` are refused for non-system callers; read change history with RunView.
  - A save never stores the sentinel: an update keeps the stored value and a create stores null. An update always passes the primary key to the update procedure.
  - GraphQL reads send a value of an encrypted field that is not yet encrypted only when the field allows decryption in the API; otherwise they send its ciphertext (when configured) or the sentinel. This includes the cached view read (`RunViewsWithCacheCheck`) the record the delete mutation returns, and transaction group results.
  - The same encrypted-field rule applies to the REST entity and view endpoints, the MCP entity tools, A2A entity operations, the Get Record, Get Records and Delete Record actions and agent data preloading, through a new `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` helper in core. REST views and agent data sources return plain rows. REST views check that a saved view belongs to the named entity.
  - Action Execution Logs do not store the values of secret-named parameters or of secret-named keys inside object parameters.
  - A message marked `ContainsSecrets` is logged without its body; magic-link invites set it.
  - Metadata (and the line migration `V202611161610`) encrypts the MCP server OAuth client secret, the OAuth client registration secret, access token and registration response, and MCP connection environment variables. The UI role no longer reads Credentials, O Auth Client Registrations or Communication Logs, and reads only its own Action Execution Logs.
  - On the server, `CredentialEngine` loads its shared credential cache as the MJ system user (`GetSystemUserLookup`), and MJAPI registers that lookup on both SQL Server and PostgreSQL.

- 7bcc1e2: When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck), the REST view endpoints, the MCP server's view tools, the A2A server's entity query and the entity communication recipient view now return a fixed message, whether the provider returns the failure or throws it. The provider's message is written to the server log.
- 01e6865: Security fix in the MCP and A2A view tools: a caller's filter and sort get the same checks the GraphQL and REST view routes apply.
- f63e5ca: Security fix in change history reads. Filters and sorts on the change payload columns of `MJ: Record Changes` are refused for non-system callers; filter on Entity, EntityID, RecordID, Type or ChangedAt.
- 01d014c: Security fix in the MCP agent run tools.
- 84638f0: Security fix in the MCP agent run tools (step data): the step data tool now returns its data in the response.
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [2f32503]
- Updated dependencies [7bcc1e2]
- Updated dependencies [03d98dd]
- Updated dependencies [01e6865]
- Updated dependencies [f63e5ca]
- Updated dependencies [fa1dad3]
- Updated dependencies [816dc6b]
- Updated dependencies [bad64c0]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/actions-base@5.51.11
  - @memberjunction/actions@5.51.11
  - @memberjunction/encryption@5.51.11
  - @memberjunction/server@5.51.11
  - @memberjunction/credentials@5.51.11
  - @memberjunction/generic-database-provider@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/ai-agents@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/aiengine@5.51.11
  - @memberjunction/api-keys@5.51.11
  - @memberjunction/auth-providers@5.51.11
  - @memberjunction/server-bootstrap-lite@5.51.11
  - @memberjunction/ai@5.51.11
  - @memberjunction/ai-provider-bundle@5.51.11
  - @memberjunction/config@5.51.11

## 5.51.10

### Patch Changes

- 686baa5: Security fix in server package versions and message limits (#6784).
  - Raises the minimum versions of `body-parser` (2.4.0, and 1.20.9 for the copy Express 4 uses), `ws` (8.23.0), `express-rate-limit` (8.2.2) and `@modelcontextprotocol/sdk` (1.32.2). Root `overrides` keep older copies out of the lock file.
  - Each WebSocket server MJAPI creates now has a message size limit and closes the socket with code 1009 when a client sends a larger message: 1 MiB on the GraphQL subscriptions socket, 2 MiB on the realtime proxy tunnel, and 64 KiB on the Twilio and Vonage media sockets.
  - The MCP Server hands `POST /mcp/messages` requests straight to the SDK transport, which refuses a body larger than 4 MB.
  - From `@modelcontextprotocol/sdk` 1.32.0, MCP HTTP/SSE client transports only follow redirects that stay on the same origin. Configure MCP server URLs with their final host and port.

- 2ef77d0: Security fix in sign-in email verification (#6785).
  - Sign-in refuses an identity provider token whose `email_verified` (or Entra ID `xms_edov`) claim is false, before the user lookup and before automatic user creation. This applies to MJServer sign-in, MCP server bearer tokens and the MCP OAuth proxy.
  - Each auth provider accepts a new `requireVerifiedEmail` option (default off). When it is on, sign-in needs a verified claim and uses only the token's `email` claim to find the user.

- ef19353: Security fix in record access checks.
- 1804af4: Security fix in MCP server sessions (#7432).
  - Clients must send credentials on every request to `/mcp` and `/mcp/messages`, as the MCP authorization spec requires.
  - A request for a session ID the server does not have gets HTTP 404 (the Streamable HTTP signal to start a new session) instead of 400.
  - New setting `mcpServerSettings.userCacheMaxAgeSeconds` (default 60, `0` turns it off): before authenticating, the server reloads its cached users and roles from the database when that cache is older than this.
  - Messages on the legacy SSE transport (`/mcp/messages`) no longer fail with `400 Invalid message` when the OAuth proxy is enabled.

- Updated dependencies [1b04a9d]
- Updated dependencies [2339058]
- Updated dependencies [0eb8b26]
- Updated dependencies [2a5b6f5]
- Updated dependencies [686baa5]
- Updated dependencies [2ef77d0]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [3610088]
- Updated dependencies [8e5cb28]
- Updated dependencies [00d8e94]
- Updated dependencies [b49986a]
- Updated dependencies [6df9bb9]
- Updated dependencies [9fdb8f0]
- Updated dependencies [8b8643e]
- Updated dependencies [1361a93]
- Updated dependencies [e1f383d]
- Updated dependencies [1672886]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/server@5.51.10
  - @memberjunction/ai-agents@5.51.10
  - @memberjunction/aiengine@5.51.10
  - @memberjunction/server-bootstrap-lite@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/api-keys@5.51.10
  - @memberjunction/actions@5.51.10
  - @memberjunction/auth-providers@5.51.10
  - @memberjunction/credentials@5.51.10
  - @memberjunction/encryption@5.51.10
  - @memberjunction/ai-provider-bundle@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/config@5.51.10
  - @memberjunction/global@5.51.10

## 5.51.9

### Patch Changes

- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/server@5.51.9
  - @memberjunction/server-bootstrap-lite@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/ai-agents@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/aiengine@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/api-keys@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/actions@5.51.9
  - @memberjunction/auth-providers@5.51.9
  - @memberjunction/credentials@5.51.9
  - @memberjunction/encryption@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/ai-provider-bundle@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/config@5.51.9
  - @memberjunction/global@5.51.9

## 5.51.8

### Patch Changes

- Updated dependencies [be3a8da]
- Updated dependencies [f125894]
  - @memberjunction/server@5.51.8
  - @memberjunction/core@5.51.8
  - @memberjunction/ai-agents@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/aiengine@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/api-keys@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/actions@5.51.8
  - @memberjunction/auth-providers@5.51.8
  - @memberjunction/credentials@5.51.8
  - @memberjunction/encryption@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/server-bootstrap-lite@5.51.8
  - @memberjunction/ai-provider-bundle@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/config@5.51.8
  - @memberjunction/global@5.51.8

## 5.51.7

### Patch Changes

- Updated dependencies [323f5bf]
- Updated dependencies [1065e96]
  - @memberjunction/server@5.51.7
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-agents@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/aiengine@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/api-keys@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/actions@5.51.7
  - @memberjunction/auth-providers@5.51.7
  - @memberjunction/credentials@5.51.7
  - @memberjunction/encryption@5.51.7
  - @memberjunction/server-bootstrap-lite@5.51.7
  - @memberjunction/ai-provider-bundle@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/config@5.51.7
  - @memberjunction/global@5.51.7

## 5.51.6

### Patch Changes

- 594c8b1: Fix escaping order in string handling flagged by CodeQL: Google Drive queries escape backslashes before quotes, and folder lookups, file-type filters and provider-specific values are escaped too (a name with a quote no longer breaks the query), skill frontmatter and `WWW-Authenticate` descriptions escape backslashes, Component Studio emits valid accessors for non-identifier display fields and quotes field names as string literals, HTML entity decoders decode each entity once (`&amp;lt;` stays `&lt;`), the mobile HTML renderer drops out-of-range numeric entities instead of throwing, new-user domain patterns treat regex metacharacters literally, and two no-op replaces in the LinkedIn article action are removed.
- fade0f4: Security hardening sweep: Data Mapper refuses templates that reach JavaScript internals (SSTI defense) and drops nunjucks function globals; HTTP Request action strips credential headers on cross-origin redirects; /media serves only passive content types inline (attachment otherwise) and adds Referrer-Policy: no-referrer; REST transport now enforces API-key scopes (entity:create/update/delete, view:run, view:batch) like GraphQL, including on the entity list route; multi-tenancy header mode rejects requests that omit the tenant header instead of degrading to an unscoped session (admin roles and the system user exempt); MCP server stops accepting API keys from query strings and compares the system key in constant time; CSV export neutralizes leading formula characters in text cells (signed numbers stay as they are); user-search terms refuse structural SQL characters when a UserSearchParamFormatAPI format splices the term outside a string literal.
- Updated dependencies [14adf22]
- Updated dependencies [8dcd058]
- Updated dependencies [594c8b1]
- Updated dependencies [cae3fed]
- Updated dependencies [18b8eb9]
- Updated dependencies [0052031]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [fade0f4]
- Updated dependencies [fade0f4]
- Updated dependencies [89ea11a]
- Updated dependencies [dc33c7f]
  - @memberjunction/server@5.51.6
  - @memberjunction/global@5.51.6
  - @memberjunction/ai-agents@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/aiengine@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/api-keys@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/actions@5.51.6
  - @memberjunction/auth-providers@5.51.6
  - @memberjunction/credentials@5.51.6
  - @memberjunction/encryption@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/server-bootstrap-lite@5.51.6
  - @memberjunction/ai-provider-bundle@5.51.6
  - @memberjunction/config@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [5115043]
  - @memberjunction/api-keys@5.51.5
  - @memberjunction/core@5.51.5
  - @memberjunction/server@5.51.5
  - @memberjunction/ai-agents@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/aiengine@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/actions@5.51.5
  - @memberjunction/auth-providers@5.51.5
  - @memberjunction/credentials@5.51.5
  - @memberjunction/encryption@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/server-bootstrap-lite@5.51.5
  - @memberjunction/ai-provider-bundle@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/config@5.51.5
  - @memberjunction/global@5.51.5

## 5.51.4

### Patch Changes

- Updated dependencies [9d60dfc]
- Updated dependencies [4349a70]
- Updated dependencies [ef7738f]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [59e42d5]
- Updated dependencies [3e25fab]
- Updated dependencies [5f9df91]
- Updated dependencies [a907eae]
- Updated dependencies [6901aaa]
- Updated dependencies [c3ab75e]
- Updated dependencies [75e94d7]
- Updated dependencies [7ed8f3d]
- Updated dependencies [612f08e]
- Updated dependencies [a959528]
- Updated dependencies [d120f2e]
- Updated dependencies [05a3b17]
- Updated dependencies [d4b1edf]
- Updated dependencies [f761180]
- Updated dependencies [6140c8f]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [d59ca3f]
- Updated dependencies [714400d]
- Updated dependencies [adf661f]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
- Updated dependencies [4dc13db]
  - @memberjunction/ai-agents@5.51.4
  - @memberjunction/server@5.51.4
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/server-bootstrap-lite@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/actions@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/aiengine@5.51.4
  - @memberjunction/api-keys@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/auth-providers@5.51.4
  - @memberjunction/credentials@5.51.4
  - @memberjunction/encryption@5.51.4
  - @memberjunction/ai-provider-bundle@5.51.4
  - @memberjunction/ai@5.51.4
  - @memberjunction/config@5.51.4

## 5.51.3

### Patch Changes

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [d492f0c]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/server@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/credentials@5.51.3
  - @memberjunction/ai-agents@5.51.3
  - @memberjunction/aiengine@5.51.3
  - @memberjunction/api-keys@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/actions@5.51.3
  - @memberjunction/auth-providers@5.51.3
  - @memberjunction/encryption@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/server-bootstrap-lite@5.51.3
  - @memberjunction/ai@5.51.3
  - @memberjunction/ai-provider-bundle@5.51.3
  - @memberjunction/config@5.51.3

## 5.51.2

### Patch Changes

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
- Updated dependencies [22cb904]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/aiengine@5.51.2
  - @memberjunction/ai-agents@5.51.2
  - @memberjunction/server@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/api-keys@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/actions@5.51.2
  - @memberjunction/auth-providers@5.51.2
  - @memberjunction/credentials@5.51.2
  - @memberjunction/encryption@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/server-bootstrap-lite@5.51.2
  - @memberjunction/ai-provider-bundle@5.51.2
  - @memberjunction/config@5.51.2

## 5.51.1

### Patch Changes

- cc6f321: security: validate and escape user-supplied values in SQL text-building paths, pin JWT algorithms, and compare the system API key in constant time

  Two upstream security commits landed without changesets; this records them for the release notes. All changes are additive/defensive and preserve existing behavior for legitimate inputs.

  **SQL filter validation (`@memberjunction/global`, `@memberjunction/core`, `@memberjunction/generic-database-provider`).**
  - `RunView`'s `ExcludeUserViewRunID` — a GraphQL string input — was interpolated raw into the view `WHERE` clause with no validation, unlike every sibling clause (`ExtraFilter`, `UserSearchString`, `OverrideExcludeFilter` all pass through `ValidateUserProvidedSQLClause`). The value is only ever a `UserViewRun` GUID, so it is now rejected unless it is a well-formed GUID, closing an authenticated injection sink that bypassed entity permissions and row-level security.
  - `DatabaseProviderBase.ValidateUserProvidedSQLClause` now denies `WAITFOR`, the time-based blind-injection vector. No legitimate filter or order-by clause uses it, and the intended subquery capability of `ExtraFilter` is unaffected.
  - `SQLExpressionValidator` now denies references to database system catalogs and metadata objects (`sys.*`, `INFORMATION_SCHEMA`, `syslogins`, `pg_catalog.*`, `pg_authid`/`pg_shadow`/`pg_user`/`pg_roles`) in **all** validation contexts, including `full_query`. These objects sit outside MemberJunction's entity-permission model, so permitting them turned a validated `SELECT` into a schema-enumeration and credential-exfiltration primitive. String literals are stripped before the check runs, so a literal value such as `'sys.x'` is still allowed.

  **Value escaping and parameterization (`@memberjunction/server`, `@memberjunction/core`, `@memberjunction/generic-database-provider`).**
  - `ReportResolver.CreateReportFromConversationDetailID` now binds `ConversationDetailID` through a parameterized `mssql` request as a `UniqueIdentifier` instead of interpolating it into the query string.
  - `GenericDatabaseProvider.CheckRecordRLS` now escapes embedded single quotes in primary-key values before building its `WHERE` clause, mirroring the escaping already present in the `Load()` path.
  - `RowLevelSecurityFilterInfo.MarkupFilterText` now escapes embedded single quotes in substituted user-property values, and treats `undefined` the same as `null`/object — leaving the token unresolved instead of substituting the literal string `"undefined"`.

  **Authentication hardening (`@memberjunction/server`, `@memberjunction/ai-mcp-server`).**
  - The superadmin `MJ_API_KEY` comparison in `getUserPayload` was a plain `===`, which short-circuits on the first differing byte and leaks a timing side channel. Both sides are now hashed to fixed-length SHA-256 digests and compared with `timingSafeEqual`.
  - JWT verification now explicitly pins the accepted signature algorithms to the asymmetric family (`RS256`/`RS384`/`RS512`, `ES256`/`ES384`/`ES512`, `PS256`) on both MJServer's issuer path and MCPServer's JWKS path — defense in depth against `alg=none` and RS256-to-HS256 confusion.

  Regression suites in each affected package pin the new behavior.

- Updated dependencies [c0c3a0d]
- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/actions@5.51.1
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/server@5.51.1
  - @memberjunction/api-keys@5.51.1
  - @memberjunction/ai-agents@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/server-bootstrap-lite@5.51.1
  - @memberjunction/ai@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/aiengine@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/auth-providers@5.51.1
  - @memberjunction/credentials@5.51.1
  - @memberjunction/encryption@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/ai-provider-bundle@5.51.1
  - @memberjunction/config@5.51.1

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/server@5.51.0
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/server-bootstrap-lite@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/api-keys@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/auth-providers@5.51.0
  - @memberjunction/credentials@5.51.0
  - @memberjunction/encryption@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/config@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [dd04a24]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/server@5.50.0
  - @memberjunction/server-bootstrap-lite@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/config@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/api-keys@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/credentials@5.50.0
  - @memberjunction/encryption@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/auth-providers@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [5e93c10]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [0e52ff6]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [3d0255b]
- Updated dependencies [7af258e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [693973b]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [f1ab36f]
- Updated dependencies [4a03c37]
- Updated dependencies [b52ffa8]
- Updated dependencies [de86aa5]
- Updated dependencies [85575cf]
- Updated dependencies [5473e9a]
- Updated dependencies [3355951]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
- Updated dependencies [b5a8e3f]
  - @memberjunction/server@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/server-bootstrap-lite@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/auth-providers@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/api-keys@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/credentials@5.49.0
  - @memberjunction/encryption@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0
  - @memberjunction/config@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [8a88366]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/server@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/api-keys@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/auth-providers@5.48.0
  - @memberjunction/credentials@5.48.0
  - @memberjunction/encryption@5.48.0
  - @memberjunction/server-bootstrap-lite@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/config@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/api-keys@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/auth-providers@5.47.0
  - @memberjunction/credentials@5.47.0
  - @memberjunction/encryption@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/server@5.47.0
  - @memberjunction/server-bootstrap-lite@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/config@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/server@5.46.0
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/api-keys@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/auth-providers@5.46.0
  - @memberjunction/credentials@5.46.0
  - @memberjunction/encryption@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/server-bootstrap-lite@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/config@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
- Updated dependencies [108a1d3]
- Updated dependencies [aedfe44]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/server@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/server-bootstrap-lite@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/api-keys@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/auth-providers@5.45.1
  - @memberjunction/config@5.45.1
  - @memberjunction/credentials@5.45.1
  - @memberjunction/encryption@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/server@5.45.0
  - @memberjunction/server-bootstrap-lite@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/api-keys@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/auth-providers@5.45.0
  - @memberjunction/credentials@5.45.0
  - @memberjunction/encryption@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0
  - @memberjunction/config@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/server-bootstrap-lite@5.44.0
  - @memberjunction/auth-providers@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/api-keys@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/credentials@5.44.0
  - @memberjunction/encryption@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0
  - @memberjunction/config@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/server@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/api-keys@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/auth-providers@5.43.0
  - @memberjunction/credentials@5.43.0
  - @memberjunction/encryption@5.43.0
  - @memberjunction/server-bootstrap-lite@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0
  - @memberjunction/config@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [a37bc0c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [008f449]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [3ee0f22]
- Updated dependencies [da5a3dd]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/server@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/auth-providers@5.42.0
  - @memberjunction/server-bootstrap-lite@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/api-keys@5.42.0
  - @memberjunction/credentials@5.42.0
  - @memberjunction/encryption@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0
  - @memberjunction/config@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [a69b0fa]
- Updated dependencies [6f227ab]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [34d17e2]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [cb1c102]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/server@5.41.0
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/server-bootstrap-lite@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/api-keys@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/auth-providers@5.41.0
  - @memberjunction/credentials@5.41.0
  - @memberjunction/encryption@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/config@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [3da89ef]
- Updated dependencies [1131ff9]
  - @memberjunction/server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/server-bootstrap-lite@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/api-keys@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/auth-providers@5.40.2
  - @memberjunction/config@5.40.2
  - @memberjunction/credentials@5.40.2
  - @memberjunction/encryption@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/api-keys@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/auth-providers@5.40.1
  - @memberjunction/credentials@5.40.1
  - @memberjunction/encryption@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/server@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/server-bootstrap-lite@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/config@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [7bbfd62]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [6ea4de7]
  - @memberjunction/server@5.40.0
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/api-keys@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/auth-providers@5.40.0
  - @memberjunction/server-bootstrap-lite@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/credentials@5.40.0
  - @memberjunction/encryption@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/config@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [7dfacc7]
- Updated dependencies [0bef51b]
- Updated dependencies [eaee99f]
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
- Updated dependencies [984f74e]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/server@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/server-bootstrap-lite@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/api-keys@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/auth-providers@5.39.0
  - @memberjunction/credentials@5.39.0
  - @memberjunction/encryption@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/config@5.39.0

## 5.38.0

### Patch Changes

- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [b26d0ee]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/server@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/server-bootstrap-lite@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/api-keys@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/auth-providers@5.38.0
  - @memberjunction/credentials@5.38.0
  - @memberjunction/encryption@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0
  - @memberjunction/config@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [464f30c]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/server-bootstrap-lite@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/server@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/api-keys@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/auth-providers@5.37.0
  - @memberjunction/credentials@5.37.0
  - @memberjunction/encryption@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/config@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [f29b7c0]
- Updated dependencies [1c0fce9]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server@5.36.0
  - @memberjunction/server-bootstrap-lite@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/api-keys@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/credentials@5.36.0
  - @memberjunction/encryption@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/auth-providers@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/config@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [77e4782]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/server@5.35.0
  - @memberjunction/server-bootstrap-lite@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/api-keys@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/auth-providers@5.35.0
  - @memberjunction/credentials@5.35.0
  - @memberjunction/encryption@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/config@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/server@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/api-keys@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/auth-providers@5.34.1
  - @memberjunction/credentials@5.34.1
  - @memberjunction/encryption@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/server-bootstrap-lite@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/config@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [9081314]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/server@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/api-keys@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/config@5.34.0
  - @memberjunction/credentials@5.34.0
  - @memberjunction/encryption@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/server-bootstrap-lite@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/auth-providers@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [7716c98]
  - @memberjunction/core@5.33.0
  - @memberjunction/server@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/api-keys@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/auth-providers@5.33.0
  - @memberjunction/credentials@5.33.0
  - @memberjunction/encryption@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/server-bootstrap-lite@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0
  - @memberjunction/config@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/server@5.32.0
  - @memberjunction/server-bootstrap-lite@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/api-keys@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/auth-providers@5.32.0
  - @memberjunction/credentials@5.32.0
  - @memberjunction/encryption@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/config@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/server@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/api-keys@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/auth-providers@5.31.0
  - @memberjunction/config@5.31.0
  - @memberjunction/credentials@5.31.0
  - @memberjunction/encryption@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/server-bootstrap-lite@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/api-keys@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/auth-providers@5.30.1
- @memberjunction/config@5.30.1
- @memberjunction/credentials@5.30.1
- @memberjunction/encryption@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/server@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/server-bootstrap-lite@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [366e646]
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/server-bootstrap-lite@5.30.0
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/encryption@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/api-keys@5.30.0
  - @memberjunction/credentials@5.30.0
  - @memberjunction/auth-providers@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/config@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [5585961]
- Updated dependencies [7006276]
- Updated dependencies [90a0fec]
  - @memberjunction/server@5.29.0
  - @memberjunction/server-bootstrap-lite@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/api-keys@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/auth-providers@5.29.0
  - @memberjunction/credentials@5.29.0
  - @memberjunction/encryption@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/config@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [1d62875]
- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/server@5.28.0
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/api-keys@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/auth-providers@5.28.0
  - @memberjunction/credentials@5.28.0
  - @memberjunction/encryption@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/server-bootstrap-lite@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/config@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
- Updated dependencies [6c39ff0]
  - @memberjunction/global@5.27.1
  - @memberjunction/server@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/api-keys@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/auth-providers@5.27.1
  - @memberjunction/credentials@5.27.1
  - @memberjunction/encryption@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/server-bootstrap-lite@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1
  - @memberjunction/config@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/server-bootstrap-lite@5.27.0
- @memberjunction/server@5.27.0
- @memberjunction/sqlserver-dataprovider@5.27.0
- @memberjunction/ai-agents@5.27.0
- @memberjunction/ai@5.27.0
- @memberjunction/ai-core-plus@5.27.0
- @memberjunction/aiengine@5.27.0
- @memberjunction/ai-prompts@5.27.0
- @memberjunction/ai-provider-bundle@5.27.0
- @memberjunction/api-keys@5.27.0
- @memberjunction/actions-base@5.27.0
- @memberjunction/actions@5.27.0
- @memberjunction/auth-providers@5.27.0
- @memberjunction/config@5.27.0
- @memberjunction/credentials@5.27.0
- @memberjunction/encryption@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/server@5.26.0
  - @memberjunction/server-bootstrap-lite@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/api-keys@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/credentials@5.26.0
  - @memberjunction/encryption@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/auth-providers@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/config@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- 022903f: Support Full Access in MCP Server
- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/server@5.25.0
  - @memberjunction/server-bootstrap-lite@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/api-keys@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/auth-providers@5.25.0
  - @memberjunction/credentials@5.25.0
  - @memberjunction/encryption@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/config@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- f9792d1: Add custom tool provider extension hook for MCP server and add retry with exponential backoff for React CDN bootstrap failures
- Updated dependencies [c318a0c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/server@5.24.0
  - @memberjunction/server-bootstrap-lite@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/api-keys@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/auth-providers@5.24.0
  - @memberjunction/credentials@5.24.0
  - @memberjunction/encryption@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/config@5.24.0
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
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/server@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/api-keys@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/auth-providers@5.23.0
  - @memberjunction/credentials@5.23.0
  - @memberjunction/encryption@5.23.0
  - @memberjunction/server-bootstrap-lite@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0
  - @memberjunction/config@5.23.0

## 5.22.0

### Patch Changes

- e123e4b: bug fixes for RunView cache, Data Explorer, and MCP OAuth scopes
- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [21e0b69]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/server@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/server-bootstrap-lite@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/api-keys@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/auth-providers@5.22.0
  - @memberjunction/credentials@5.22.0
  - @memberjunction/encryption@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/config@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/core@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/server@5.21.0
  - @memberjunction/server-bootstrap-lite@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/api-keys@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/auth-providers@5.21.0
  - @memberjunction/credentials@5.21.0
  - @memberjunction/encryption@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/config@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/server@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/server-bootstrap-lite@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/api-keys@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/auth-providers@5.20.0
  - @memberjunction/credentials@5.20.0
  - @memberjunction/encryption@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/config@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/server@5.19.0
  - @memberjunction/server-bootstrap-lite@5.19.0
  - @memberjunction/ai@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/aiengine@5.19.0
  - @memberjunction/ai-prompts@5.19.0
  - @memberjunction/ai-provider-bundle@5.19.0
  - @memberjunction/api-keys@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/auth-providers@5.19.0
  - @memberjunction/config@5.19.0
  - @memberjunction/credentials@5.19.0
  - @memberjunction/encryption@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/global@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [5f91957]
- Updated dependencies [48f7296]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/server@5.18.0
  - @memberjunction/server-bootstrap-lite@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/api-keys@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/auth-providers@5.18.0
  - @memberjunction/config@5.18.0
  - @memberjunction/credentials@5.18.0
  - @memberjunction/encryption@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [bbfbf5e]
- Updated dependencies [001fd3e]
- Updated dependencies [ecf8b77]
- Updated dependencies [9881045]
  - @memberjunction/server@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/server-bootstrap-lite@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/api-keys@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/auth-providers@5.17.0
  - @memberjunction/credentials@5.17.0
  - @memberjunction/encryption@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/config@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [526cfb8]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/server@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/api-keys@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/auth-providers@5.16.0
  - @memberjunction/credentials@5.16.0
  - @memberjunction/encryption@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/server-bootstrap-lite@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/config@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/api-keys@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/credentials@5.15.0
  - @memberjunction/encryption@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/server@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/server-bootstrap-lite@5.15.0
  - @memberjunction/config@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/server@5.14.0
  - @memberjunction/server-bootstrap-lite@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/api-keys@5.14.0
  - @memberjunction/credentials@5.14.0
  - @memberjunction/encryption@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/config@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/server@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/api-keys@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/credentials@5.13.0
  - @memberjunction/encryption@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/server-bootstrap-lite@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0
  - @memberjunction/config@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/server-bootstrap-lite@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/api-keys@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/credentials@5.12.0
  - @memberjunction/encryption@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/config@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/server@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/api-keys@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/credentials@5.11.0
  - @memberjunction/encryption@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/server-bootstrap-lite@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/config@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/aiengine@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/api-keys@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/config@5.10.1
- @memberjunction/credentials@5.10.1
- @memberjunction/encryption@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/server@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1
- @memberjunction/server-bootstrap-lite@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [4e298b7]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/server@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/api-keys@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/credentials@5.10.0
  - @memberjunction/encryption@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/server-bootstrap-lite@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/config@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/server@5.9.0
  - @memberjunction/server-bootstrap-lite@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/api-keys@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/credentials@5.9.0
  - @memberjunction/encryption@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0
  - @memberjunction/config@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [064cf3a]
- Updated dependencies [0753249]
  - @memberjunction/api-keys@5.8.0
  - @memberjunction/server@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/server-bootstrap-lite@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/credentials@5.8.0
  - @memberjunction/encryption@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/config@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/server-bootstrap-lite@5.7.0
  - @memberjunction/api-keys@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/credentials@5.7.0
  - @memberjunction/encryption@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/config@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/api-keys@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/credentials@5.6.0
  - @memberjunction/encryption@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/server@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/server-bootstrap-lite@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/config@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- 0bbefcd: Fix multi-audience support for same-issuer auth providers. When multiple Auth0 apps share the same domain but have different audiences (client IDs), token validation now considers all matching providers instead of only the first one.
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [0bbefcd]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/server-bootstrap-lite@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/server@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/api-keys@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/config@5.5.0
  - @memberjunction/credentials@5.5.0
  - @memberjunction/encryption@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/api-keys@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/config@5.4.1
- @memberjunction/credentials@5.4.1
- @memberjunction/encryption@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/server@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/server-bootstrap-lite@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [8a11457]
- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
  - @memberjunction/server@5.4.0
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/server-bootstrap-lite@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/api-keys@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/credentials@5.4.0
  - @memberjunction/encryption@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/config@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/server@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/api-keys@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/config@5.3.1
- @memberjunction/credentials@5.3.1
- @memberjunction/encryption@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/server-bootstrap-lite@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [a6aea29]
- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/server@5.3.0
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/server-bootstrap-lite@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/api-keys@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/credentials@5.3.0
  - @memberjunction/encryption@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/config@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 0dab325: Fix duplicate tool registration crash during MCP session initialization caused by overlapping agent tool config patterns
- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- 2c91a50: Improvements to tool dedup
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server@5.2.0
  - @memberjunction/server-bootstrap-lite@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/api-keys@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/credentials@5.2.0
  - @memberjunction/encryption@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/config@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [f426d43]
- Updated dependencies [61079e9]
  - @memberjunction/server-bootstrap-lite@5.1.0
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/api-keys@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/credentials@5.1.0
  - @memberjunction/encryption@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/server@5.1.0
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
  - @memberjunction/server@5.0.0
  - @memberjunction/server-bootstrap-lite@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/api-keys@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/config@5.0.0
  - @memberjunction/credentials@5.0.0
  - @memberjunction/encryption@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/api-keys@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/credentials@4.4.0
  - @memberjunction/encryption@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/server@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/server-bootstrap-lite@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/config@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/aiengine@4.3.1
- @memberjunction/ai-prompts@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/api-keys@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/config@4.3.1
- @memberjunction/credentials@4.3.1
- @memberjunction/encryption@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/server@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1
- @memberjunction/server-bootstrap-lite@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/server@4.3.0
  - @memberjunction/server-bootstrap-lite@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/api-keys@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/credentials@4.3.0
  - @memberjunction/encryption@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/config@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/server@4.2.0
  - @memberjunction/ai-agents@4.2.0
  - @memberjunction/ai@4.2.0
  - @memberjunction/ai-core-plus@4.2.0
  - @memberjunction/aiengine@4.2.0
  - @memberjunction/ai-prompts@4.2.0
  - @memberjunction/ai-provider-bundle@4.2.0
  - @memberjunction/api-keys@4.2.0
  - @memberjunction/actions-base@4.2.0
  - @memberjunction/actions@4.2.0
  - @memberjunction/config@4.2.0
  - @memberjunction/credentials@4.2.0
  - @memberjunction/encryption@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/core-entities@4.2.0
  - @memberjunction/global@4.2.0
  - @memberjunction/sqlserver-dataprovider@4.2.0
  - @memberjunction/server-bootstrap-lite@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/server-bootstrap-lite@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/server@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/api-keys@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/credentials@4.1.0
  - @memberjunction/encryption@4.1.0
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
- Updated dependencies [7aa23e7]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/aiengine@4.0.0
  - @memberjunction/server@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/api-keys@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/config@4.0.0
  - @memberjunction/credentials@4.0.0
  - @memberjunction/encryption@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/server-bootstrap-lite@4.0.0

## 3.4.0

### Minor Changes

- ef7acd8: migration
- 4e62761: Add OAuth 2.1 proxy with scope-based authorization
  - OAuth 2.1 authorization server with dynamic client registration (RFC 7591)
  - Scope-based access control with hierarchical matching (parent scope grants all children)
  - New API scopes: action:read, agent:read, query:read, prompt:read, communication:read
  - Proxy-signed JWTs with consistent format across all upstream providers

### Patch Changes

- Updated dependencies [d596467]
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [e552e5f]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/server@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/config@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/api-keys@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/credentials@3.4.0
  - @memberjunction/encryption@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Minor Changes

- 6ccd9d0: migration from metadata sync so marking this as minor
- 3f17579: migration

### Patch Changes

- da33601: no migration
- 823192a: no migration
- d6aa42a: no migration
- Updated dependencies [ad32a98]
- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
- Updated dependencies [6ccd9d0]
- Updated dependencies [da33601]
- Updated dependencies [3f17579]
  - @memberjunction/server@3.3.0
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/credentials@3.3.0
  - @memberjunction/encryption@3.3.0
  - @memberjunction/api-keys@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai-provider-bundle@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/config@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [cbd2714]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/server@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/config@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- Updated dependencies [8c0b624]
  - @memberjunction/server@3.1.1
  - @memberjunction/ai-agents@3.1.1
  - @memberjunction/ai@3.1.1
  - @memberjunction/ai-core-plus@3.1.1
  - @memberjunction/aiengine@3.1.1
  - @memberjunction/config@3.1.1
  - @memberjunction/core@3.1.1
  - @memberjunction/core-entities@3.1.1
  - @memberjunction/global@3.1.1
  - @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/server@3.0.0
  - @memberjunction/config@3.0.0
  - @memberjunction/ai-agents@3.0.0
  - @memberjunction/ai@3.0.0
  - @memberjunction/ai-core-plus@3.0.0
  - @memberjunction/aiengine@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/core-entities@3.0.0
  - @memberjunction/global@3.0.0
  - @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [573179f]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-agents@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-agents@2.126.1
- @memberjunction/ai@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agents@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agents@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- 6de83ec: Add component linter enhancements with type inference and control flow analysis, DBAutoDoc query generation features, MCP server diagnostic tools, metadata sync improvements, and enhanced JWKS client with HTTP keep-alive connections and connection pooling to prevent socket hangups
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/global@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [a2901ff]
- Updated dependencies [264c57a]
- Updated dependencies [a49a7a8]
- Updated dependencies [096ece6]
- Updated dependencies [7dcfd9c]
- Updated dependencies [78721d8]
  - @memberjunction/ai-agents@2.118.0
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0

## 2.114.0

### Patch Changes

- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [ed74bb8]
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai-agents@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/global@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Patch Changes

- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [8f1384a]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e2a6338]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [d205a6c]
- Updated dependencies [656d86c]
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Patch Changes

- @memberjunction/ai-agents@2.107.0
- @memberjunction/core@2.107.0
- @memberjunction/core-entities@2.107.0
- @memberjunction/global@2.107.0
- @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/ai-agents@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/global@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0

## 2.105.0

### Patch Changes

- Updated dependencies [4807f35]
- Updated dependencies [d66070e]
- Updated dependencies [9b67e0c]
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai-agents@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 7980171: entity name corrections

  ### Features
  - **Resizable & Draggable Dialogs**: Converted all AI Agent dialog
    types from DialogService to WindowService
    - Added corner resizing and drag-and-drop movement capabilities for
      all 7 dialog types
    - Fixed z-index layering issues to render above MJExplorer banner
    - Improved dialog styling with enhanced CSS and layout fixes
  - **Enhanced AI Agent Form**: Major improvements to
    ai-agent-form.component with expanded HTML layout and comprehensive
    styling

  ### Bug Fixes
  - **Critical Entity Name Corrections**: Fixed entity references to use
    proper "MJ: " prefix for newer core entities
    - Fixed 'AI Agent Prompts' → 'MJ: AI Agent Prompts' (3 occurrences)
    - Fixed 'AI Agent Runs' → 'MJ: AI Agent Runs' (4 occurrences)
    - Ensures all entity references work correctly with the
      MemberJunction framework and prevents runtime errors

  ### Documentation
  - Updated CLAUDE.md with comprehensive entity naming guidelines
  - Added complete list of all 23 core entities requiring "MJ: " prefix
  - Added warning section with code examples to prevent future entity
    naming issues

  ### Impact
  - **Enhanced User Experience**: All AI Agent dialogs now provide
    modern, resizable, and draggable interfaces
  - **Database Compatibility**: Ensures proper entity schema compliance
    across all AI services
  - **Developer Guidance**: Comprehensive documentation prevents future
    entity naming conflicts

- Updated dependencies [2ff5428]
- Updated dependencies [9ad6353]
- Updated dependencies [6e7f14a]
- Updated dependencies [e6df147]
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/ai-agents@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/ai-agents@2.103.0
  - @memberjunction/global@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/ai-agents@2.100.3
- @memberjunction/sqlserver-dataprovider@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-agents@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/global@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-agents@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/global@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-agents@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [830815e]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/ai-agents@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-agents@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/global@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0

## 2.97.0

### Patch Changes

- Updated dependencies [dc497d5]
  - @memberjunction/ai-agents@2.97.0
  - @memberjunction/core-entities@2.97.0
  - @memberjunction/sqlserver-dataprovider@2.97.0
  - @memberjunction/core@2.97.0
  - @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-agents@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-agents@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/ai-agents@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-agents@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/ai-agents@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/ai-agents@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/ai-agents@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/ai-agents@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/ai-agents@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-agents@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/ai-agents@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [747455a]
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/ai-agents@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/ai-agents@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
- Updated dependencies [1eebeda]
  - @memberjunction/core@2.83.0
  - @memberjunction/ai-agents@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-agents@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Patch Changes

- Updated dependencies [42a6954]
- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/ai-agents@2.81.0
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-agents@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/global@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/ai-agents@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [db0e5ed]
  - @memberjunction/ai-agents@2.79.0
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai-agents@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/ai-agents@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [b9a94a9]
- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/ai-agents@2.76.0
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Patch Changes

- @memberjunction/ai-agents@2.75.0
- @memberjunction/sqlserver-dataprovider@2.75.0
- @memberjunction/core@2.75.0
- @memberjunction/core-entities@2.75.0
- @memberjunction/global@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [9ff358d]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/ai-agents@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [eab6a48]
- Updated dependencies [e99336f]
- Updated dependencies [eebfb9a]
  - @memberjunction/ai-agents@2.73.0
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/sqlserver-dataprovider@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
- Updated dependencies [57375c3]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ai-agents@2.72.0
  - @memberjunction/sqlserver-dataprovider@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [11e9d0b]
- Updated dependencies [5a127bb]
- Updated dependencies [91188ab]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai-agents@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai-agents@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/sqlserver-dataprovider@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ai-agents@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/sqlserver-dataprovider@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
- Updated dependencies [b4a92ae]
  - @memberjunction/ai-agents@2.69.0
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/core-entities@2.69.0
  - @memberjunction/sqlserver-dataprovider@2.69.0

## 2.68.0

### Patch Changes

- Updated dependencies [a6b43d0]
- Updated dependencies [f9625d0]
- Updated dependencies [9fac8a4]
- Updated dependencies [b10b7e6]
- Updated dependencies [61c6572]
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/ai-agents@2.68.0
  - @memberjunction/core@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/ai-agents@2.67.0
  - @memberjunction/core@2.67.0
  - @memberjunction/core-entities@2.67.0
  - @memberjunction/global@2.67.0

## 2.66.0

### Patch Changes

- Updated dependencies [8d3d322]
- Updated dependencies [1be2d4c]
- Updated dependencies [a4f3631]
  - @memberjunction/ai-agents@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai-agents@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/core@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/ai-agents@2.64.0
  - @memberjunction/sqlserver-dataprovider@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai-agents@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/sqlserver-dataprovider@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/ai-agents@2.63.0
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/ai-agents@2.62.0
  - @memberjunction/sqlserver-dataprovider@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/ai-agents@2.61.0
  - @memberjunction/sqlserver-dataprovider@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/core@2.60.0
  - @memberjunction/ai-agents@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- Updated dependencies [008fb65]
- Updated dependencies [2d8913a]
  - @memberjunction/ai-agents@2.59.0
  - @memberjunction/core@2.59.0
  - @memberjunction/core-entities@2.59.0
  - @memberjunction/global@2.59.0
  - @memberjunction/sqlserver-dataprovider@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
  - @memberjunction/core@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/ai-agents@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/ai-agents@2.57.0

## 2.56.0

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/ai-agents@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- Updated dependencies [c3a49ff]
- Updated dependencies [659f892]
- Updated dependencies [967bd1d]
  - @memberjunction/ai-agents@2.55.0
  - @memberjunction/sqlserver-dataprovider@2.55.0
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
- Updated dependencies [dfca664]
- Updated dependencies [1273b07]
  - @memberjunction/core@2.54.0
  - @memberjunction/sqlserver-dataprovider@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- Updated dependencies [bddc4ea]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/sqlserver-dataprovider@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/sqlserver-dataprovider@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Patch Changes

- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/sqlserver-dataprovider@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0
- @memberjunction/sqlserver-dataprovider@2.50.0

## 2.49.0

### Minor Changes

- 62cf1b6: Removed TypeORM which resulted in changes to nearly every package

### Patch Changes

- Updated dependencies [2f974e2]
- Updated dependencies [cc52ced]
- Updated dependencies [ca3365f]
- Updated dependencies [db17ed7]
- Updated dependencies [62cf1b6]
  - @memberjunction/core-entities@2.49.0
  - @memberjunction/core@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/sqlserver-dataprovider@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/sqlserver-dataprovider@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- Updated dependencies [3f31192]
  - @memberjunction/sqlserver-dataprovider@2.47.0
  - @memberjunction/core@2.47.0
  - @memberjunction/core-entities@2.47.0
  - @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0
- @memberjunction/sqlserver-dataprovider@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [556ee8d]
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/sqlserver-dataprovider@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- Updated dependencies [fbc30dc]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/sqlserver-dataprovider@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/sqlserver-dataprovider@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1
- @memberjunction/sqlserver-dataprovider@2.42.1

## 2.42.0

### Patch Changes

- Updated dependencies [5c4ff39]
  - @memberjunction/sqlserver-dataprovider@2.42.0
  - @memberjunction/core@2.42.0
  - @memberjunction/core-entities@2.42.0
  - @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/sqlserver-dataprovider@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/sqlserver-dataprovider@2.40.0
- @memberjunction/core@2.40.0
- @memberjunction/core-entities@2.40.0
- @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [c9ccc36]
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/sqlserver-dataprovider@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/sqlserver-dataprovider@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1
- @memberjunction/sqlserver-dataprovider@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/sqlserver-dataprovider@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [9d709e2]
  - @memberjunction/core@2.36.1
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
  - @memberjunction/sqlserver-dataprovider@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/sqlserver-dataprovider@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/sqlserver-dataprovider@2.35.0
- @memberjunction/core@2.35.0
- @memberjunction/core-entities@2.35.0
- @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2
- @memberjunction/sqlserver-dataprovider@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1
- @memberjunction/sqlserver-dataprovider@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/sqlserver-dataprovider@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [02d7391]
  - @memberjunction/sqlserver-dataprovider@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2
- @memberjunction/sqlserver-dataprovider@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1
- @memberjunction/sqlserver-dataprovider@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0
- @memberjunction/sqlserver-dataprovider@2.32.0

## 2.31.0

### Patch Changes

- 67c0b7f: First version of MCP server for MJ and removed unneeded file from AIEngine project
- fd10655: Clean up tool naming to support Claude Desktop stricter naming requriements - no spaces
- 277ac2f: Stubbed out Action Tools code
  - @memberjunction/sqlserver-dataprovider@2.31.0
  - @memberjunction/core@2.31.0
  - @memberjunction/core-entities@2.31.0
  - @memberjunction/global@2.31.0
