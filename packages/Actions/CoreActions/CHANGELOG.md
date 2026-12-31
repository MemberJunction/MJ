# Change Log - @memberjunction/core-actions

## 5.51.12

### Patch Changes

- e32362c: Security fix in encrypted field handling. `MJ: Credentials.Values` and the other core secret fields (`IsProtectedEncryptedField` in `@memberjunction/core`) are now used only by server-side code, which still reads them decrypted; API callers and sandboxed Runtime actions get the placeholder `[!ENCRYPTED$]`, whatever the field's settings say. Cache-invalidation broadcasts and CloudEvents leave out the row of any entity with an encrypted field the API may not decrypt; CloudEvents carry only its key instead. Changing a field's encryption settings on `MJ: Entity Fields` is now Owner-only. The credential form shows that values are stored and replaces them only when asked. An API client that read `MJ: Credentials.Values` has to move that read to the server.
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
  - @memberjunction/actions@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-agents@5.51.12
  - @memberjunction/ai-mcp-client@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/ai-vector-sync@5.51.12
  - @memberjunction/communication-engine@5.51.12
  - @memberjunction/communication-types@5.51.12
  - @memberjunction/generic-database-provider@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/record-set-processor@5.51.12
  - @memberjunction/search-engine@5.51.12
  - @memberjunction/ai-agent-manager@5.51.12
  - @memberjunction/ai-engine-base@5.51.12
  - @memberjunction/clustering-engine@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/aiengine@5.51.12
  - @memberjunction/code-execution@5.51.12
  - @memberjunction/content-autotagging@5.51.12
  - @memberjunction/external-change-detection@5.51.12
  - @memberjunction/integration-engine@5.51.12
  - @memberjunction/interactive-component-types@5.51.12
  - @memberjunction/lists@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/storage@5.51.12
  - @memberjunction/react-linter@5.51.12
  - @memberjunction/record-set-processor-base@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/esignature@5.51.12
  - @memberjunction/geo-core@5.51.12
  - @memberjunction/ai@5.51.12
  - @memberjunction/ai-betty-bot@5.51.12
  - @memberjunction/lists-base@5.51.12
  - @memberjunction/export-engine@5.51.12
  - @memberjunction/sql-dialect@5.51.12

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

- c583525: Security fix in key and ID value checks (#6787).
  - Caller-supplied keys and IDs are validated before they are used in server-built filters.
  - `CompositeKey.ToWhereClause` accepts only field names in identifier form (plain, `[bracketed]` or `"quoted"` parts joined by `.`) and only string, number, bigint, boolean, Date or empty values, and throws for any other key before it builds text.
  - RunView refuses a ViewID that is not a UUID when it looks up the entity of a view, and escapes a ViewName in that lookup.
  - List actions, List Detail, Lists server operations, Template.Run, skill export, MCP client lookups, agent spec sync, architect agent, entity action list IDs, scheduling actions, cluster analysis, tag engine, user management actions and record comparison refuse a non-UUID ID where they expect one, escape the other values they put in a filter, and screen caller filters before they run.
  - These paths no longer return database error text to the caller; it is logged on the server instead.

- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [30b52d9]
- Updated dependencies [2f32503]
- Updated dependencies [03d98dd]
- Updated dependencies [01e6865]
- Updated dependencies [f63e5ca]
- Updated dependencies [fa1dad3]
- Updated dependencies [816dc6b]
- Updated dependencies [5ec5c82]
- Updated dependencies [bad64c0]
- Updated dependencies [58dd523]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/actions-base@5.51.11
  - @memberjunction/actions@5.51.11
  - @memberjunction/communication-types@5.51.11
  - @memberjunction/generic-database-provider@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/ai-agents@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/lists@5.51.11
  - @memberjunction/ai-agent-manager@5.51.11
  - @memberjunction/ai-mcp-client@5.51.11
  - @memberjunction/clustering-engine@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/core-entities-server@5.51.11
  - @memberjunction/communication-engine@5.51.11
  - @memberjunction/sql-dialect@5.51.11
  - @memberjunction/code-execution@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/ai-engine-base@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/aiengine@5.51.11
  - @memberjunction/ai-vector-sync@5.51.11
  - @memberjunction/content-autotagging@5.51.11
  - @memberjunction/external-change-detection@5.51.11
  - @memberjunction/integration-engine@5.51.11
  - @memberjunction/interactive-component-types@5.51.11
  - @memberjunction/storage@5.51.11
  - @memberjunction/react-linter@5.51.11
  - @memberjunction/record-set-processor-base@5.51.11
  - @memberjunction/record-set-processor@5.51.11
  - @memberjunction/search-engine@5.51.11
  - @memberjunction/esignature@5.51.11
  - @memberjunction/geo-core@5.51.11
  - @memberjunction/ai@5.51.11
  - @memberjunction/ai-betty-bot@5.51.11
  - @memberjunction/lists-base@5.51.11
  - @memberjunction/export-engine@5.51.11

## 5.51.10

### Patch Changes

- 1b04a9d: Security fix in file storage access (backport of #5175).
- 2a5b6f5: Security fix in action run checks (#6783).
  - The action run authorization policy is shared code in `@memberjunction/actions-base` (`EvaluateActionRunAuthorization`, `CheckActionRunAuthorization`, `ActionClassAuthorizesCaller`). `@memberjunction/server` re-exports the first two from its old path.
  - Test Runtime Action tests only Runtime actions (`NOT_RUNTIME_ACTION` otherwise) that the caller may run (`NOT_AUTHORIZED` otherwise). Inline code needs an Owner-type caller; anyone else gets `OWNER_REQUIRED` and nothing runs.

- 686baa5: Security fix in server package versions and message limits (#6784).
  - Raises the minimum versions of `body-parser` (2.4.0, and 1.20.9 for the copy Express 4 uses), `ws` (8.23.0), `express-rate-limit` (8.2.2) and `@modelcontextprotocol/sdk` (1.32.2). Root `overrides` keep older copies out of the lock file.
  - Each WebSocket server MJAPI creates now has a message size limit and closes the socket with code 1009 when a client sends a larger message: 1 MiB on the GraphQL subscriptions socket, 2 MiB on the realtime proxy tunnel, and 64 KiB on the Twilio and Vonage media sockets.
  - The MCP Server hands `POST /mcp/messages` requests straight to the SDK transport, which refuses a body larger than 4 MB.
  - From `@modelcontextprotocol/sdk` 1.32.0, MCP HTTP/SSE client transports only follow redirects that stay on the same origin. Configure MCP server URLs with their final host and port.

- Updated dependencies [1b04a9d]
- Updated dependencies [0eb8b26]
- Updated dependencies [2a5b6f5]
- Updated dependencies [686baa5]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [86f0ebe]
- Updated dependencies [3610088]
- Updated dependencies [707a010]
- Updated dependencies [00d8e94]
- Updated dependencies [b49986a]
- Updated dependencies [9fdb8f0]
- Updated dependencies [1567335]
- Updated dependencies [1361a93]
- Updated dependencies [e1f383d]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/storage@5.51.10
  - @memberjunction/search-engine@5.51.10
  - @memberjunction/core-entities-server@5.51.10
  - @memberjunction/ai-agents@5.51.10
  - @memberjunction/aiengine@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/ai-mcp-client@5.51.10
  - @memberjunction/generic-database-provider@5.51.10
  - @memberjunction/ai-agent-manager@5.51.10
  - @memberjunction/ai-engine-base@5.51.10
  - @memberjunction/clustering-engine@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/ai-vector-sync@5.51.10
  - @memberjunction/code-execution@5.51.10
  - @memberjunction/actions@5.51.10
  - @memberjunction/communication-types@5.51.10
  - @memberjunction/communication-engine@5.51.10
  - @memberjunction/content-autotagging@5.51.10
  - @memberjunction/external-change-detection@5.51.10
  - @memberjunction/integration-engine@5.51.10
  - @memberjunction/interactive-component-types@5.51.10
  - @memberjunction/lists@5.51.10
  - @memberjunction/react-linter@5.51.10
  - @memberjunction/record-set-processor-base@5.51.10
  - @memberjunction/record-set-processor@5.51.10
  - @memberjunction/esignature@5.51.10
  - @memberjunction/geo-core@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/ai-betty-bot@5.51.10
  - @memberjunction/lists-base@5.51.10
  - @memberjunction/export-engine@5.51.10
  - @memberjunction/global@5.51.10
  - @memberjunction/sql-dialect@5.51.10

## 5.51.9

### Patch Changes

- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/core-entities-server@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/ai-agent-manager@5.51.9
  - @memberjunction/ai-agents@5.51.9
  - @memberjunction/ai-engine-base@5.51.9
  - @memberjunction/clustering-engine@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/aiengine@5.51.9
  - @memberjunction/ai-mcp-client@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/ai-vector-sync@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/code-execution@5.51.9
  - @memberjunction/actions@5.51.9
  - @memberjunction/communication-types@5.51.9
  - @memberjunction/communication-engine@5.51.9
  - @memberjunction/content-autotagging@5.51.9
  - @memberjunction/external-change-detection@5.51.9
  - @memberjunction/generic-database-provider@5.51.9
  - @memberjunction/integration-engine@5.51.9
  - @memberjunction/interactive-component-types@5.51.9
  - @memberjunction/lists@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/storage@5.51.9
  - @memberjunction/react-linter@5.51.9
  - @memberjunction/record-set-processor-base@5.51.9
  - @memberjunction/record-set-processor@5.51.9
  - @memberjunction/search-engine@5.51.9
  - @memberjunction/esignature@5.51.9
  - @memberjunction/geo-core@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/ai-betty-bot@5.51.9
  - @memberjunction/lists-base@5.51.9
  - @memberjunction/export-engine@5.51.9
  - @memberjunction/global@5.51.9
  - @memberjunction/sql-dialect@5.51.9

## 5.51.8

### Patch Changes

- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/core-entities-server@5.51.8
  - @memberjunction/ai-agent-manager@5.51.8
  - @memberjunction/ai-agents@5.51.8
  - @memberjunction/ai-engine-base@5.51.8
  - @memberjunction/clustering-engine@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/aiengine@5.51.8
  - @memberjunction/ai-mcp-client@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/ai-vector-sync@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/code-execution@5.51.8
  - @memberjunction/actions@5.51.8
  - @memberjunction/communication-types@5.51.8
  - @memberjunction/communication-engine@5.51.8
  - @memberjunction/content-autotagging@5.51.8
  - @memberjunction/external-change-detection@5.51.8
  - @memberjunction/generic-database-provider@5.51.8
  - @memberjunction/integration-engine@5.51.8
  - @memberjunction/interactive-component-types@5.51.8
  - @memberjunction/lists@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/storage@5.51.8
  - @memberjunction/react-linter@5.51.8
  - @memberjunction/record-set-processor-base@5.51.8
  - @memberjunction/record-set-processor@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/search-engine@5.51.8
  - @memberjunction/esignature@5.51.8
  - @memberjunction/geo-core@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/ai-betty-bot@5.51.8
  - @memberjunction/lists-base@5.51.8
  - @memberjunction/export-engine@5.51.8
  - @memberjunction/global@5.51.8
  - @memberjunction/sql-dialect@5.51.8

## 5.51.7

### Patch Changes

- Updated dependencies [323f5bf]
- Updated dependencies [1065e96]
- Updated dependencies [b868da8]
  - @memberjunction/generic-database-provider@5.51.7
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/core-entities-server@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-agent-manager@5.51.7
  - @memberjunction/ai-agents@5.51.7
  - @memberjunction/ai-engine-base@5.51.7
  - @memberjunction/clustering-engine@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/aiengine@5.51.7
  - @memberjunction/ai-mcp-client@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/ai-vector-sync@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/code-execution@5.51.7
  - @memberjunction/actions@5.51.7
  - @memberjunction/communication-types@5.51.7
  - @memberjunction/communication-engine@5.51.7
  - @memberjunction/content-autotagging@5.51.7
  - @memberjunction/external-change-detection@5.51.7
  - @memberjunction/integration-engine@5.51.7
  - @memberjunction/interactive-component-types@5.51.7
  - @memberjunction/lists@5.51.7
  - @memberjunction/storage@5.51.7
  - @memberjunction/react-linter@5.51.7
  - @memberjunction/record-set-processor-base@5.51.7
  - @memberjunction/record-set-processor@5.51.7
  - @memberjunction/search-engine@5.51.7
  - @memberjunction/esignature@5.51.7
  - @memberjunction/geo-core@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/ai-betty-bot@5.51.7
  - @memberjunction/lists-base@5.51.7
  - @memberjunction/export-engine@5.51.7
  - @memberjunction/global@5.51.7
  - @memberjunction/sql-dialect@5.51.7

## 5.51.6

### Patch Changes

- 594c8b1: Fix escaping order in string handling flagged by CodeQL: Google Drive queries escape backslashes before quotes, and folder lookups, file-type filters and provider-specific values are escaped too (a name with a quote no longer breaks the query), skill frontmatter and `WWW-Authenticate` descriptions escape backslashes, Component Studio emits valid accessors for non-identifier display fields and quotes field names as string literals, HTML entity decoders decode each entity once (`&amp;lt;` stays `&lt;`), the mobile HTML renderer drops out-of-range numeric entities instead of throwing, new-user domain patterns treat regex metacharacters literally, and two no-op replaces in the LinkedIn article action are removed.
- fade0f4: Security hardening sweep: Data Mapper refuses templates that reach JavaScript internals (SSTI defense) and drops nunjucks function globals; HTTP Request action strips credential headers on cross-origin redirects; /media serves only passive content types inline (attachment otherwise) and adds Referrer-Policy: no-referrer; REST transport now enforces API-key scopes (entity:create/update/delete, view:run, view:batch) like GraphQL, including on the entity list route; multi-tenancy header mode rejects requests that omit the tenant header instead of degrading to an unscoped session (admin roles and the system user exempt); MCP server stops accepting API keys from query strings and compares the system key in constant time; CSV export neutralizes leading formula characters in text cells (signed numbers stay as they are); user-search terms refuse structural SQL characters when a UserSearchParamFormatAPI format splices the term outside a string literal.
- Updated dependencies [8dcd058]
- Updated dependencies [594c8b1]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [fade0f4]
- Updated dependencies [dc33c7f]
- Updated dependencies [fade0f4]
  - @memberjunction/global@5.51.6
  - @memberjunction/external-change-detection@5.51.6
  - @memberjunction/storage@5.51.6
  - @memberjunction/ai-agents@5.51.6
  - @memberjunction/integration-engine@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/generic-database-provider@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/export-engine@5.51.6
  - @memberjunction/core-entities-server@5.51.6
  - @memberjunction/react-linter@5.51.6
  - @memberjunction/ai-agent-manager@5.51.6
  - @memberjunction/ai-engine-base@5.51.6
  - @memberjunction/clustering-engine@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/aiengine@5.51.6
  - @memberjunction/ai-mcp-client@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/ai-betty-bot@5.51.6
  - @memberjunction/ai-vector-sync@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/code-execution@5.51.6
  - @memberjunction/actions@5.51.6
  - @memberjunction/communication-types@5.51.6
  - @memberjunction/communication-engine@5.51.6
  - @memberjunction/content-autotagging@5.51.6
  - @memberjunction/lists@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/record-set-processor-base@5.51.6
  - @memberjunction/record-set-processor@5.51.6
  - @memberjunction/search-engine@5.51.6
  - @memberjunction/esignature@5.51.6
  - @memberjunction/geo-core@5.51.6
  - @memberjunction/interactive-component-types@5.51.6
  - @memberjunction/lists-base@5.51.6
  - @memberjunction/sql-dialect@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [1db5794]
- Updated dependencies [5115043]
  - @memberjunction/core@5.51.5
  - @memberjunction/generic-database-provider@5.51.5
  - @memberjunction/ai-agent-manager@5.51.5
  - @memberjunction/ai-agents@5.51.5
  - @memberjunction/ai-engine-base@5.51.5
  - @memberjunction/clustering-engine@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/aiengine@5.51.5
  - @memberjunction/ai-mcp-client@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/ai-vector-sync@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/code-execution@5.51.5
  - @memberjunction/actions@5.51.5
  - @memberjunction/communication-types@5.51.5
  - @memberjunction/communication-engine@5.51.5
  - @memberjunction/content-autotagging@5.51.5
  - @memberjunction/external-change-detection@5.51.5
  - @memberjunction/integration-engine@5.51.5
  - @memberjunction/interactive-component-types@5.51.5
  - @memberjunction/lists@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/core-entities-server@5.51.5
  - @memberjunction/storage@5.51.5
  - @memberjunction/react-linter@5.51.5
  - @memberjunction/record-set-processor-base@5.51.5
  - @memberjunction/record-set-processor@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/search-engine@5.51.5
  - @memberjunction/esignature@5.51.5
  - @memberjunction/geo-core@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/ai-betty-bot@5.51.5
  - @memberjunction/lists-base@5.51.5
  - @memberjunction/export-engine@5.51.5
  - @memberjunction/global@5.51.5
  - @memberjunction/sql-dialect@5.51.5

## 5.51.4

### Patch Changes

- 7ed8f3d: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

  Issue #4260 closed the `User.Type` route to elevated capability. Role assignment is the platform's other authority mechanism and was unguarded: no server-side entity subclass existed for either entity, so `ClassFactory` resolved the generated classes, whose `Validate()` knows nothing about who is calling. On a baseline seed — and verified against a live database — the `Developer` and `Integration` roles hold unfiltered `CanCreate`/`CanUpdate`/`CanDelete` on both entities. Reproduced end to end on the real stack before the fix: a caller whose `Type` is `'User'`, holding only `Developer` and `UI`, inserted a row granting itself `Integration` (`Validate()` passed, `Save()` returned `true`), and separately created a brand-new role.

  **`MJUserRoleEntityServer`** — a non-Owner may only grant, move or revoke a role they themselves hold. That subset rule is a ceiling: whatever a non-Owner does through this entity, the authority they hand out is authority they already had, so no sequence of calls lets a caller exceed their own grant. Delegated administration, IdP/group sync and onboarding automation — the legitimate non-Owner uses `User.Type` does not have — all keep working. On an update the pre-save `RoleID` is checked as well as the new one, so an assignment cannot be repointed to strip someone of a role the caller does not hold. `UserID` is deliberately not frozen: moving a grant between users stays inside the same ceiling. One consequence of that is chosen knowingly rather than incidental — because revocation shares the granting ceiling, a non-Owner may repoint or delete **any** user's assignment of a role the caller also holds, including an Owner's. That is not escalation: Owner authority lives in `User.Type`, which #4260 froze, and not in a role. It does let one non-Owner strip peers of a role they share, which is deprivation rather than elevation — reversible by an Owner and recorded in Record Changes. Narrowing revocation to the caller's own row would close it only by breaking delegated administration, the legitimate non-Owner use this rule exists to preserve.

  **`MJRoleEntityServer`** — a non-Owner may not create, change or delete a role. Every field on this entity is authority-bearing: `Name` is what user/role synchronization matches on, `DirectoryID` maps an external directory group to the role, and `SQLName` decides which database role CodeGen grants object rights to.

  Both guards override `Save()` and `Delete()` alongside `Validate()`, so the rules hold on every write path — GraphQL resolvers, Remote Operations, the Create/Update/Delete Record actions, metadata sync, one-off scripts — and cannot be switched off by the `ReplayOnly` save option, which skips `Validate()` while still performing the write. Both are pure: they read only the record's own field state and the caller's already-cached roles, so they cost nothing per save and are unit-testable without a database.

  **Upgrade notes.**
  - **Explorer's role-management screen stops working for non-Owner administrators.** It has no Owner gate of its own today, so a Developer-role non-Owner reaches it in practice; creating, renaming and deleting roles from it are now refused with a message naming the rule. This is the same trade-off #4260 accepted for the user-management screen.
  - **Explorer's bulk role assignment now checks each `Save()` return.** `executeBulkRoleAssign` enrols each row in a transaction group, where `Save()` reports only _enrolment_ — the provider queues the item locally and returns `true` without a round trip. A row refused **client-side** (a `CheckPermissions` denial or a field-rule failure) does return `false` and is never enrolled; that return was ignored, so an all-refused batch left the group empty, and an empty group's `Submit()` returns `true` for having nothing to do — the screen reported success having assigned nothing. It now collects each such refusal with the user it applies to and surfaces them.

    To be precise about what this does **not** cover: the role-elevation guard added here is server-side only (`@memberjunction/core-entities-server` is not a browser dependency), so it refuses during `Submit()`, not during `Save()` — and that refusal currently reaches the user nowhere at all. `ExecuteTransactionGroup` on the server discards its own `Save()`/`Delete()` return values, so a refused row never enrols in the server's group either; an all-refused batch submits an empty group, whose `Submit()` returns `true` for having nothing to do, and the screen closes with no message. Verified end to end against a live server: a non-Owner assigning a role they do not hold is correctly **refused** — no row is written, the guard works — but is **reported as success**. This is a pre-existing gap in that resolver (it predates this PR and equally affects `MJ: Users` via issue #4260), tracked as issue #4309 and deliberately not closed here.

  - **`AssignUserRolesAction` now fails the whole batch when the caller does not hold the role.** The core action (`CoreActions/src/custom/user-management/assign-user-roles.action.ts`) builds its `MJ: User Roles` object with `params.ContextUser` and assigns atomically, so a refused `Save()` rolls the transaction back and the action returns `Success: false` with `ResultCode: 'FAILED'` carrying the guard's message. Nothing is partially assigned and nothing is swallowed — unlike the transaction-group paths above, this one already reports its refusal. The "onboarding automation" the subset rule preserves is therefore preserved exactly where the automation's context user holds the role being granted: an automation running as a non-Owner that grants roles its own context user does not hold must be given those roles, or an Owner context user.
  - **`SyncRoles` / `SyncUsers` / `SyncRolesAndUsers` are unaffected on a default install** — all three carry `@RequireSystemUser()`, and `getSystemUser()` resolves the seeded `Type='Owner'` system user. A deployment whose system user is **not** an Owner will see those sync paths fail closed at the save, loudly rather than silently, for the same reason #4260 documented.
  - **Not closed by this change:** `MJ: Entity Permissions` carries the same unfiltered `Developer`/`Integration` grant, so a holder of either role can still widen a role's permissions directly. That is an independent route with its own decision to make about the invariant, so it is deliberately out of scope here rather than fixed in passing; this changeset does not claim to close it.

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction).

- d120f2e: Security: the `RunAction` mutation now authorizes each action. Scope-limited sessions (magic-link and widget guests, resource-scoped links) are refused. An Owner may run any action. Any other user needs a role that holds an authorization linked to the action through `MJ: Action Authorizations`; an inactive or denied linked authorization grants nothing, even through its parent. The links, the authorizations and their role grants are all read from the request's provider. An action with no such link runs only when the class that runs it declares `BaseAction.AuthorizesCaller` itself (the Database Designer and interactive-form actions do); a subclass does not inherit the marker. The client can no longer switch off the action execution log (`SkipActionLog` is ignored).

  `Calculate Expression` now evaluates with a number-only math parser (mathjs 15.2.0) and an allowlist of operators, functions and constants instead of `new Function`, and `Conditional` evaluates with `SafeExpressionEvaluator`. `Run Ad-hoc Query` applies the same checks as `ExecuteAdhocQuery`: it refuses scope-limited sessions, runs only on the read-only database login, and its SQL must pass `ExecuteAdhocQuery`'s table check and timeout limit. MJServer registers both with the action engine at startup (`ActionEngineServer.SetReadOnlyProviderFactory`, `SetAdhocSQLAuthorizer`). Each can be registered once, and a second registration throws. Without them the action refuses.

- Updated dependencies [9d60dfc]
- Updated dependencies [4349a70]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [bba4ddc]
- Updated dependencies [f666326]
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
- Updated dependencies [f761180]
- Updated dependencies [6140c8f]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [d59ca3f]
- Updated dependencies [714400d]
- Updated dependencies [adf661f]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
- Updated dependencies [5f9df91]
  - @memberjunction/ai-agents@5.51.4
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/ai-vector-sync@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/sql-dialect@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/core-entities-server@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/actions@5.51.4
  - @memberjunction/generic-database-provider@5.51.4
  - @memberjunction/lists@5.51.4
  - @memberjunction/ai-agent-manager@5.51.4
  - @memberjunction/record-set-processor@5.51.4
  - @memberjunction/ai-engine-base@5.51.4
  - @memberjunction/clustering-engine@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/aiengine@5.51.4
  - @memberjunction/ai-mcp-client@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/code-execution@5.51.4
  - @memberjunction/communication-types@5.51.4
  - @memberjunction/communication-engine@5.51.4
  - @memberjunction/content-autotagging@5.51.4
  - @memberjunction/external-change-detection@5.51.4
  - @memberjunction/integration-engine@5.51.4
  - @memberjunction/interactive-component-types@5.51.4
  - @memberjunction/storage@5.51.4
  - @memberjunction/react-linter@5.51.4
  - @memberjunction/record-set-processor-base@5.51.4
  - @memberjunction/search-engine@5.51.4
  - @memberjunction/esignature@5.51.4
  - @memberjunction/geo-core@5.51.4
  - @memberjunction/ai@5.51.4
  - @memberjunction/ai-betty-bot@5.51.4
  - @memberjunction/lists-base@5.51.4
  - @memberjunction/export-engine@5.51.4

## 5.51.3

### Patch Changes

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [896268b]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/generic-database-provider@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/ai-engine-base@5.51.3
  - @memberjunction/ai-agent-manager@5.51.3
  - @memberjunction/ai-agents@5.51.3
  - @memberjunction/clustering-engine@5.51.3
  - @memberjunction/aiengine@5.51.3
  - @memberjunction/ai-mcp-client@5.51.3
  - @memberjunction/ai-vector-sync@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/code-execution@5.51.3
  - @memberjunction/actions@5.51.3
  - @memberjunction/communication-types@5.51.3
  - @memberjunction/communication-engine@5.51.3
  - @memberjunction/content-autotagging@5.51.3
  - @memberjunction/external-change-detection@5.51.3
  - @memberjunction/integration-engine@5.51.3
  - @memberjunction/interactive-component-types@5.51.3
  - @memberjunction/lists@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/core-entities-server@5.51.3
  - @memberjunction/storage@5.51.3
  - @memberjunction/react-linter@5.51.3
  - @memberjunction/record-set-processor-base@5.51.3
  - @memberjunction/record-set-processor@5.51.3
  - @memberjunction/search-engine@5.51.3
  - @memberjunction/esignature@5.51.3
  - @memberjunction/geo-core@5.51.3
  - @memberjunction/ai@5.51.3
  - @memberjunction/ai-betty-bot@5.51.3
  - @memberjunction/lists-base@5.51.3
  - @memberjunction/export-engine@5.51.3
  - @memberjunction/sql-dialect@5.51.3

## 5.51.2

### Patch Changes

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/aiengine@5.51.2
  - @memberjunction/ai-agents@5.51.2
  - @memberjunction/ai-agent-manager@5.51.2
  - @memberjunction/ai-engine-base@5.51.2
  - @memberjunction/clustering-engine@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/ai-mcp-client@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/ai-betty-bot@5.51.2
  - @memberjunction/ai-vector-sync@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/code-execution@5.51.2
  - @memberjunction/actions@5.51.2
  - @memberjunction/communication-types@5.51.2
  - @memberjunction/communication-engine@5.51.2
  - @memberjunction/content-autotagging@5.51.2
  - @memberjunction/external-change-detection@5.51.2
  - @memberjunction/generic-database-provider@5.51.2
  - @memberjunction/integration-engine@5.51.2
  - @memberjunction/lists@5.51.2
  - @memberjunction/core-entities-server@5.51.2
  - @memberjunction/storage@5.51.2
  - @memberjunction/react-linter@5.51.2
  - @memberjunction/record-set-processor-base@5.51.2
  - @memberjunction/record-set-processor@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/search-engine@5.51.2
  - @memberjunction/esignature@5.51.2
  - @memberjunction/geo-core@5.51.2
  - @memberjunction/interactive-component-types@5.51.2
  - @memberjunction/lists-base@5.51.2
  - @memberjunction/export-engine@5.51.2
  - @memberjunction/sql-dialect@5.51.2

## 5.51.1

### Patch Changes

- Updated dependencies [c0c3a0d]
- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/actions@5.51.1
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/generic-database-provider@5.51.1
  - @memberjunction/ai-agents@5.51.1
  - @memberjunction/record-set-processor@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/ai-agent-manager@5.51.1
  - @memberjunction/ai-engine-base@5.51.1
  - @memberjunction/clustering-engine@5.51.1
  - @memberjunction/ai@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/aiengine@5.51.1
  - @memberjunction/ai-mcp-client@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/ai-betty-bot@5.51.1
  - @memberjunction/ai-vector-sync@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/code-execution@5.51.1
  - @memberjunction/communication-types@5.51.1
  - @memberjunction/communication-engine@5.51.1
  - @memberjunction/content-autotagging@5.51.1
  - @memberjunction/external-change-detection@5.51.1
  - @memberjunction/integration-engine@5.51.1
  - @memberjunction/lists@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/core-entities-server@5.51.1
  - @memberjunction/storage@5.51.1
  - @memberjunction/react-linter@5.51.1
  - @memberjunction/record-set-processor-base@5.51.1
  - @memberjunction/search-engine@5.51.1
  - @memberjunction/esignature@5.51.1
  - @memberjunction/geo-core@5.51.1
  - @memberjunction/interactive-component-types@5.51.1
  - @memberjunction/lists-base@5.51.1
  - @memberjunction/export-engine@5.51.1
  - @memberjunction/sql-dialect@5.51.1

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-agent-manager@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/clustering-engine@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/ai-mcp-client@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-vector-sync@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/code-execution@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/communication-engine@5.51.0
  - @memberjunction/content-autotagging@5.51.0
  - @memberjunction/external-change-detection@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/interactive-component-types@5.51.0
  - @memberjunction/lists@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/storage@5.51.0
  - @memberjunction/react-linter@5.51.0
  - @memberjunction/record-set-processor-base@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/search-engine@5.51.0
  - @memberjunction/esignature@5.51.0
  - @memberjunction/geo-core@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/ai-betty-bot@5.51.0
  - @memberjunction/lists-base@5.51.0
  - @memberjunction/export-engine@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0

## 5.50.0

### Patch Changes

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [8b4c6b2]
- Updated dependencies [0686d52]
- Updated dependencies [c7b6710]
- Updated dependencies [764d6f6]
- Updated dependencies [408e4bf]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [03fc891]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/content-autotagging@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/search-engine@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/ai-mcp-client@5.50.0
  - @memberjunction/storage@5.50.0
  - @memberjunction/ai-agent-manager@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/clustering-engine@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/ai-vector-sync@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/communication-engine@5.50.0
  - @memberjunction/external-change-detection@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/lists@5.50.0
  - @memberjunction/react-linter@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/esignature@5.50.0
  - @memberjunction/geo-core@5.50.0
  - @memberjunction/code-execution@5.50.0
  - @memberjunction/interactive-component-types@5.50.0
  - @memberjunction/record-set-processor-base@5.50.0
  - @memberjunction/ai-betty-bot@5.50.0
  - @memberjunction/lists-base@5.50.0
  - @memberjunction/export-engine@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0

## 5.49.0

### Patch Changes

- 7af258e: Fix duplicate class names in CoreActions, and export the concrete auth providers.

  `find-candidate-actions.action.ts` and `find-candidate-agents.action.ts` were copy-pasted from their `find-best-*` siblings and the class name was never changed, so each pair declared the same TypeScript class name (`FindBestActionAction` / `FindBestAgentAction`) under **different** ClassFactory keys.

  This was not cosmetic. A barrel can only export one class per name, so only the copy was exported — which meant `find-best-action` / `find-best-agent` were **absent from the ServerBootstrap class manifest** and therefore unprotected from tree-shaking. A shaken-out registration resolves to `BaseAction`, producing a hollow action rather than a hard failure. It also made the manifest's `FindBestActionAction` symbol resolve to the _candidate_ implementation, so the manifest was actively misleading.

  Renamed the copies to match their files and registration keys (`FindCandidateActionsAction` / `FindCandidateAgentsAction`) and exported all four.

  Also exports the six concrete auth providers (`Auth0Provider`, `CognitoProvider`, `GoogleProvider`, `MSALProvider`, `OktaProvider`, `WorkOSProvider`). They are `@RegisterClass` plugins resolved by key at runtime, so they were reachable through the factory but not importable by name — leaving downstream consumers unable to subclass or reference them. `MagicLinkProvider` was already exported; this brings the rest to parity.

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [88d707b]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [5473e9a]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
- Updated dependencies [78a5e44]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/communication-engine@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai-vector-sync@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/search-engine@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/ai-agent-manager@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/clustering-engine@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/ai-mcp-client@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/code-execution@5.49.0
  - @memberjunction/content-autotagging@5.49.0
  - @memberjunction/external-change-detection@5.49.0
  - @memberjunction/interactive-component-types@5.49.0
  - @memberjunction/lists@5.49.0
  - @memberjunction/storage@5.49.0
  - @memberjunction/react-linter@5.49.0
  - @memberjunction/record-set-processor-base@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/esignature@5.49.0
  - @memberjunction/geo-core@5.49.0
  - @memberjunction/lists-base@5.49.0
  - @memberjunction/export-engine@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Minor Changes

- bda123a: Lists performance overhaul + bug fixes. Read path: the custom List form paginates its Items section (100/page) and resolves member display names in one batched `IN` query per page instead of one query per item (a 1,000-member list drops from ~1,000 requests to 3); the Lists Browse/My Lists dashboards and the Add-to-List panel compute per-list counts via batched count_only queries instead of downloading every List Detail row; single-list-detail export filters membership server-side via a vwListDetails subquery instead of a client-built giant IN clause. Write path: client-side removals batch through TransactionGroups; server-side ListOperations bulk insert/remove and the "Add Records to List" action run with bounded concurrency (10 in-flight) while preserving per-record error isolation. ListSource switches to keyset (AfterKey) pagination with legacy Offset-cursor resume support. DB migration dedupes ListDetail in-place (keeping the oldest row per pair), adds a UNIQUE composite (ListID, RecordID) index that covers the duplicate-check predicate and closes the concurrent-add race, and drops the redundant single-column ListID index. Bug fixes: Add Records dialog spinner never cleared without a user click (missing change-detection after async loads, fixed in both the List form and single-list-detail); the List form's open-record button did nothing; silently-skipped duplicate adds now surface in a result toast (new optional `summary` on `ListManagementResult`). Also: Browse favorites filter persists as a server-side user preference; entities without a NameField now display and search on a sensible fallback field (`ID — value`, new `GetRecordDisplayField` helper); set-operation membership loads and operand pickers carry defensive MaxRows caps with truncation flagging.

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/lists@5.48.0
  - @memberjunction/record-set-processor-base@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-agent-manager@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/clustering-engine@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/ai-mcp-client@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-vector-sync@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/code-execution@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/communication-engine@5.48.0
  - @memberjunction/content-autotagging@5.48.0
  - @memberjunction/external-change-detection@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/interactive-component-types@5.48.0
  - @memberjunction/storage@5.48.0
  - @memberjunction/react-linter@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/search-engine@5.48.0
  - @memberjunction/esignature@5.48.0
  - @memberjunction/geo-core@5.48.0
  - @memberjunction/ai-betty-bot@5.48.0
  - @memberjunction/lists-base@5.48.0
  - @memberjunction/export-engine@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agent-manager@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/clustering-engine@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/ai-mcp-client@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-vector-sync@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/code-execution@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/communication-engine@5.47.0
  - @memberjunction/content-autotagging@5.47.0
  - @memberjunction/external-change-detection@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/interactive-component-types@5.47.0
  - @memberjunction/lists@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/storage@5.47.0
  - @memberjunction/react-linter@5.47.0
  - @memberjunction/record-set-processor-base@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/search-engine@5.47.0
  - @memberjunction/esignature@5.47.0
  - @memberjunction/geo-core@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/ai-betty-bot@5.47.0
  - @memberjunction/lists-base@5.47.0
  - @memberjunction/export-engine@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/aiengine@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-agent-manager@5.46.0
  - @memberjunction/clustering-engine@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/ai-mcp-client@5.46.0
  - @memberjunction/ai-vector-sync@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/code-execution@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/communication-engine@5.46.0
  - @memberjunction/content-autotagging@5.46.0
  - @memberjunction/external-change-detection@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/interactive-component-types@5.46.0
  - @memberjunction/lists@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/storage@5.46.0
  - @memberjunction/react-linter@5.46.0
  - @memberjunction/record-set-processor-base@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/search-engine@5.46.0
  - @memberjunction/esignature@5.46.0
  - @memberjunction/geo-core@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/ai-betty-bot@5.46.0
  - @memberjunction/lists-base@5.46.0
  - @memberjunction/export-engine@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agent-manager@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/clustering-engine@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-vector-sync@5.45.1
  - @memberjunction/content-autotagging@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/search-engine@5.45.1
  - @memberjunction/communication-engine@5.45.1
  - @memberjunction/external-change-detection@5.45.1
  - @memberjunction/react-linter@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/ai-mcp-client@5.45.1
  - @memberjunction/ai-betty-bot@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/code-execution@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/interactive-component-types@5.45.1
  - @memberjunction/lists-base@5.45.1
  - @memberjunction/lists@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/export-engine@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/storage@5.45.1
  - @memberjunction/record-set-processor-base@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/esignature@5.45.1
  - @memberjunction/geo-core@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [f99cbc1]
- Updated dependencies [11d5b4e]
- Updated dependencies [fbee64c]
- Updated dependencies [81a8aa2]
- Updated dependencies [82ca89b]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ai-agent-manager@5.45.0
  - @memberjunction/clustering-engine@5.45.0
  - @memberjunction/ai-mcp-client@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-vector-sync@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/code-execution@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/communication-engine@5.45.0
  - @memberjunction/content-autotagging@5.45.0
  - @memberjunction/external-change-detection@5.45.0
  - @memberjunction/interactive-component-types@5.45.0
  - @memberjunction/lists@5.45.0
  - @memberjunction/storage@5.45.0
  - @memberjunction/react-linter@5.45.0
  - @memberjunction/record-set-processor-base@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/search-engine@5.45.0
  - @memberjunction/esignature@5.45.0
  - @memberjunction/geo-core@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-betty-bot@5.45.0
  - @memberjunction/lists-base@5.45.0
  - @memberjunction/export-engine@5.45.0
  - @memberjunction/sql-dialect@5.45.0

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
- Updated dependencies [00997ee]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/aiengine@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/storage@5.44.0
  - @memberjunction/esignature@5.44.0
  - @memberjunction/ai-agent-manager@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/clustering-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/ai-vector-sync@5.44.0
  - @memberjunction/content-autotagging@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/search-engine@5.44.0
  - @memberjunction/ai-mcp-client@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/communication-engine@5.44.0
  - @memberjunction/external-change-detection@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/lists@5.44.0
  - @memberjunction/react-linter@5.44.0
  - @memberjunction/geo-core@5.44.0
  - @memberjunction/code-execution@5.44.0
  - @memberjunction/interactive-component-types@5.44.0
  - @memberjunction/record-set-processor-base@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/lists-base@5.44.0
  - @memberjunction/export-engine@5.44.0
  - @memberjunction/sql-dialect@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [a975e3d]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/record-set-processor@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/react-linter@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/ai-agent-manager@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/clustering-engine@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/ai-mcp-client@5.43.0
  - @memberjunction/ai-vector-sync@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/code-execution@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/communication-engine@5.43.0
  - @memberjunction/content-autotagging@5.43.0
  - @memberjunction/external-change-detection@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/interactive-component-types@5.43.0
  - @memberjunction/lists@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/storage@5.43.0
  - @memberjunction/record-set-processor-base@5.43.0
  - @memberjunction/search-engine@5.43.0
  - @memberjunction/esignature@5.43.0
  - @memberjunction/geo-core@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/lists-base@5.43.0
  - @memberjunction/export-engine@5.43.0

## 5.42.0

### Minor Changes

- 37c73f6: Refactor server-side engines to COMPOSE their metadata-cache base instead of extending it, eliminating duplicate metadata caches (and the "Duplicate RunView Detected" telemetry warning).

  `ActionEngineServer`, `EntityActionEngineServer`, `CommunicationEngine`, and `TemplateEngineServer` each previously extended a `BaseEngine` subclass, which made each its own singleton with its own `Config()` — so on a typical server both the base and the server layer loaded, issuing a second identical RunViews batch and holding a second copy of all the cached arrays (for Templates, a second copy of the `Template_Metadata` dataset).

  They now follow the `AIEngine`/`AIEngineBase` pattern: the server engine `extends BaseSingleton`, holds a private `Base` accessor to the single cache-holding base, delegates `Config()` to it, and proxies every cached collection + lookup. Each keeps its own `_contextUser` (captured on `Config()`) and all server-only behavior (action execution/logging, `RunEntityAction`, `SendMessages`/`SendSingleMessage`/`CreateDraft`, nunjucks rendering). `CommunicationEngineBase`'s `StartRun`/`EndRun`/`StartLog` send-lifecycle methods are now public so the composed server can drive them.

  Also fixes incorrect singleton instantiation surfaced by the change: `new ActionEngineServer()` / `new TemplateEngineServer()` (which only compiled under the old base and produced unconfigured, empty-cache instances) are replaced with `.Instance` at the affected call sites in `@memberjunction/core-actions` and `@memberjunction/ai-agent-manager`.

- 4ec1732: Make the Meet app's LiveKit Live Room work end-to-end (default agent resolution, realtime model fallback, real backing session row, bridge-driver registration, connect timeout, and active device selection), then build it into a multi-party experience: a pre-join agent picker, threading a target agent so the co-agent actually responds, in-room add/remove of agents, and shareable human invite links. Also improves Entity Vector Sync with a concise per-document summary, verbose-gated pipeline logging, and a batched Entity Record Document existence read that replaces an N+1 query storm.

### Patch Changes

- 0c6bf61: Entity Vector Sync: ship standard Search Entity Documents, no-op cleanly when none are configured, and remove a duplicate metadata load at startup.

  **`@memberjunction/ai-vector-sync` (minor — ships new seed metadata; downstream installs must run `mj sync push` / a metadata migration to pick up the standard Search Entity Documents):**
  - Adds a standard set of Active `Search`-type Entity Documents — `MJ: Entities`, `MJ: AI Agents`, `MJ: Actions`, `MJ: AI Prompts`, `MJ: AI Models` — under `/metadata/entity-documents/` (+ Nunjucks templates and a folder README), all on the in-process `Simple Vector Service Provider` + `gte-small (Local)` stack (no API key, no per-token cost). Semantic / hybrid `Provider.SearchEntity` now works out of the box for these core catalogs.
  - `EntityVectorSyncer.GetActiveEntityDocuments` returns `[]` (logging a warning for an unknown/misspelled type name) instead of throwing when no Active documents of the requested type exist, so unattended callers don't hard-fail on an empty/fresh DB.

  **`@memberjunction/core-actions` (patch):** `VectorizeEntityAction` returns `Success`/`ResultCode: "NO_DOCUMENTS"` (a benign no-op) when there are no Active Entity Documents of the requested type — so the daily `Entity Vector Sync` scheduled job no longer reports a _failed_ run on a fresh DB — and captures `Config()`/lookup errors as a legible `FAILED` result instead of an uncaught throw. Also fixes a latent `error as any`.

  **`@memberjunction/aiengine` + `@memberjunction/ai-agents` (patch — startup perf / telemetry):** `AIEngine.RefreshActions` now reuses already-cached `MJ: Actions` metadata via `BaseEngineRegistry.TryGetCachedRecords` instead of loading a second copy into `ActionEngineBase` (a separate singleton from the server-side `ActionEngineServer`); `BaseAgent.initializeEngines` loads `ActionEngineServer` before `AIEngine` so the registry hit lands. Together these eliminate the duplicate 6-entity `RunViews` batch (and its "Duplicate RunView Detected" telemetry warning) at agent/scheduled-job startup.

  **Keyless local vector providers (`@memberjunction/ai-vectordb`, `@memberjunction/ai-vectors-memory`, `@memberjunction/ai-vector-dupe` — patch):** `VectorDBBase` gains a `RequiresAPIKey` capability (default `true`); `SimpleVectorServiceProvider` overrides it to `false` since it's in-process (reads vectors from `MJ: Entity Record Documents.VectorJSON`, no external service). Both the Entity Vector Sync pipeline and the duplicate-record detector now consult `RequiresAPIKey` (in addition to the existing colocated-query exemption) before rejecting a provider for a missing key — fixing a spurious `No API Key found for Vector Database SimpleVectorServiceProvider` that blocked the standard Search docs above from vectorizing. The dupe detector also no longer pre-throws on a missing embedding key, so local embedding models (e.g. `gte-small (Local)`) work there too, matching the sync pipeline.

  Adds 14 unit tests (9 covering the VectorizeEntityAction no-op / failure-aggregation / error-capture / param-shaping paths; 3 covering `RefreshActions` registry-reuse vs. base-engine fallback; 2 covering the `RequiresAPIKey` default + `SimpleVectorServiceProvider` override). No code migrations; the only downstream action is the metadata sync noted above. Docs updated: `ENTITY_SEARCH_GUIDE.md`, `@memberjunction/ai-vector-sync` README, `metadata/entity-documents/README.md`, `CACHING_AND_PUBSUB_GUIDE.md`, and JSDoc.

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [4ec1732]
- Updated dependencies [6520bea]
- Updated dependencies [008f449]
- Updated dependencies [5ebf0e9]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/communication-engine@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/ai-agent-manager@5.42.0
  - @memberjunction/ai-vector-sync@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/clustering-engine@5.42.0
  - @memberjunction/content-autotagging@5.42.0
  - @memberjunction/ai-mcp-client@5.42.0
  - @memberjunction/code-execution@5.42.0
  - @memberjunction/external-change-detection@5.42.0
  - @memberjunction/interactive-component-types@5.42.0
  - @memberjunction/lists@5.42.0
  - @memberjunction/storage@5.42.0
  - @memberjunction/react-linter@5.42.0
  - @memberjunction/search-engine@5.42.0
  - @memberjunction/esignature@5.42.0
  - @memberjunction/geo-core@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-betty-bot@5.42.0
  - @memberjunction/lists-base@5.42.0
  - @memberjunction/export-engine@5.42.0
  - @memberjunction/sql-dialect@5.42.0

## 5.41.0

### Minor Changes

- 4b3fb9d: Add Skip entity-form support: #entity mentions in conversations, interactive-form host wiring, and reusable form-field components

### Patch Changes

- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
- Updated dependencies [8fd6f59]
- Updated dependencies [6f227ab]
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
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-vector-sync@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/ai-agent-manager@5.41.0
  - @memberjunction/clustering-engine@5.41.0
  - @memberjunction/ai-mcp-client@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/code-execution@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/communication-engine@5.41.0
  - @memberjunction/content-autotagging@5.41.0
  - @memberjunction/external-change-detection@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/interactive-component-types@5.41.0
  - @memberjunction/lists@5.41.0
  - @memberjunction/storage@5.41.0
  - @memberjunction/react-linter@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/search-engine@5.41.0
  - @memberjunction/esignature@5.41.0
  - @memberjunction/geo-core@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/lists-base@5.41.0
  - @memberjunction/export-engine@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/ai-agent-manager@5.40.2
  - @memberjunction/external-change-detection@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/clustering-engine@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/ai-mcp-client@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-betty-bot@5.40.2
  - @memberjunction/ai-vector-sync@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/code-execution@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/communication-engine@5.40.2
  - @memberjunction/content-autotagging@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/interactive-component-types@5.40.2
  - @memberjunction/lists-base@5.40.2
  - @memberjunction/lists@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/export-engine@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/storage@5.40.2
  - @memberjunction/react-linter@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/search-engine@5.40.2
  - @memberjunction/esignature@5.40.2
  - @memberjunction/geo-core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-manager@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/clustering-engine@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/ai-mcp-client@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/ai-vector-sync@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/code-execution@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/communication-engine@5.40.1
  - @memberjunction/content-autotagging@5.40.1
  - @memberjunction/external-change-detection@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/interactive-component-types@5.40.1
  - @memberjunction/lists@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/storage@5.40.1
  - @memberjunction/react-linter@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/search-engine@5.40.1
  - @memberjunction/esignature@5.40.1
  - @memberjunction/geo-core@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/ai-betty-bot@5.40.1
  - @memberjunction/lists-base@5.40.1
  - @memberjunction/export-engine@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1

## 5.40.0

### Minor Changes

- 253a188: Knowledge Hub Classify redesign
  - **Clustering**: new `@memberjunction/clustering-engine` (framework-agnostic fetch → cluster → reduce → LLM-name pipeline), a "Run Cluster Analysis" action, a `RunClusterAnalysis` GraphQL resolver, a `GraphQLClusterClient` transport, and the Angular `ClusteringService` thinned to delegate to the server.
  - **View-type plug-in architecture (entity viewer)**: `ViewType` registry + `ViewTypeEngine` + `IViewTypeDescriptor`/`IViewRenderer`/`IViewPropSheet` contracts in `ng-entity-viewer`, with Grid/Cards/Timeline/Map descriptors. The host now **dynamic-mounts** any registered plug-in view type (via `ViewContainerRef`) with zero host changes, and the switcher shows the active type's icon + label, collapsing from an icon strip to a dropdown as the list grows. **Cluster view type** added in `@memberjunction/ng-clustering` (descriptor + `IViewRenderer` wrapper over the scatter + `IViewPropSheet` + an Entity-Document availability engine) — available on any entity with vectors, reusing the same `ClusteringService`. The active view type persists to `UserView.ViewTypeID` (new source of truth; backfilled from the legacy `DisplayState.defaultMode`) and per-view-type config to `UserView.DisplayState.viewTypeConfigs` (new typed `IViewTypeConfigEntry`). `ViewType.Icon` is now `ExtendedType='Icon'` for the admin icon picker. See `packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`.
  - **Classify UX**: per-tab scroll fix, Refresh buttons, meaningful content-item display names, loading states, `BaseEntityEvent` reactivity, and load-more pagination.
  - **Audit & analytics**: direct tag→prompt-run lineage (`AIPromptRunID` + `Reasoning` on Content Item Tags), `ClassifyAnalyticsEngine`, reusable item grid + drilldown, and an Overview analytics section.
  - **Setup & onboarding**: contextual prompt injection (org/content-type/source aggregation), `generateSeedTaxonomy` (clustering-backed) + resolver, source-form domain-context UI, org-context editor, inline Entity Document creation, seed-taxonomy review, and a guided setup wizard.
  - **Visualize surface**: Knowledge Hub "Clusters" tab generalized to a "Visualize" host with Clusters / Tag Cloud modes, a `TagCloudEngine`, and a shared record drilldown.
  - **Foundations**: `ApplicationSettingEngine` (global + app-scoped settings), and the `tag-engine` → `tag-engine-base` split so browser code no longer pulls server-only AI dependencies.
  - **Fix**: stop server-only packages (`templates` → `aiengine`/`ai-provider-bundle`, storage, vector-DB and LLM provider SDKs) from leaking into the browser class-registration manifest, which previously broke the MJExplorer cold build. Added CLAUDE.md guardrails to the Bootstrap and BootstrapLite packages.

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [9ddea03]
- Updated dependencies [6ea4de7]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/clustering-engine@5.40.0
  - @memberjunction/content-autotagging@5.40.0
  - @memberjunction/esignature@5.40.0
  - @memberjunction/ai-agent-manager@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-mcp-client@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/ai-vector-sync@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/code-execution@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/communication-engine@5.40.0
  - @memberjunction/external-change-detection@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/interactive-component-types@5.40.0
  - @memberjunction/lists@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/storage@5.40.0
  - @memberjunction/react-linter@5.40.0
  - @memberjunction/search-engine@5.40.0
  - @memberjunction/geo-core@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/ai-betty-bot@5.40.0
  - @memberjunction/lists-base@5.40.0
  - @memberjunction/export-engine@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0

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
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [a1e2776]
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
- Updated dependencies [315ff4d]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/ai-vector-sync@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/search-engine@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/react-linter@5.39.0
  - @memberjunction/ai-agent-manager@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/ai-mcp-client@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/code-execution@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/communication-engine@5.39.0
  - @memberjunction/content-autotagging@5.39.0
  - @memberjunction/external-change-detection@5.39.0
  - @memberjunction/interactive-component-types@5.39.0
  - @memberjunction/lists@5.39.0
  - @memberjunction/storage@5.39.0
  - @memberjunction/geo-core@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/lists-base@5.39.0
  - @memberjunction/export-engine@5.39.0
  - @memberjunction/sql-dialect@5.39.0

## 5.38.0

### Minor Changes

- 918d663: Interactive Forms — runtime authoring loop is now closed end-to-end.

  **Versioning lifecycle (server-side actions).** The single `Create Interactive Form` action has been split into a versioning-aware family:
  - `Create Interactive Form` — net-new only; returns `ALREADY_EXISTS` if the user already has an Active override for the entity.
  - `Modify Interactive Form` — branches on the pointed-to Component's status: Pending → modify the row in place (no version proliferation during chat refinement); Active → insert a new Component v(N+1) with `Status='Pending'` and a sibling Pending Override, leaving the live form untouched.
  - `Activate Interactive Form Version` — flips a Pending override to Active and atomically demotes the prior Active to Inactive.
  - `Revert Interactive Form` — re-points an Active override at an older Component in the same Name lineage. Pure UPDATE; old rows preserved.
  - `Get Active Form For Entity` — read-only; returns the resolved override + the full applicable-variants list.
  - `Get Default Form Scaffold For Entity` — new read-only action that produces a working `ComponentSpec` mirroring the CodeGen Angular default layout. Replaces "write JSX from scratch" as the agent's baseline.

  **Form-aware artifact viewer.** When a component artifact's spec declares `componentRole: 'form'`, the viewer auto-loads a Top-1 record from the declared entity, mounts via `<mj-interactive-form>` (with `componentSpec` + `record` now `@Input()`s), and exposes a search-as-you-type record picker plus an **Apply to my form** action. Falls back to a synthetic `NewRecord()` when the entity has no rows yet.

  **Variant switcher.** `FormResolverService` now returns the full applicable-variants list alongside the resolved override. `<mj-record-form-container>` renders a compact "Form: \<name\> ▾" picker between the toolbar and the form body when more than one variant applies; selection is persisted per-user per-entity in localStorage.

  **Cockpit reshape.** Form Builder dashboard is no longer canvas-first: 4-pane layout with a forms list + versions rail on the left, a Preview/Code/Layout tabbed center, and a Form Builder AI pane on the right. Both side rails collapse to a strip with state persisted in localStorage.

  **Shared fixture.** `buildFixtureFormHostProps` promoted from Component Studio to `@memberjunction/interactive-component-types/forms` so the artifact viewer and Studio share one implementation.

  **Migration.** `EntityFormOverride.Notes` column (NVARCHAR(MAX), nullable) for human commentary on overrides. Validator audited against the CHECK constraint — no patch required.

  **Agent prompt.** `form-builder.template.md` rewritten around the new action toolbox; teaches the agent to call `Get Active Form For Entity` first and branch between Create / Modify (new-version) / Modify (in-place). Sage's prompt gets a one-line routing rule to delegate form requests to Form Builder.

### Patch Changes

- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [b2ad244]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/content-autotagging@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/interactive-component-types@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/search-engine@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/ai-agent-manager@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/ai-vector-sync@5.38.0
  - @memberjunction/ai-mcp-client@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/code-execution@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/communication-engine@5.38.0
  - @memberjunction/external-change-detection@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/lists@5.38.0
  - @memberjunction/storage@5.38.0
  - @memberjunction/react-linter@5.38.0
  - @memberjunction/geo-core@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-betty-bot@5.38.0
  - @memberjunction/lists-base@5.38.0
  - @memberjunction/export-engine@5.38.0

## 5.37.0

### Patch Changes

- e32f21f: Route `RunAdhocQueryAction.ensureRowLimit` through `QueryPagingEngine.WrapWithMaxRows` instead of the regex it had been using. The prior regex produced invalid T-SQL for `SELECT DISTINCT …` inputs (injecting `TOP N` between `SELECT` and `DISTINCT`, but T-SQL requires `SELECT DISTINCT TOP N`), silently dropped the cap on `WITH`/CTE-headed inputs, and only capped the first branch of `UNION`/`INTERSECT`/`EXCEPT` queries. The agent's "Run Ad-hoc Query" tool routinely emits DISTINCT and was getting stuck in retry loops because every SQL it generated got mangled. Delegating to the AST-based path picks up the full DISTINCT / set-op / CTE / TOP-PERCENT / WITH-TIES handling already in place for saved queries via `RenderPipeline`, plus the hard-ceiling enforcement added on this branch.
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/ai-agent-manager@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/ai-vector-sync@5.37.0
  - @memberjunction/content-autotagging@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/ai-mcp-client@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/code-execution@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/communication-engine@5.37.0
  - @memberjunction/external-change-detection@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/lists@5.37.0
  - @memberjunction/storage@5.37.0
  - @memberjunction/search-engine@5.37.0
  - @memberjunction/geo-core@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/ai-betty-bot@5.37.0
  - @memberjunction/lists-base@5.37.0
  - @memberjunction/export-engine@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- 91036ee: Refreshable, shareable, taggable Lists with an agent-callable Actions surface.
  - New `@memberjunction/lists` core: ListOperations (delta + drop-guard + materialize/refresh/set-op), ListSharing, AudienceResolver.
  - `MJ: Lists` lineage fields (SourceViewID, SourceFilterSnapshot, LastRefreshedAt, RefreshMode, UseSnapshot) wired into Refresh-from-source.
  - GraphQL: ListOperationsResolver + GraphQLListsClient. New `SendToAudience` in communication-engine.
  - 12 new Actions covering materialize / refresh / share / invite / move / compose / resolve-audience / send-to-audience.
  - UI: Save-as-List, mixed list+view operands, compose-into-target, Shared With Me tab, invitations + audit-log dialogs, viewer-perspective gating, bulk Move/Copy with delta-confirm, tag chips + filter, list-stats sidebar, audience picker, Communications New Message page, Excel/CSV/JSON column-picker export.

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/lists@5.36.0
  - @memberjunction/lists-base@5.36.0
  - @memberjunction/communication-engine@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agent-manager@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/ai-mcp-client@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/ai-vector-sync@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/content-autotagging@5.36.0
  - @memberjunction/external-change-detection@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/storage@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/search-engine@5.36.0
  - @memberjunction/geo-core@5.36.0
  - @memberjunction/code-execution@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/ai-betty-bot@5.36.0
  - @memberjunction/export-engine@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0

## 5.35.0

### Patch Changes

- c1f1cad: Add pluggable geocoding provider abstraction with Google, Geocod.io, and HERE implementations (expands GeoCodeSource enum and adds provider registry). Polish the Home dashboard pin empty state with a dismissible "Don't show this again" preference persisted via UserInfoEngine, and speed up the Add Pin panel by reading from cached DashboardEngine, UserViewEngine, QueryEngine, and ActionEngineBase singletons instead of firing fresh RunViews on every open, with background pre-warm on home load.
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [6f083dd]
- Updated dependencies [32c4a02]
- Updated dependencies [7332992]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/geo-core@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/ai-vector-sync@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ai-agent-manager@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/ai-mcp-client@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/code-execution@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/communication-engine@5.35.0
  - @memberjunction/content-autotagging@5.35.0
  - @memberjunction/external-change-detection@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/storage@5.35.0
  - @memberjunction/search-engine@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/export-engine@5.35.0
  - @memberjunction/sql-dialect@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-agent-manager@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/ai-mcp-client@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/ai-vector-sync@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/code-execution@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/communication-engine@5.34.1
  - @memberjunction/content-autotagging@5.34.1
  - @memberjunction/external-change-detection@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/storage@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/search-engine@5.34.1
  - @memberjunction/geo-core@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/ai-betty-bot@5.34.1
  - @memberjunction/export-engine@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1

## 5.34.0

### Minor Changes

- 7ccaf70: Thread per-call multi-tenant `SearchContext` through the `__Scoped_Search` action. Two new optional inputs — `PrimaryScopeRecordID` (string UUID) and `SecondaryScopes` (JSON object of dimension-name → value) — get assembled into a `SearchContext` and passed to `SearchEngine.Search()`. The engine renders them into the scope's Nunjucks `MetadataFilter` / `ExtraFilter` / `UserSearchString` / `FolderPath` at search time, so a single `MJ: Search Scope` definition can serve many tenants without per-tenant scope clones. `SecondaryScopes` values are validated against `string | number | boolean | string[]` — incompatible entries are dropped with a log rather than failing the call. Guide and class-level JSDoc updated.
- ae5cfbd: Search Scopes & RAG+ — multi-phase ship

  A bundled feature release across the search pipeline (Phases 2A–6 of
  the Search Scopes & RAG+ initiative). Highlights:

  **SearchEngine pipeline**
  - New `SimpleVectorDatabase` in-process driver — points
    `VectorDBBase` at any entity column with an `EmbeddingVector`
    field. Suitable for dev / agent-memory / small-medium corpora.
    Constructor accepts an empty/missing API key (in-process driver
    has no remote auth target).
  - `VectorDBBase.QueryIndex(params, contextUser?)` — `contextUser`
    is now a proper second parameter instead of being smuggled
    through `filter.__contextUser`. Pinecone/Qdrant/pgvector ignore
    it (they auth via API key); in-process drivers use it for
    RunView's server-side RLS guard. Method-level pattern matches
    MJ's `RunView(params, contextUser)` and `GetEntityObject(name,
contextUser)` conventions.
  - `SearchFusion` — multi-provider score evidence is now preserved
    through RRF. Previously the second provider's `ScoreBreakdown`
    contribution was silently dropped when the same RecordID
    appeared in two provider lists, causing the merged item to
    rank below single-provider hits. Records that match in
    Vector + Entity now carry both contributions and rank
    correctly.
  - Defensive sanitation in `Fuse()` — items with non-finite Score
    (NaN, Infinity), empty/non-string RecordID, or null payloads are
    filtered before fusion. Closes a class of failure modes from
    misbehaving 3rd-party providers.
  - Tier-1 input edge cases hardened — null/undefined/non-string
    Query no longer TypeErrors, surfaces a clean Failure result.
    `EntitySearchProvider` now strips SQL LIKE wildcards (`%`, `_`,
    `[`, `]`) from user input — `Query="%"` no longer matches every
    row through the LIKE-injection vector.
  - Streaming search — `SearchEngine.streamSearch()` v2 emits
    provider events as soon as each provider promise settles
    (concurrent emission), not in registration order.

  **Permission gate (Phase 2A)**
  - `SearchScopePermissionResolver` enforces a 6-step decision tree:
    AgentNone → AgentAssignedNotListed → DirectGrant → RoleGrant →
    AgentUnscopedAll → NoGrant.
  - `AIAgent.SearchScopeAccess` enum (`'None' | 'All' | 'Assigned'`)
    controls agent-side fallback when no per-user/per-role grant
    applies. `BypassCache` propagates through the dedup-linger cache
    so freshly-revoked grants take effect immediately.
  - New tests + agent scenarios cover all 13 permission-matrix cells
    (PM-01..PM-13).

  **Reranker catalog (Phase 2D)**
  - 4 reranker drivers — Cohere, Voyage, OpenAI judge, BGE local —
    all with `@RegisterClass(BaseReRanker, ...)`. Per-search
    `RerankerBudgetGuard` caps API spend; `EstimateCostCents` and
    `CostReporter` per driver. Graceful degradation when the
    upstream SDK rejects/times out/returns malformed responses.

  **Observability (Phase 3)**
  - `MJSearchExecutionLog` — every `Search()` invocation writes one
    row with Status / ResultCount / TotalDurationMs / RerankerCostCents
    / ProvidersJSON (per-source hit counts) / AIAgentID attribution.
    Forbidden gate decisions log `Status='Forbidden'` rows.
  - Knowledge Hub Config dashboard subtab visualizes the log:
    hit-rate, p50/p95 latency, top failure reasons, top users, total
    reranker cost.

  **External providers (Phase 5)**
  - 4 search providers — Elasticsearch, Typesense, Azure AI Search,
    OpenSearch — all with `@RegisterClass(BaseSearchProvider, ...)`.
  - New `AvailableSearchProviders` GraphQL query exposes the
    `BaseSearchProvider.GetAvailableProviders()` runtime catalog to
    the SearchScope form's provider dropdown (P5.5).

  **Angular / UI**
  - Custom `MJSearchScopeFormComponentExtended` (P2D.7 / P4) — fusion
    weights sliders, reranker dropdown, live-preview panel, A/B
    Kendall-tau similarity, CSV export of last 500 invocations.
  - Custom `MJSearchScopeProviderFormComponentExtended` (P5.5) —
    provider dropdown sourced from `MJ: Search Providers` rows,
    annotated with whether each provider's DriverClass is currently
    registered with the server's ClassFactory.
  - Streaming search consumer in `SearchService.StreamSearch()` —
    Angular Observable surface for the `StreamScopedSearch`
    mutation + `SearchStreamEvents` subscription.

  **Migration**
  - `V202605081416__v5.34.x__Search_Scopes_And_RAG_Plus.sql` —
    consolidated. Contains six DDL sections (Phase 1 baseline,
    `SearchScopePermission`, `SearchScope.RerankerBudgetCents`,
    `SearchExecutionLog`, `SearchScopeTestQuery`, unique-constraint
    fix) followed by five CodeGen runs that regenerate the entity
    metadata, sprocs, views, and permission grants for all of the
    above.

  **Test suite**
  - 17 end-to-end agent scenarios (s01–s17) under `agent-scenarios/`,
    driving real LLM tool-calls (Sage agent) against the SearchEngine
    - multi-provider RRF + reranker pipeline. 95 assertions; all PASS.
  - `@memberjunction/search-engine` vitest: 237 unit tests across 21
    files, all PASS. Covers fusion, providers (real + external),
    rerankers, scope template renderer, parent-ID metadata,
    streaming, permission resolver, edge cases, mid-flight failures.

  **Documentation**
  - `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` — comprehensive guide
    covering scope creation, agent integration, permission resolution,
    multi-scope fusion, reranker catalog, observability, external
    providers, how-to templates for adding a new provider /
    reranker / artifact tool library / vector index over an
    embedded entity column. Documents the embedding-regeneration
    contract for ops.

  See `RAG_plan.md` for the full multi-phase plan and `plans/
search-scopes-rag-plus/what-we-built.md` for the customer-facing
  summary.

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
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

- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [8dad9c5]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agent-manager@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/ai-mcp-client@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-vector-sync@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/code-execution@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/communication-engine@5.34.0
  - @memberjunction/content-autotagging@5.34.0
  - @memberjunction/external-change-detection@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/export-engine@5.34.0
  - @memberjunction/storage@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/search-engine@5.34.0
  - @memberjunction/geo-core@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- 312fcee: Fix two runtime SQL paths that referenced an entity's `BaseTable` directly, which fails under tightened DB grants (the runtime app user has SELECT only on BaseViews and EXECUTE on CRUD sprocs). Both paths now read from `BaseView` and route their identifier, string-literal, and bounded-string-cast generation through `SQLDialect` so the same code produces correct SQL on SQL Server, PostgreSQL, and any future supported platform.

  Adds three new helpers to `SQLDialect`: `QuoteStringLiteral` (concrete, both dialects share `''`-doubling escape), `QuoteColumnAlias` (abstract — bare on SQL Server, double-quoted on PG to preserve case), and `CastToBoundedString` (concrete, composed from existing `ResolveAbstractType` so it emits `NVARCHAR(450)` on SQL Server and `VARCHAR(450)` on PG).

  Refactored sites: `ScheduledGeocodingAction` orphan-cleanup `NOT EXISTS` filter, and `BuildChildDiscoverySQL` (IS-A subtype probe) on both `SQLServerDataProvider` and `PostgreSQLDataProvider` — the latter two also fix the runtime-failing `FROM [schema].[BaseTable]` shape that fired on every IS-A entity load and on the `FindISAChildEntity` GraphQL resolver.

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
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/search-engine@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-agent-manager@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/ai-mcp-client@5.33.0
  - @memberjunction/ai-vector-sync@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/code-execution@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/communication-engine@5.33.0
  - @memberjunction/content-autotagging@5.33.0
  - @memberjunction/external-change-detection@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/storage@5.33.0
  - @memberjunction/geo-core@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-betty-bot@5.33.0
  - @memberjunction/export-engine@5.33.0

## 5.32.0

### Patch Changes

- a7e8b3b: fix(geo): prevent OOM crash loops in ScheduledGeocodingAction by paginating RunView calls (500 records/page), replacing N+1 per-record SQL queries with a bulk Map lookup, adding a safety MaxTotal default of 50,000, and fixing a race condition in CreateGeoCodeRow on concurrent batch inserts
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/geo-core@5.32.0
  - @memberjunction/ai-agent-manager@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/ai-mcp-client@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/ai-vector-sync@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/code-execution@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/communication-engine@5.32.0
  - @memberjunction/content-autotagging@5.32.0
  - @memberjunction/external-change-detection@5.32.0
  - @memberjunction/generic-database-provider@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/storage@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/search-engine@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/ai-betty-bot@5.32.0
  - @memberjunction/export-engine@5.32.0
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
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/content-autotagging@5.31.0
  - @memberjunction/ai-agent-manager@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-mcp-client@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-vector-sync@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/code-execution@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/communication-engine@5.31.0
  - @memberjunction/external-change-detection@5.31.0
  - @memberjunction/generic-database-provider@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/export-engine@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/storage@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/search-engine@5.31.0
  - @memberjunction/geo-core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.30.1
- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-mcp-client@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-vector-sync@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/code-execution@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/communication-engine@5.30.1
- @memberjunction/content-autotagging@5.30.1
- @memberjunction/external-change-detection@5.30.1
- @memberjunction/generic-database-provider@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/export-engine@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/storage@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/search-engine@5.30.1
- @memberjunction/geo-core@5.30.1

## 5.30.0

### Minor Changes

- 4729398: Runtime Actions — Phase 1 complete. Introduces `Action.Type='Runtime'`, a new action type where agents dynamically generate, test, and persist JavaScript actions that execute in MJ's isolated-vm sandbox with a permissioned bridge to metadata, views, queries, entity CRUD, other actions, agents, and AI prompts. Ships the v5.29.x migration (new `RuntimeActionConfiguration`, universal `MaxExecutionTimeMS`, and `CreatedByAgentID` columns on `Action`), the JSONType-authored config interface, the Zod validator with drift detection, the bidirectional IPC bridge in WorkerPool, the full `utilities.*` handler surface, the ActionSmith meta-agent with `Create Runtime Action` / `Test Runtime Action` helpers, Agent Manager wiring, the generic `Execute Agent` action, and Runtime-aware approval UI enhancements. Minor bumps across all touched packages because the schema migration + metadata records are coupled surface changes.

### Patch Changes

- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/code-execution@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/ai-agent-manager@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/ai-vector-sync@5.30.0
  - @memberjunction/content-autotagging@5.30.0
  - @memberjunction/generic-database-provider@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/search-engine@5.30.0
  - @memberjunction/ai-mcp-client@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/communication-engine@5.30.0
  - @memberjunction/external-change-detection@5.30.0
  - @memberjunction/storage@5.30.0
  - @memberjunction/geo-core@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/export-engine@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/core@5.29.0
  - @memberjunction/generic-database-provider@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agent-manager@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-mcp-client@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/ai-vector-sync@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/code-execution@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/communication-engine@5.29.0
  - @memberjunction/content-autotagging@5.29.0
  - @memberjunction/external-change-detection@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/storage@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/search-engine@5.29.0
  - @memberjunction/geo-core@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/ai-betty-bot@5.29.0
  - @memberjunction/export-engine@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [1d62875]
- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/ai-vector-sync@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/content-autotagging@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/ai-agent-manager@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/ai-mcp-client@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/code-execution@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/communication-engine@5.28.0
  - @memberjunction/external-change-detection@5.28.0
  - @memberjunction/generic-database-provider@5.28.0
  - @memberjunction/storage@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/search-engine@5.28.0
  - @memberjunction/geo-core@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/ai-betty-bot@5.28.0
  - @memberjunction/export-engine@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai-agent-manager@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-mcp-client@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/ai-betty-bot@5.27.1
  - @memberjunction/ai-vector-sync@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/code-execution@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/communication-engine@5.27.1
  - @memberjunction/content-autotagging@5.27.1
  - @memberjunction/external-change-detection@5.27.1
  - @memberjunction/generic-database-provider@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/storage@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/search-engine@5.27.1
  - @memberjunction/geo-core@5.27.1
  - @memberjunction/export-engine@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
- Updated dependencies [1d9aa53]
  - @memberjunction/content-autotagging@5.27.0
  - @memberjunction/generic-database-provider@5.27.0
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/external-change-detection@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai-agent-manager@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/ai-mcp-client@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-betty-bot@5.27.0
  - @memberjunction/ai-vector-sync@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/code-execution@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/communication-engine@5.27.0
  - @memberjunction/integration-engine@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/export-engine@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/storage@5.27.0
  - @memberjunction/search-engine@5.27.0
  - @memberjunction/geo-core@5.27.0

## 5.26.0

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for
- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/external-change-detection@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-agent-manager@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-mcp-client@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/ai-vector-sync@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/communication-engine@5.26.0
  - @memberjunction/content-autotagging@5.26.0
  - @memberjunction/generic-database-provider@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/storage@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/search-engine@5.26.0
  - @memberjunction/geo-core@5.26.0
  - @memberjunction/code-execution@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/ai-betty-bot@5.26.0
  - @memberjunction/export-engine@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/ai-vector-sync@5.25.0
  - @memberjunction/content-autotagging@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/external-change-detection@5.25.0
  - @memberjunction/generic-database-provider@5.25.0
  - @memberjunction/geo-core@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/ai-agent-manager@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-mcp-client@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/code-execution@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/communication-engine@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/storage@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/ai-betty-bot@5.25.0
  - @memberjunction/export-engine@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/ai-vector-sync@5.24.0
  - @memberjunction/content-autotagging@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/ai-agent-manager@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai-mcp-client@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/code-execution@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/communication-engine@5.24.0
  - @memberjunction/external-change-detection@5.24.0
  - @memberjunction/generic-database-provider@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/storage@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/export-engine@5.24.0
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
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/generic-database-provider@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/ai-vector-sync@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/content-autotagging@5.23.0
  - @memberjunction/ai-agent-manager@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/ai-mcp-client@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/code-execution@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/communication-engine@5.23.0
  - @memberjunction/external-change-detection@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/storage@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/export-engine@5.23.0

## 5.22.0

### Patch Changes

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
  - @memberjunction/core@5.22.0
  - @memberjunction/ai-vector-sync@5.22.0
  - @memberjunction/content-autotagging@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ai-agent-manager@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/generic-database-provider@5.22.0
  - @memberjunction/ai-mcp-client@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/code-execution@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/communication-engine@5.22.0
  - @memberjunction/external-change-detection@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/storage@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/export-engine@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/ai-vector-sync@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/ai-agent-manager@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/ai-mcp-client@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/code-execution@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/communication-engine@5.21.0
  - @memberjunction/content-autotagging@5.21.0
  - @memberjunction/external-change-detection@5.21.0
  - @memberjunction/generic-database-provider@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/storage@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/export-engine@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [cc954e1]
- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/generic-database-provider@5.20.0
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-agent-manager@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-mcp-client@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/ai-vector-sync@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/code-execution@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/communication-engine@5.20.0
  - @memberjunction/content-autotagging@5.20.0
  - @memberjunction/external-change-detection@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/storage@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/ai-betty-bot@5.20.0
  - @memberjunction/export-engine@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-agent-manager@5.19.0
  - @memberjunction/ai-engine-base@5.19.0
  - @memberjunction/ai@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/aiengine@5.19.0
  - @memberjunction/ai-mcp-client@5.19.0
  - @memberjunction/ai-prompts@5.19.0
  - @memberjunction/ai-betty-bot@5.19.0
  - @memberjunction/ai-vector-sync@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/code-execution@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/communication-types@5.19.0
  - @memberjunction/communication-engine@5.19.0
  - @memberjunction/content-autotagging@5.19.0
  - @memberjunction/external-change-detection@5.19.0
  - @memberjunction/generic-database-provider@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/export-engine@5.19.0
  - @memberjunction/global@5.19.0
  - @memberjunction/storage@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [5f91957]
- Updated dependencies [48f7296]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/ai-agent-manager@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/generic-database-provider@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/ai-vector-sync@5.18.0
  - @memberjunction/content-autotagging@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/communication-engine@5.18.0
  - @memberjunction/external-change-detection@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/ai-mcp-client@5.18.0
  - @memberjunction/ai-betty-bot@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/code-execution@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/export-engine@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/storage@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [4b6fd2a]
- Updated dependencies [bbfbf5e]
- Updated dependencies [9881045]
  - @memberjunction/generic-database-provider@5.17.0
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-agent-manager@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-mcp-client@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/ai-vector-sync@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/code-execution@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/communication-engine@5.17.0
  - @memberjunction/content-autotagging@5.17.0
  - @memberjunction/external-change-detection@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/storage@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/ai-betty-bot@5.17.0
  - @memberjunction/export-engine@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-agent-manager@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-mcp-client@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/ai-vector-sync@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/code-execution@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/communication-engine@5.16.0
  - @memberjunction/content-autotagging@5.16.0
  - @memberjunction/external-change-detection@5.16.0
  - @memberjunction/generic-database-provider@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/storage@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/ai-betty-bot@5.16.0
  - @memberjunction/export-engine@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- d01f697: MJ SQL Parser: unified parser for SQL + Nunjucks templates + composition tokens. Replaces fragmented regex-based SQL parsing across 6 packages with a single MJSQLParser class providing AST-based tokenization, placeholder substitution, CTE extraction, ORDER BY remapping, and deterministic parameter/field extraction. Moves QueryPagingEngine from MJCore to GenericDatabaseProvider with AST-based paging. Fixes backtick quoting, table-qualified ORDER BY remapping, trailing semicolon, and FOR XML parsing bugs.
- 2488c5c: Fix External Change Detection OOM crashes by replacing unbounded OR-clause record fetching with paginated detection queries (ot.\* + ORDER BY), interleaved per-entity detect-replay to bound memory, and dynamic concurrency based on table row counts. Adds production safety mechanisms: circuit breaker, cooldown pause, and heap guard.
- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/generic-database-provider@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/external-change-detection@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-agent-manager@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/ai-mcp-client@5.15.0
  - @memberjunction/ai-vector-sync@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/code-execution@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/communication-engine@5.15.0
  - @memberjunction/content-autotagging@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/storage@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/export-engine@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Minor Changes

- 6489cd8: metadata

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/generic-database-provider@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agent-manager@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-mcp-client@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/ai-vector-sync@5.14.0
  - @memberjunction/code-execution@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/communication-engine@5.14.0
  - @memberjunction/content-autotagging@5.14.0
  - @memberjunction/external-change-detection@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/storage@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/export-engine@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [9474e4a]
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/external-change-detection@5.13.0
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-agent-manager@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-mcp-client@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/ai-vector-sync@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/code-execution@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/communication-engine@5.13.0
  - @memberjunction/content-autotagging@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/storage@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-betty-bot@5.13.0
  - @memberjunction/export-engine@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.
- d92502e: migration/metadata

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/external-change-detection@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-agent-manager@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-mcp-client@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/ai-vector-sync@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/code-execution@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/communication-engine@5.12.0
  - @memberjunction/content-autotagging@5.12.0
  - @memberjunction/storage@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/export-engine@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/ai-agent-manager@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-mcp-client@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/ai-vector-sync@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/code-execution@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/communication-engine@5.11.0
  - @memberjunction/content-autotagging@5.11.0
  - @memberjunction/external-change-detection@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/storage@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/ai-betty-bot@5.11.0
  - @memberjunction/export-engine@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.10.1
- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/aiengine@5.10.1
- @memberjunction/ai-mcp-client@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-vector-sync@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/code-execution@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/communication-engine@5.10.1
- @memberjunction/content-autotagging@5.10.1
- @memberjunction/external-change-detection@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/export-engine@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/storage@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-agent-manager@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-mcp-client@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/ai-vector-sync@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/code-execution@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/communication-engine@5.10.0
  - @memberjunction/content-autotagging@5.10.0
  - @memberjunction/external-change-detection@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/storage@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/ai-betty-bot@5.10.0
  - @memberjunction/export-engine@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- c6a0df2: Fix extensionless ESM barrel re-exports by adding .js extensions for Node.js 22+ compatibility
- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-agent-manager@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-mcp-client@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/ai-vector-sync@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/communication-engine@5.9.0
  - @memberjunction/content-autotagging@5.9.0
  - @memberjunction/external-change-detection@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/storage@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-betty-bot@5.9.0
  - @memberjunction/code-execution@5.9.0
  - @memberjunction/export-engine@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-agent-manager@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-mcp-client@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/ai-vector-sync@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/code-execution@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/communication-engine@5.8.0
  - @memberjunction/content-autotagging@5.8.0
  - @memberjunction/external-change-detection@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/storage@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/ai-betty-bot@5.8.0
  - @memberjunction/export-engine@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/aiengine@5.7.0
  - @memberjunction/ai-betty-bot@5.7.0
  - @memberjunction/ai-vector-sync@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/content-autotagging@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/ai-agent-manager@5.7.0
  - @memberjunction/ai-mcp-client@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/code-execution@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/communication-engine@5.7.0
  - @memberjunction/external-change-detection@5.7.0
  - @memberjunction/storage@5.7.0
  - @memberjunction/export-engine@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Minor Changes

- cf9ac82: metadata

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-agent-manager@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-mcp-client@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/ai-vector-sync@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/code-execution@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/communication-engine@5.6.0
  - @memberjunction/content-autotagging@5.6.0
  - @memberjunction/external-change-detection@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/storage@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/ai-betty-bot@5.6.0
  - @memberjunction/export-engine@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/ai-agent-manager@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-mcp-client@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/ai-betty-bot@5.5.0
  - @memberjunction/ai-vector-sync@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/code-execution@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/communication-engine@5.5.0
  - @memberjunction/content-autotagging@5.5.0
  - @memberjunction/external-change-detection@5.5.0
  - @memberjunction/export-engine@5.5.0
  - @memberjunction/storage@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.4.1
- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai-engine-base@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-mcp-client@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-betty-bot@5.4.1
- @memberjunction/ai-vector-sync@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/code-execution@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/communication-types@5.4.1
- @memberjunction/communication-engine@5.4.1
- @memberjunction/content-autotagging@5.4.1
- @memberjunction/external-change-detection@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/export-engine@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/storage@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/ai-agent-manager@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-mcp-client@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/ai-vector-sync@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/communication-engine@5.4.0
  - @memberjunction/content-autotagging@5.4.0
  - @memberjunction/external-change-detection@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/storage@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/ai-betty-bot@5.4.0
  - @memberjunction/code-execution@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/export-engine@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-mcp-client@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-betty-bot@5.3.1
- @memberjunction/ai-vector-sync@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/code-execution@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/communication-engine@5.3.1
- @memberjunction/content-autotagging@5.3.1
- @memberjunction/external-change-detection@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/export-engine@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/storage@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-agent-manager@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-mcp-client@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/ai-vector-sync@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/communication-engine@5.3.0
  - @memberjunction/content-autotagging@5.3.0
  - @memberjunction/external-change-detection@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/storage@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/ai-betty-bot@5.3.0
  - @memberjunction/code-execution@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/export-engine@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-agent-manager@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/ai-vector-sync@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/communication-engine@5.2.0
  - @memberjunction/ai-mcp-client@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/content-autotagging@5.2.0
  - @memberjunction/external-change-detection@5.2.0
  - @memberjunction/storage@5.2.0
  - @memberjunction/code-execution@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/ai-betty-bot@5.2.0
  - @memberjunction/export-engine@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-agent-manager@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-mcp-client@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/ai-betty-bot@5.1.0
  - @memberjunction/ai-vector-sync@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/code-execution@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/communication-engine@5.1.0
  - @memberjunction/content-autotagging@5.1.0
  - @memberjunction/external-change-detection@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/storage@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/export-engine@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [786a390]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agent-manager@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-mcp-client@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-betty-bot@5.0.0
  - @memberjunction/ai-vector-sync@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/code-execution@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/communication-engine@5.0.0
  - @memberjunction/content-autotagging@5.0.0
  - @memberjunction/external-change-detection@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/export-engine@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/storage@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-agent-manager@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-mcp-client@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/ai-vector-sync@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/code-execution@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/communication-engine@4.4.0
  - @memberjunction/content-autotagging@4.4.0
  - @memberjunction/external-change-detection@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/storage@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/ai-betty-bot@4.4.0
  - @memberjunction/export-engine@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@4.3.1
- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai-engine-base@4.3.1
- @memberjunction/ai@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/aiengine@4.3.1
- @memberjunction/ai-mcp-client@4.3.1
- @memberjunction/ai-prompts@4.3.1
- @memberjunction/ai-betty-bot@4.3.1
- @memberjunction/ai-vector-sync@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/code-execution@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/communication-types@4.3.1
- @memberjunction/communication-engine@4.3.1
- @memberjunction/content-autotagging@4.3.1
- @memberjunction/external-change-detection@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/core-entities-server@4.3.1
- @memberjunction/export-engine@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/storage@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ai-agent-manager@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-mcp-client@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/ai-vector-sync@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/code-execution@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/communication-engine@4.3.0
  - @memberjunction/content-autotagging@4.3.0
  - @memberjunction/external-change-detection@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/storage@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/ai-betty-bot@4.3.0
  - @memberjunction/export-engine@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-agent-manager@4.2.0
- @memberjunction/ai-agents@4.2.0
- @memberjunction/ai-engine-base@4.2.0
- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/aiengine@4.2.0
- @memberjunction/ai-mcp-client@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-betty-bot@4.2.0
- @memberjunction/ai-vector-sync@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/code-execution@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/communication-types@4.2.0
- @memberjunction/communication-engine@4.2.0
- @memberjunction/content-autotagging@4.2.0
- @memberjunction/external-change-detection@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/core-entities-server@4.2.0
- @memberjunction/export-engine@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/storage@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0

## 4.1.0

### Patch Changes

- 9fab8ca: ESM Compatibility
- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/code-execution@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/content-autotagging@4.1.0
  - @memberjunction/ai-vector-sync@4.1.0
  - @memberjunction/export-engine@4.1.0
  - @memberjunction/storage@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/external-change-detection@4.1.0
  - @memberjunction/ai-agent-manager@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-mcp-client@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/communication-engine@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/ai-betty-bot@4.1.0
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
  - @memberjunction/ai-agent-manager@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-mcp-client@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-betty-bot@4.0.0
  - @memberjunction/ai-vector-sync@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/code-execution@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/communication-engine@4.0.0
  - @memberjunction/content-autotagging@4.0.0
  - @memberjunction/external-change-detection@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/export-engine@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/storage@4.0.0

## 3.4.0

### Patch Changes

- cf1df5b: no migration
- Updated dependencies [d596467]
- Updated dependencies [cf1df5b]
- Updated dependencies [fca3ce4]
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/ai-mcp-client@3.4.0
  - @memberjunction/storage@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/content-autotagging@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/external-change-detection@3.4.0
  - @memberjunction/ai-agent-manager@3.4.0
  - @memberjunction/ai-engine-base@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/ai-vector-sync@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/communication-types@3.4.0
  - @memberjunction/communication-engine@3.4.0
  - @memberjunction/code-execution@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/ai-betty-bot@3.4.0
  - @memberjunction/export-engine@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Patch Changes

- d844955: Reduce deprecation warnings by upgrading packages
- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
- Updated dependencies [d844955]
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/content-autotagging@3.3.0
  - @memberjunction/ai-agent-manager@3.3.0
  - @memberjunction/ai-engine-base@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/ai-vector-sync@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/communication-types@3.3.0
  - @memberjunction/communication-engine@3.3.0
  - @memberjunction/external-change-detection@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/storage@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/ai-betty-bot@3.3.0
  - @memberjunction/code-execution@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/export-engine@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Minor Changes

- 6806a6c: Add enterprise file storage accounts with credential-based authentication

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/storage@3.2.0
  - @memberjunction/ai-agent-manager@3.2.0
  - @memberjunction/ai-engine-base@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/ai-vector-sync@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/communication-types@3.2.0
  - @memberjunction/communication-engine@3.2.0
  - @memberjunction/content-autotagging@3.2.0
  - @memberjunction/external-change-detection@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/ai-betty-bot@3.2.0
  - @memberjunction/code-execution@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/export-engine@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-agent-manager@3.1.1
- @memberjunction/ai-agents@3.1.1
- @memberjunction/ai-engine-base@3.1.1
- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/aiengine@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-betty-bot@3.1.1
- @memberjunction/ai-vector-sync@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/code-execution@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/communication-types@3.1.1
- @memberjunction/communication-engine@3.1.1
- @memberjunction/content-autotagging@3.1.1
- @memberjunction/external-change-detection@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/core-entities-server@3.1.1
- @memberjunction/export-engine@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/storage@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-agent-manager@3.0.0
- @memberjunction/ai-agents@3.0.0
- @memberjunction/ai-engine-base@3.0.0
- @memberjunction/ai@3.0.0
- @memberjunction/ai-core-plus@3.0.0
- @memberjunction/aiengine@3.0.0
- @memberjunction/ai-prompts@3.0.0
- @memberjunction/ai-betty-bot@3.0.0
- @memberjunction/ai-vector-sync@3.0.0
- @memberjunction/actions-base@3.0.0
- @memberjunction/code-execution@3.0.0
- @memberjunction/actions@3.0.0
- @memberjunction/communication-types@3.0.0
- @memberjunction/communication-engine@3.0.0
- @memberjunction/content-autotagging@3.0.0
- @memberjunction/external-change-detection@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/core-entities-server@3.0.0
- @memberjunction/export-engine@3.0.0
- @memberjunction/global@3.0.0
- @memberjunction/storage@3.0.0
- @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agent-manager@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-engine-base@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/ai-vector-sync@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/code-execution@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/communication-types@2.133.0
  - @memberjunction/communication-engine@2.133.0
  - @memberjunction/content-autotagging@2.133.0
  - @memberjunction/external-change-detection@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/storage@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/ai-betty-bot@2.133.0
  - @memberjunction/export-engine@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agent-manager@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-engine-base@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/ai-vector-sync@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/code-execution@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/communication-types@2.132.0
  - @memberjunction/communication-engine@2.132.0
  - @memberjunction/content-autotagging@2.132.0
  - @memberjunction/external-change-detection@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/storage@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/ai-betty-bot@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-agent-manager@2.131.0
  - @memberjunction/ai-engine-base@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/ai-vector-sync@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/code-execution@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/communication-types@2.131.0
  - @memberjunction/communication-engine@2.131.0
  - @memberjunction/content-autotagging@2.131.0
  - @memberjunction/external-change-detection@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/storage@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/ai-betty-bot@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.130.1
- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai-engine-base@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-betty-bot@2.130.1
- @memberjunction/ai-vector-sync@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/code-execution@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/communication-types@2.130.1
- @memberjunction/communication-engine@2.130.1
- @memberjunction/content-autotagging@2.130.1
- @memberjunction/external-change-detection@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/storage@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai-engine-base@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-betty-bot@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/ai-agent-manager@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/ai-vector-sync@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/content-autotagging@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/external-change-detection@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/code-execution@2.130.0
  - @memberjunction/communication-types@2.130.0
  - @memberjunction/communication-engine@2.130.0
  - @memberjunction/storage@2.130.0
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
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/ai-engine-base@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-betty-bot@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/ai-agent-manager@2.129.0
  - @memberjunction/ai-vector-sync@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/code-execution@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/communication-types@2.129.0
  - @memberjunction/communication-engine@2.129.0
  - @memberjunction/content-autotagging@2.129.0
  - @memberjunction/external-change-detection@2.129.0
  - @memberjunction/storage@2.129.0
  - @memberjunction/ai@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-agent-manager@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/ai-engine-base@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/ai-vector-sync@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/code-execution@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/communication-types@2.128.0
  - @memberjunction/communication-engine@2.128.0
  - @memberjunction/content-autotagging@2.128.0
  - @memberjunction/external-change-detection@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/storage@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/ai-betty-bot@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/ai-agent-manager@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/ai-engine-base@2.127.0
  - @memberjunction/ai-vector-sync@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/code-execution@2.127.0
  - @memberjunction/communication-types@2.127.0
  - @memberjunction/communication-engine@2.127.0
  - @memberjunction/content-autotagging@2.127.0
  - @memberjunction/external-change-detection@2.127.0
  - @memberjunction/storage@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-betty-bot@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.126.1
- @memberjunction/ai-agents@2.126.1
- @memberjunction/ai-engine-base@2.126.1
- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/aiengine@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-betty-bot@2.126.1
- @memberjunction/ai-vector-sync@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/code-execution@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/communication-types@2.126.1
- @memberjunction/communication-engine@2.126.1
- @memberjunction/content-autotagging@2.126.1
- @memberjunction/external-change-detection@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/core-entities-server@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/storage@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [4d1d468]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/communication-types@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-agent-manager@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/communication-engine@2.126.0
  - @memberjunction/ai-engine-base@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/ai-vector-sync@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/code-execution@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/content-autotagging@2.126.0
  - @memberjunction/external-change-detection@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/storage@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/ai-betty-bot@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [e1569fc]
- Updated dependencies [bd4aa3d]
- Updated dependencies [a692034]
  - @memberjunction/communication-types@2.125.0
  - @memberjunction/communication-engine@2.125.0
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-agent-manager@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/ai-engine-base@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/ai-vector-sync@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/code-execution@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/content-autotagging@2.125.0
  - @memberjunction/external-change-detection@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/storage@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/ai-betty-bot@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/ai-agent-manager@2.124.0
  - @memberjunction/ai-engine-base@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/ai-vector-sync@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/code-execution@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/communication-types@2.124.0
  - @memberjunction/communication-engine@2.124.0
  - @memberjunction/content-autotagging@2.124.0
  - @memberjunction/external-change-detection@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/storage@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/ai-betty-bot@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agent-manager@2.123.1
- @memberjunction/ai-agents@2.123.1
- @memberjunction/ai-engine-base@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-betty-bot@2.123.1
- @memberjunction/ai-vector-sync@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/code-execution@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/communication-types@2.123.1
- @memberjunction/communication-engine@2.123.1
- @memberjunction/content-autotagging@2.123.1
- @memberjunction/external-change-detection@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/storage@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/ai-agent-manager@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/ai-vector-sync@2.123.0
  - @memberjunction/content-autotagging@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/external-change-detection@2.123.0
  - @memberjunction/communication-engine@2.123.0
  - @memberjunction/ai-engine-base@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/ai-betty-bot@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/code-execution@2.123.0
  - @memberjunction/communication-types@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0
  - @memberjunction/storage@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-agent-manager@2.122.2
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/ai-vector-sync@2.122.2
  - @memberjunction/content-autotagging@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-engine-base@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/communication-types@2.122.2
  - @memberjunction/communication-engine@2.122.2
  - @memberjunction/external-change-detection@2.122.2
  - @memberjunction/storage@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/ai-betty-bot@2.122.2
  - @memberjunction/code-execution@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agents@2.122.1
- @memberjunction/ai-engine-base@2.122.1
- @memberjunction/ai-core-plus@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-vector-sync@2.122.1
- @memberjunction/code-execution@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/communication-engine@2.122.1
- @memberjunction/content-autotagging@2.122.1
- @memberjunction/external-change-detection@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/storage@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/ai-engine-base@2.122.0
  - @memberjunction/ai-core-plus@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/ai-vector-sync@2.122.0
  - @memberjunction/code-execution@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/communication-engine@2.122.0
  - @memberjunction/content-autotagging@2.122.0
  - @memberjunction/external-change-detection@2.122.0
  - @memberjunction/storage@2.122.0
  - @memberjunction/global@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/ai-engine-base@2.121.0
  - @memberjunction/ai-core-plus@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/ai-vector-sync@2.121.0
  - @memberjunction/code-execution@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/communication-engine@2.121.0
  - @memberjunction/content-autotagging@2.121.0
  - @memberjunction/external-change-detection@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/storage@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/global@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/ai-engine-base@2.120.0
  - @memberjunction/ai-core-plus@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/ai-vector-sync@2.120.0
  - @memberjunction/code-execution@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/communication-engine@2.120.0
  - @memberjunction/content-autotagging@2.120.0
  - @memberjunction/external-change-detection@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/storage@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/global@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/ai-core-plus@2.119.0
  - @memberjunction/ai-engine-base@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/ai-vector-sync@2.119.0
  - @memberjunction/code-execution@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/communication-engine@2.119.0
  - @memberjunction/content-autotagging@2.119.0
  - @memberjunction/external-change-detection@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/storage@2.119.0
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
  - @memberjunction/ai-core-plus@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/ai-engine-base@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/communication-engine@2.118.0
  - @memberjunction/content-autotagging@2.118.0
  - @memberjunction/external-change-detection@2.118.0
  - @memberjunction/storage@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/ai-vector-sync@2.118.0
  - @memberjunction/code-execution@2.118.0
  - @memberjunction/global@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/ai-engine-base@2.117.0
  - @memberjunction/ai-core-plus@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/ai-vector-sync@2.117.0
  - @memberjunction/code-execution@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/communication-engine@2.117.0
  - @memberjunction/content-autotagging@2.117.0
  - @memberjunction/external-change-detection@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/storage@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/global@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/ai-engine-base@2.116.0
  - @memberjunction/ai-core-plus@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/ai-vector-sync@2.116.0
  - @memberjunction/code-execution@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/communication-engine@2.116.0
  - @memberjunction/content-autotagging@2.116.0
  - @memberjunction/external-change-detection@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/storage@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0

## 2.115.0

### Minor Changes

- c29e21b: migration
- 2e0fe8b: Migration

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
- Updated dependencies [2e0fe8b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/code-execution@2.115.0
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/ai-vector-sync@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/content-autotagging@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/external-change-detection@2.115.0
  - @memberjunction/communication-engine@2.115.0
  - @memberjunction/ai-engine-base@2.115.0
  - @memberjunction/ai-core-plus@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0
  - @memberjunction/storage@2.115.0

## 2.114.0

### Minor Changes

- 3e2fe1d: Migration

### Patch Changes

- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/ai-engine-base@2.114.0
  - @memberjunction/ai-core-plus@2.114.0
  - @memberjunction/aiengine@2.114.0
  - @memberjunction/ai-vector-sync@2.114.0
  - @memberjunction/code-execution@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/communication-engine@2.114.0
  - @memberjunction/content-autotagging@2.114.0
  - @memberjunction/external-change-detection@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/storage@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/ai-engine-base@2.113.2
  - @memberjunction/ai-core-plus@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/ai-vector-sync@2.113.2
  - @memberjunction/code-execution@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/communication-engine@2.113.2
  - @memberjunction/content-autotagging@2.113.2
  - @memberjunction/external-change-detection@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/storage@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/global@2.113.2

## 2.112.0

### Minor Changes

- 2ac2120: migration

### Patch Changes

- 621960a: Patch
- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [2ac2120]
- Updated dependencies [ed74bb8]
- Updated dependencies [2ac2120]
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/storage@2.112.0
  - @memberjunction/ai-core-plus@2.112.0
  - @memberjunction/external-change-detection@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/ai-vector-sync@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/content-autotagging@2.112.0
  - @memberjunction/ai-engine-base@2.112.0
  - @memberjunction/code-execution@2.112.0
  - @memberjunction/communication-engine@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0

## 2.110.1

### Patch Changes

- 47733e0: Remove broken Vega packages from dependencies and remove implementation of Create SVG Chart action.
  - @memberjunction/ai-agents@2.110.1
  - @memberjunction/ai-engine-base@2.110.1
  - @memberjunction/ai-core-plus@2.110.1
  - @memberjunction/aiengine@2.110.1
  - @memberjunction/ai-vector-sync@2.110.1
  - @memberjunction/code-execution@2.110.1
  - @memberjunction/actions@2.110.1
  - @memberjunction/communication-engine@2.110.1
  - @memberjunction/content-autotagging@2.110.1
  - @memberjunction/external-change-detection@2.110.1
  - @memberjunction/core@2.110.1
  - @memberjunction/core-entities@2.110.1
  - @memberjunction/core-entities-server@2.110.1
  - @memberjunction/global@2.110.1
  - @memberjunction/storage@2.110.1
  - @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Minor Changes

- c8b9aca: Migration

### Patch Changes

- 02d72ff: - Sort Zod schema entity field values by sequence in CodeGen for consistent ordering
  - Add unique constraints to QueryCategory and Query tables to prevent duplicates
  - Improve concurrent query creation handling in CreateQueryResolver
  - Fix metadata provider usage in entity server classes
  - Remove automatic error logging from SQLServerDataProvider
- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [93c00ac]
- Updated dependencies [8f1384a]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/core-entities-server@2.110.0
  - @memberjunction/ai-core-plus@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/communication-engine@2.110.0
  - @memberjunction/ai-engine-base@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/content-autotagging@2.110.0
  - @memberjunction/external-change-detection@2.110.0
  - @memberjunction/storage@2.110.0
  - @memberjunction/ai-vector-sync@2.110.0
  - @memberjunction/code-execution@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0

## 2.109.0

### Minor Changes

- a38989b: Migration

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e2a6338]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/ai-core-plus@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/ai-engine-base@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/communication-engine@2.109.0
  - @memberjunction/content-autotagging@2.109.0
  - @memberjunction/external-change-detection@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/storage@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/ai-vector-sync@2.109.0
  - @memberjunction/code-execution@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0

## 2.108.0

### Minor Changes

- 5d51137: Major enhancement to the Sage conversation manager agent adding semantic agent search using local embeddings, scheduling job actions, improved prompts, agent permission checking, and user plan confirmation workflow.
- 30ec87a: migration needed
- 4a7e34c: Migration
- c8983c6: migration
- 656d86c: Migration

### Patch Changes

- 687e2ae: UI Fixes for Conversation Artifacts and Refactoring of the Agent Embedding System
- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [d205a6c]
- Updated dependencies [656d86c]
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai-core-plus@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/ai-vector-sync@2.108.0
  - @memberjunction/content-autotagging@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-engine-base@2.108.0
  - @memberjunction/communication-engine@2.108.0
  - @memberjunction/external-change-detection@2.108.0
  - @memberjunction/storage@2.108.0
  - @memberjunction/code-execution@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0

## 2.107.0

### Minor Changes

- 0dd1d04: migration
- af67760: migration

### Patch Changes

- Updated dependencies [0dd1d04]
  - @memberjunction/storage@2.107.0
  - @memberjunction/ai-core-plus@2.107.0
  - @memberjunction/ai-vector-sync@2.107.0
  - @memberjunction/actions@2.107.0
  - @memberjunction/communication-engine@2.107.0
  - @memberjunction/content-autotagging@2.107.0
  - @memberjunction/external-change-detection@2.107.0
  - @memberjunction/core@2.107.0
  - @memberjunction/core-entities@2.107.0
  - @memberjunction/core-entities-server@2.107.0
  - @memberjunction/global@2.107.0
  - @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Patch Changes

- Updated dependencies [6f2cd0c]
  - @memberjunction/communication-engine@2.106.0
  - @memberjunction/ai-core-plus@2.106.0
  - @memberjunction/ai-vector-sync@2.106.0
  - @memberjunction/actions@2.106.0
  - @memberjunction/content-autotagging@2.106.0
  - @memberjunction/external-change-detection@2.106.0
  - @memberjunction/core@2.106.0
  - @memberjunction/core-entities@2.106.0
  - @memberjunction/core-entities-server@2.106.0
  - @memberjunction/global@2.106.0
  - @memberjunction/storage@2.106.0

## 2.105.0

### Patch Changes

- Updated dependencies [4807f35]
- Updated dependencies [9b67e0c]
  - @memberjunction/ai-core-plus@2.105.0
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai-vector-sync@2.105.0
  - @memberjunction/content-autotagging@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/communication-engine@2.105.0
  - @memberjunction/external-change-detection@2.105.0
  - @memberjunction/storage@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 8f2a4fa: Enhance Web Page Content action with comprehensive format support (resolves #1414)

  **New Format Support**:
  - JSON APIs, PDF, DOCX, XML, CSV, HTML, and images
  - Intelligent content type detection from headers and file extensions
  - New 'auto' mode for automatic format selection (default)

  **Improvements**:
  - Enhanced HTML to Markdown conversion (Turndown library)
  - Robust HTML parsing with JSDOM
  - Increased default MaxContentLength to 100,000 characters
  - Fix '[object Object]' display in Prompt Runner UI

- 3f71ef4: Add new storage actions and external API integrations
  - Add 13 individual file storage actions
  - Add Gamma API integration for AI-powered presentation generation
  - Add Perplexity Search action for AI-powered web search with
    citations
  - Add centralized configuration system for MJStorage drivers and
    Core Actions
  - Complete Box SDK v10 migration for BoxFileStorage driver
  - Fix Box storage driver API endpoint errors (405 Method Not
    Allowed)
  - Fix CLI action parameter passing bug

- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [3f71ef4]
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/ai-core-plus@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/storage@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai-vector-sync@2.104.0
  - @memberjunction/communication-engine@2.104.0
  - @memberjunction/content-autotagging@2.104.0
  - @memberjunction/external-change-detection@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/external-change-detection@2.103.0
  - @memberjunction/communication-engine@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/content-autotagging@2.103.0
  - @memberjunction/ai-vector-sync@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/ai-core-plus@2.103.0
  - @memberjunction/global@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/ai-core-plus@2.100.3
- @memberjunction/actions@2.100.3
- @memberjunction/communication-engine@2.100.3
- @memberjunction/content-autotagging@2.100.3
- @memberjunction/external-change-detection@2.100.3
- @memberjunction/core-entities-server@2.100.3
- @memberjunction/ai-vector-sync@2.100.3
- @memberjunction/core@2.100.3
- @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-core-plus@2.100.2
- @memberjunction/ai-vector-sync@2.100.2
- @memberjunction/actions@2.100.2
- @memberjunction/communication-engine@2.100.2
- @memberjunction/content-autotagging@2.100.2
- @memberjunction/external-change-detection@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/core-entities-server@2.100.2
- @memberjunction/global@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-core-plus@2.100.1
- @memberjunction/ai-vector-sync@2.100.1
- @memberjunction/actions@2.100.1
- @memberjunction/communication-engine@2.100.1
- @memberjunction/content-autotagging@2.100.1
- @memberjunction/external-change-detection@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/core-entities-server@2.100.1
- @memberjunction/global@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-core-plus@2.100.0
  - @memberjunction/ai-vector-sync@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/communication-engine@2.100.0
  - @memberjunction/content-autotagging@2.100.0
  - @memberjunction/external-change-detection@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ai-core-plus@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/communication-engine@2.99.0
  - @memberjunction/content-autotagging@2.99.0
  - @memberjunction/external-change-detection@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/ai-vector-sync@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-core-plus@2.98.0
- @memberjunction/ai-vector-sync@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/communication-engine@2.98.0
- @memberjunction/content-autotagging@2.98.0
- @memberjunction/external-change-detection@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/global@2.98.0

## 2.97.0

### Patch Changes

- @memberjunction/core-entities@2.97.0
- @memberjunction/communication-engine@2.97.0
- @memberjunction/ai-core-plus@2.97.0
- @memberjunction/actions@2.97.0
- @memberjunction/content-autotagging@2.97.0
- @memberjunction/external-change-detection@2.97.0
- @memberjunction/core-entities-server@2.97.0
- @memberjunction/ai-vector-sync@2.97.0
- @memberjunction/core@2.97.0
- @memberjunction/global@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-core-plus@2.96.0
  - @memberjunction/ai-vector-sync@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/communication-engine@2.96.0
  - @memberjunction/content-autotagging@2.96.0
  - @memberjunction/external-change-detection@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-core-plus@2.95.0
  - @memberjunction/ai-vector-sync@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/communication-engine@2.95.0
  - @memberjunction/content-autotagging@2.95.0
  - @memberjunction/external-change-detection@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/ai-core-plus@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/communication-engine@2.94.0
- @memberjunction/content-autotagging@2.94.0
- @memberjunction/external-change-detection@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/ai-vector-sync@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-core-plus@2.93.0
  - @memberjunction/ai-vector-sync@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/communication-engine@2.93.0
  - @memberjunction/content-autotagging@2.93.0
  - @memberjunction/external-change-detection@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/ai-core-plus@2.92.0
  - @memberjunction/ai-vector-sync@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/communication-engine@2.92.0
  - @memberjunction/content-autotagging@2.92.0
  - @memberjunction/external-change-detection@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/ai-core-plus@2.91.0
  - @memberjunction/ai-vector-sync@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/communication-engine@2.91.0
  - @memberjunction/content-autotagging@2.91.0
  - @memberjunction/external-change-detection@2.91.0
  - @memberjunction/global@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/core-entities-server@2.90.0
  - @memberjunction/ai-vector-sync@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/content-autotagging@2.90.0
  - @memberjunction/ai-core-plus@2.90.0
  - @memberjunction/communication-engine@2.90.0
  - @memberjunction/external-change-detection@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
  - @memberjunction/ai-core-plus@2.89.0
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/communication-engine@2.89.0
  - @memberjunction/content-autotagging@2.89.0
  - @memberjunction/external-change-detection@2.89.0
  - @memberjunction/ai-vector-sync@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [df4031f]
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/external-change-detection@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/ai-core-plus@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/communication-engine@2.88.0
  - @memberjunction/content-autotagging@2.88.0
  - @memberjunction/ai-vector-sync@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-core-plus@2.87.0
  - @memberjunction/ai-vector-sync@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/communication-engine@2.87.0
  - @memberjunction/content-autotagging@2.87.0
  - @memberjunction/external-change-detection@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/ai-core-plus@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/communication-engine@2.86.0
  - @memberjunction/content-autotagging@2.86.0
  - @memberjunction/external-change-detection@2.86.0
  - @memberjunction/ai-vector-sync@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [747455a]
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/ai-core-plus@2.85.0
  - @memberjunction/ai-vector-sync@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/content-autotagging@2.85.0
  - @memberjunction/communication-engine@2.85.0
  - @memberjunction/external-change-detection@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [0b9d691]
  - @memberjunction/core@2.84.0
  - @memberjunction/ai-vector-sync@2.84.0
  - @memberjunction/ai-core-plus@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/communication-engine@2.84.0
  - @memberjunction/content-autotagging@2.84.0
  - @memberjunction/external-change-detection@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
  - @memberjunction/core@2.83.0
  - @memberjunction/ai-core-plus@2.83.0
  - @memberjunction/ai-vector-sync@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/communication-engine@2.83.0
  - @memberjunction/content-autotagging@2.83.0
  - @memberjunction/external-change-detection@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-core-plus@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/communication-engine@2.82.0
  - @memberjunction/content-autotagging@2.82.0
  - @memberjunction/external-change-detection@2.82.0
  - @memberjunction/ai-vector-sync@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Patch Changes

- 42a6954: Add User Onboarding Flow Agent with role assignment improvements
  - Add support for Flow Agent Type to execute flow-specific prompts
    instead of system prompts
  - Fix Flow Agent payload persistence across workflow steps
  - Create assign-user-roles action to support multiple role assignments
  - Update validate-email-unique action with better error handling
  - Enable proper role mapping from user input to database role names

  This enables deterministic workflow execution for user onboarding with
  dynamic role assignment.

- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/ai-core-plus@2.81.0
  - @memberjunction/ai-vector-sync@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/communication-engine@2.81.0
  - @memberjunction/content-autotagging@2.81.0
  - @memberjunction/external-change-detection@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-core-plus@2.80.1
- @memberjunction/ai-vector-sync@2.80.1
- @memberjunction/actions@2.80.1
- @memberjunction/communication-engine@2.80.1
- @memberjunction/content-autotagging@2.80.1
- @memberjunction/external-change-detection@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/core-entities-server@2.80.1
- @memberjunction/global@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/ai-core-plus@2.80.0
  - @memberjunction/ai-vector-sync@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/communication-engine@2.80.0
  - @memberjunction/content-autotagging@2.80.0
  - @memberjunction/external-change-detection@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [bad1a60]
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai-core-plus@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/communication-engine@2.79.0
  - @memberjunction/content-autotagging@2.79.0
  - @memberjunction/external-change-detection@2.79.0
  - @memberjunction/ai-vector-sync@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [06088e5]
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ai-core-plus@2.78.0
  - @memberjunction/ai-vector-sync@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/content-autotagging@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/communication-engine@2.78.0
  - @memberjunction/external-change-detection@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Patch Changes

- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/core@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/external-change-detection@2.77.0
  - @memberjunction/core-entities-server@2.77.0
  - @memberjunction/ai-core-plus@2.77.0
  - @memberjunction/ai-vector-sync@2.77.0
  - @memberjunction/actions@2.77.0
  - @memberjunction/communication-engine@2.77.0
  - @memberjunction/content-autotagging@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- Updated dependencies [4b27b3c]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core-entities-server@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/ai-core-plus@2.76.0
  - @memberjunction/actions@2.76.0
  - @memberjunction/communication-engine@2.76.0
  - @memberjunction/content-autotagging@2.76.0
  - @memberjunction/external-change-detection@2.76.0
  - @memberjunction/ai-vector-sync@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Patch Changes

- @memberjunction/actions@2.75.0
- @memberjunction/core-entities-server@2.75.0
- @memberjunction/external-change-detection@2.75.0
- @memberjunction/ai-core-plus@2.75.0
- @memberjunction/ai-vector-sync@2.75.0
- @memberjunction/communication-engine@2.75.0
- @memberjunction/content-autotagging@2.75.0
- @memberjunction/core@2.75.0
- @memberjunction/core-entities@2.75.0
- @memberjunction/global@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core-entities-server@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/ai-core-plus@2.74.0
  - @memberjunction/actions@2.74.0
  - @memberjunction/communication-engine@2.74.0
  - @memberjunction/content-autotagging@2.74.0
  - @memberjunction/external-change-detection@2.74.0
  - @memberjunction/ai-vector-sync@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- Updated dependencies [e99336f]
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai-vector-sync@2.73.0
  - @memberjunction/actions@2.73.0
  - @memberjunction/content-autotagging@2.73.0
  - @memberjunction/core-entities-server@2.73.0
  - @memberjunction/ai-core-plus@2.73.0
  - @memberjunction/communication-engine@2.73.0
  - @memberjunction/external-change-detection@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Patch Changes

- Updated dependencies [636b6ee]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ai-core-plus@2.72.0
  - @memberjunction/actions@2.72.0
  - @memberjunction/communication-engine@2.72.0
  - @memberjunction/content-autotagging@2.72.0
  - @memberjunction/external-change-detection@2.72.0
  - @memberjunction/core-entities-server@2.72.0
  - @memberjunction/ai-vector-sync@2.72.0
  - @memberjunction/core@2.72.0
  - @memberjunction/global@2.72.0

## 2.71.0

### Patch Changes

- 5a127bb: Remove status badge dots
- Updated dependencies [c5a409c]
- Updated dependencies [5a127bb]
  - @memberjunction/global@2.71.0
  - @memberjunction/ai-core-plus@2.71.0
  - @memberjunction/ai-vector-sync@2.71.0
  - @memberjunction/actions@2.71.0
  - @memberjunction/communication-engine@2.71.0
  - @memberjunction/content-autotagging@2.71.0
  - @memberjunction/external-change-detection@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/core-entities-server@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai-core-plus@2.70.0
  - @memberjunction/ai-vector-sync@2.70.0
  - @memberjunction/actions@2.70.0
  - @memberjunction/communication-engine@2.70.0
  - @memberjunction/content-autotagging@2.70.0
  - @memberjunction/external-change-detection@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/core-entities-server@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ai-core-plus@2.69.1
  - @memberjunction/ai-vector-sync@2.69.1
  - @memberjunction/actions@2.69.1
  - @memberjunction/communication-engine@2.69.1
  - @memberjunction/content-autotagging@2.69.1
  - @memberjunction/external-change-detection@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/core-entities-server@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/actions@2.69.0
  - @memberjunction/core-entities-server@2.69.0
  - @memberjunction/ai-core-plus@2.69.0
  - @memberjunction/ai-vector-sync@2.69.0
  - @memberjunction/communication-engine@2.69.0
  - @memberjunction/content-autotagging@2.69.0
  - @memberjunction/external-change-detection@2.69.0
  - @memberjunction/core-entities@2.69.0

## 2.68.0

### Patch Changes

- Updated dependencies [b10b7e6]
- Updated dependencies [0f38a61]
  - @memberjunction/core@2.68.0
  - @memberjunction/core-entities-server@2.68.0
  - @memberjunction/external-change-detection@2.68.0
  - @memberjunction/actions@2.68.0
  - @memberjunction/ai-core-plus@2.68.0
  - @memberjunction/ai-vector-sync@2.68.0
  - @memberjunction/communication-engine@2.68.0
  - @memberjunction/content-autotagging@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- @memberjunction/external-change-detection@2.67.0
- @memberjunction/core-entities-server@2.67.0
- @memberjunction/ai-core-plus@2.67.0
- @memberjunction/ai-vector-sync@2.67.0
- @memberjunction/actions@2.67.0
- @memberjunction/communication-engine@2.67.0
- @memberjunction/content-autotagging@2.67.0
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
  - @memberjunction/ai-core-plus@2.66.0
  - @memberjunction/ai-vector-sync@2.66.0
  - @memberjunction/content-autotagging@2.66.0
  - @memberjunction/external-change-detection@2.66.0
  - @memberjunction/communication-engine@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/global@2.66.0

## 2.65.0

### Patch Changes

- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai-core-plus@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/ai-vector-sync@2.65.0
  - @memberjunction/actions@2.65.0
  - @memberjunction/content-autotagging@2.65.0
  - @memberjunction/communication-engine@2.65.0
  - @memberjunction/external-change-detection@2.65.0
  - @memberjunction/core@2.65.0

## 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/ai-core-plus@2.64.0
  - @memberjunction/actions@2.64.0
  - @memberjunction/communication-engine@2.64.0
  - @memberjunction/content-autotagging@2.64.0
  - @memberjunction/external-change-detection@2.64.0
  - @memberjunction/ai-vector-sync@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai-core-plus@2.63.1
  - @memberjunction/ai-vector-sync@2.63.1
  - @memberjunction/actions@2.63.1
  - @memberjunction/communication-engine@2.63.1
  - @memberjunction/content-autotagging@2.63.1
  - @memberjunction/external-change-detection@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1

## 2.63.0

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/ai-core-plus@2.63.0
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/actions@2.63.0
  - @memberjunction/communication-engine@2.63.0
  - @memberjunction/content-autotagging@2.63.0
  - @memberjunction/external-change-detection@2.63.0
  - @memberjunction/ai-vector-sync@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [c995603]
  - @memberjunction/ai-core-plus@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/actions@2.62.0
  - @memberjunction/ai-vector-sync@2.62.0
  - @memberjunction/content-autotagging@2.62.0
  - @memberjunction/communication-engine@2.62.0
  - @memberjunction/external-change-detection@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/ai-core-plus@2.61.0
  - @memberjunction/actions@2.61.0
  - @memberjunction/ai-vector-sync@2.61.0
  - @memberjunction/content-autotagging@2.61.0
  - @memberjunction/external-change-detection@2.61.0
  - @memberjunction/communication-engine@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/global@2.61.0

## 2.60.0

### Patch Changes

- Updated dependencies [bb46c63]
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/ai-core-plus@2.60.0
  - @memberjunction/core@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/actions@2.60.0
  - @memberjunction/ai-vector-sync@2.60.0
  - @memberjunction/communication-engine@2.60.0
  - @memberjunction/content-autotagging@2.60.0
  - @memberjunction/external-change-detection@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- @memberjunction/ai-core-plus@2.59.0
- @memberjunction/ai-vector-sync@2.59.0
- @memberjunction/actions@2.59.0
- @memberjunction/communication-engine@2.59.0
- @memberjunction/content-autotagging@2.59.0
- @memberjunction/external-change-detection@2.59.0
- @memberjunction/core@2.59.0
- @memberjunction/core-entities@2.59.0
- @memberjunction/global@2.59.0

## 2.58.0

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/ai-core-plus@2.58.0
  - @memberjunction/ai-vector-sync@2.58.0
  - @memberjunction/actions@2.58.0
  - @memberjunction/communication-engine@2.58.0
  - @memberjunction/content-autotagging@2.58.0
  - @memberjunction/external-change-detection@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/ai-vector-sync@2.57.0
  - @memberjunction/actions@2.57.0
  - @memberjunction/communication-engine@2.57.0
  - @memberjunction/content-autotagging@2.57.0
  - @memberjunction/external-change-detection@2.57.0

## 2.56.0

### Minor Changes

- bf24cae: Various

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/actions@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/communication-engine@2.56.0
  - @memberjunction/content-autotagging@2.56.0
  - @memberjunction/external-change-detection@2.56.0
  - @memberjunction/ai-vector-sync@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- f672320: web search rate limiter
- Updated dependencies [659f892]
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/ai-vector-sync@2.55.0
  - @memberjunction/actions@2.55.0
  - @memberjunction/content-autotagging@2.55.0
  - @memberjunction/external-change-detection@2.55.0
  - @memberjunction/communication-engine@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
  - @memberjunction/core@2.54.0
  - @memberjunction/ai-vector-sync@2.54.0
  - @memberjunction/actions@2.54.0
  - @memberjunction/communication-engine@2.54.0
  - @memberjunction/content-autotagging@2.54.0
  - @memberjunction/external-change-detection@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Minor Changes

- bddc4ea: LoadFromData() changed to async, various other changes
- 390f587: various

### Patch Changes

- Updated dependencies [bddc4ea]
- Updated dependencies [390f587]
- Updated dependencies [b5560c0]
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/actions@2.53.0
  - @memberjunction/ai-vector-sync@2.53.0
  - @memberjunction/communication-engine@2.53.0
  - @memberjunction/content-autotagging@2.53.0
  - @memberjunction/external-change-detection@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
- Updated dependencies [760e844]
  - @memberjunction/ai-vector-sync@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/actions@2.52.0
  - @memberjunction/content-autotagging@2.52.0
  - @memberjunction/communication-engine@2.52.0
  - @memberjunction/external-change-detection@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Minor Changes

- 7a9b88e: AI Improvements
- 53f8167: AI Agent Infra - bump to 2.51.0
- 0ddb438: various

### Patch Changes

- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
- Updated dependencies [0ddb438]
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/actions@2.51.0
  - @memberjunction/ai-vector-sync@2.51.0
  - @memberjunction/content-autotagging@2.51.0
  - @memberjunction/communication-engine@2.51.0
  - @memberjunction/external-change-detection@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.50.0
- @memberjunction/actions@2.50.0
- @memberjunction/communication-engine@2.50.0
- @memberjunction/content-autotagging@2.50.0
- @memberjunction/external-change-detection@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/global@2.50.0

## 2.49.0

### Minor Changes

- b5d9fbd: Actions system improvements/metadata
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
  - @memberjunction/actions@2.49.0
  - @memberjunction/ai-vector-sync@2.49.0
  - @memberjunction/communication-engine@2.49.0
  - @memberjunction/content-autotagging@2.49.0
  - @memberjunction/external-change-detection@2.49.0

## 2.48.0

### Patch Changes

- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
  - @memberjunction/core@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/ai-vector-sync@2.48.0
  - @memberjunction/actions@2.48.0
  - @memberjunction/communication-engine@2.48.0
  - @memberjunction/content-autotagging@2.48.0
  - @memberjunction/external-change-detection@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- @memberjunction/external-change-detection@2.47.0
- @memberjunction/ai-vector-sync@2.47.0
- @memberjunction/actions@2.47.0
- @memberjunction/content-autotagging@2.47.0
- @memberjunction/communication-engine@2.47.0
- @memberjunction/core@2.47.0
- @memberjunction/core-entities@2.47.0
- @memberjunction/global@2.47.0

## 2.46.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.46.0
- @memberjunction/actions@2.46.0
- @memberjunction/communication-engine@2.46.0
- @memberjunction/content-autotagging@2.46.0
- @memberjunction/external-change-detection@2.46.0
- @memberjunction/core@2.46.0
- @memberjunction/core-entities@2.46.0
- @memberjunction/global@2.46.0

## 2.45.0

### Patch Changes

- Updated dependencies [556ee8d]
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ai-vector-sync@2.45.0
  - @memberjunction/actions@2.45.0
  - @memberjunction/content-autotagging@2.45.0
  - @memberjunction/communication-engine@2.45.0
  - @memberjunction/external-change-detection@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Patch Changes

- fbc30dc: Documentation
- Updated dependencies [fbc30dc]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/ai-vector-sync@2.44.0
  - @memberjunction/actions@2.44.0
  - @memberjunction/content-autotagging@2.44.0
  - @memberjunction/communication-engine@2.44.0
  - @memberjunction/external-change-detection@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/ai-vector-sync@2.43.0
  - @memberjunction/actions@2.43.0
  - @memberjunction/communication-engine@2.43.0
  - @memberjunction/content-autotagging@2.43.0
  - @memberjunction/external-change-detection@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.42.1
- @memberjunction/actions@2.42.1
- @memberjunction/communication-engine@2.42.1
- @memberjunction/content-autotagging@2.42.1
- @memberjunction/external-change-detection@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/global@2.42.1

## 2.42.0

### Patch Changes

- @memberjunction/external-change-detection@2.42.0
- @memberjunction/ai-vector-sync@2.42.0
- @memberjunction/actions@2.42.0
- @memberjunction/content-autotagging@2.42.0
- @memberjunction/communication-engine@2.42.0
- @memberjunction/core@2.42.0
- @memberjunction/core-entities@2.42.0
- @memberjunction/global@2.42.0

## 2.41.0

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/ai-vector-sync@2.41.0
  - @memberjunction/actions@2.41.0
  - @memberjunction/communication-engine@2.41.0
  - @memberjunction/content-autotagging@2.41.0
  - @memberjunction/external-change-detection@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.40.0
- @memberjunction/actions@2.40.0
- @memberjunction/content-autotagging@2.40.0
- @memberjunction/communication-engine@2.40.0
- @memberjunction/external-change-detection@2.40.0
- @memberjunction/core@2.40.0
- @memberjunction/core-entities@2.40.0
- @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies [c9ccc36]
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ai-vector-sync@2.39.0
  - @memberjunction/actions@2.39.0
  - @memberjunction/content-autotagging@2.39.0
  - @memberjunction/communication-engine@2.39.0
  - @memberjunction/external-change-detection@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/actions@2.38.0
  - @memberjunction/communication-engine@2.38.0
  - @memberjunction/content-autotagging@2.38.0
  - @memberjunction/external-change-detection@2.38.0
  - @memberjunction/ai-vector-sync@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.37.1
- @memberjunction/actions@2.37.1
- @memberjunction/communication-engine@2.37.1
- @memberjunction/content-autotagging@2.37.1
- @memberjunction/external-change-detection@2.37.1
- @memberjunction/core@2.37.1
- @memberjunction/core-entities@2.37.1
- @memberjunction/global@2.37.1

## 2.37.0

### Patch Changes

- Updated dependencies [1418b71]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/actions@2.37.0
  - @memberjunction/communication-engine@2.37.0
  - @memberjunction/content-autotagging@2.37.0
  - @memberjunction/external-change-detection@2.37.0
  - @memberjunction/ai-vector-sync@2.37.0
  - @memberjunction/core@2.37.0
  - @memberjunction/global@2.37.0

## 2.36.1

### Patch Changes

- Updated dependencies [9d709e2]
- Updated dependencies [b45b336]
  - @memberjunction/core@2.36.1
  - @memberjunction/ai-vector-sync@2.36.1
  - @memberjunction/actions@2.36.1
  - @memberjunction/content-autotagging@2.36.1
  - @memberjunction/communication-engine@2.36.1
  - @memberjunction/external-change-detection@2.36.1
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
  - @memberjunction/external-change-detection@2.36.0
  - @memberjunction/communication-engine@2.36.0
  - @memberjunction/content-autotagging@2.36.0
  - @memberjunction/ai-vector-sync@2.36.0
  - @memberjunction/actions@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/ai-vector-sync@2.35.1
  - @memberjunction/actions@2.35.1
  - @memberjunction/communication-engine@2.35.1
  - @memberjunction/content-autotagging@2.35.1
  - @memberjunction/external-change-detection@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.35.0
- @memberjunction/external-change-detection@2.35.0
- @memberjunction/actions@2.35.0
- @memberjunction/communication-engine@2.35.0
- @memberjunction/content-autotagging@2.35.0
- @memberjunction/core@2.35.0
- @memberjunction/core-entities@2.35.0
- @memberjunction/global@2.35.0

## 2.34.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.34.2
- @memberjunction/actions@2.34.2
- @memberjunction/communication-engine@2.34.2
- @memberjunction/content-autotagging@2.34.2
- @memberjunction/external-change-detection@2.34.2
- @memberjunction/core@2.34.2
- @memberjunction/core-entities@2.34.2
- @memberjunction/global@2.34.2

## 2.34.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.34.1
- @memberjunction/actions@2.34.1
- @memberjunction/communication-engine@2.34.1
- @memberjunction/content-autotagging@2.34.1
- @memberjunction/external-change-detection@2.34.1
- @memberjunction/core@2.34.1
- @memberjunction/core-entities@2.34.1
- @memberjunction/global@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [785f06a]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/actions@2.34.0
  - @memberjunction/communication-engine@2.34.0
  - @memberjunction/content-autotagging@2.34.0
  - @memberjunction/external-change-detection@2.34.0
  - @memberjunction/ai-vector-sync@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- Updated dependencies [efafd0e]
  - @memberjunction/ai-vector-sync@2.33.0
  - @memberjunction/external-change-detection@2.33.0
  - @memberjunction/communication-engine@2.33.0
  - @memberjunction/actions@2.33.0
  - @memberjunction/content-autotagging@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/global@2.33.0

## 2.32.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.2
- @memberjunction/actions@2.32.2
- @memberjunction/communication-engine@2.32.2
- @memberjunction/content-autotagging@2.32.2
- @memberjunction/external-change-detection@2.32.2
- @memberjunction/core@2.32.2
- @memberjunction/core-entities@2.32.2
- @memberjunction/global@2.32.2

## 2.32.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.1
- @memberjunction/actions@2.32.1
- @memberjunction/communication-engine@2.32.1
- @memberjunction/content-autotagging@2.32.1
- @memberjunction/external-change-detection@2.32.1
- @memberjunction/core@2.32.1
- @memberjunction/core-entities@2.32.1
- @memberjunction/global@2.32.1

## 2.32.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.32.0
- @memberjunction/actions@2.32.0
- @memberjunction/communication-engine@2.32.0
- @memberjunction/content-autotagging@2.32.0
- @memberjunction/external-change-detection@2.32.0
- @memberjunction/core@2.32.0
- @memberjunction/core-entities@2.32.0
- @memberjunction/global@2.32.0

## 2.31.0

### Patch Changes

- @memberjunction/ai-vector-sync@2.31.0
- @memberjunction/actions@2.31.0
- @memberjunction/content-autotagging@2.31.0
- @memberjunction/communication-engine@2.31.0
- @memberjunction/external-change-detection@2.31.0
- @memberjunction/core@2.31.0
- @memberjunction/core-entities@2.31.0
- @memberjunction/global@2.31.0

## 2.30.0

### Patch Changes

- 63dc5a9: Action Engine Server Changes
- Updated dependencies [8f71da0]
- Updated dependencies [a3ab749]
- Updated dependencies [63dc5a9]
  - @memberjunction/actions@2.30.0
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/ai-vector-sync@2.30.0
  - @memberjunction/communication-engine@2.30.0
  - @memberjunction/content-autotagging@2.30.0
  - @memberjunction/external-change-detection@2.30.0
  - @memberjunction/core@2.30.0

## 2.29.2

### Patch Changes

- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/ai-vector-sync@2.29.2
  - @memberjunction/actions@2.29.2
  - @memberjunction/communication-engine@2.29.2
  - @memberjunction/content-autotagging@2.29.2
  - @memberjunction/external-change-detection@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
  - @memberjunction/core@2.28.0
  - @memberjunction/ai-vector-sync@2.28.0
  - @memberjunction/actions@2.28.0
  - @memberjunction/communication-engine@2.28.0
  - @memberjunction/content-autotagging@2.28.0
  - @memberjunction/external-change-detection@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.27.1
- @memberjunction/actions@2.27.1
- @memberjunction/communication-engine@2.27.1
- @memberjunction/content-autotagging@2.27.1
- @memberjunction/external-change-detection@2.27.1
- @memberjunction/core@2.27.1
- @memberjunction/core-entities@2.27.1
- @memberjunction/global@2.27.1

## 2.27.0

### Patch Changes

- Updated dependencies [54ab868]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/ai-vector-sync@2.27.0
  - @memberjunction/actions@2.27.0
  - @memberjunction/communication-engine@2.27.0
  - @memberjunction/content-autotagging@2.27.0
  - @memberjunction/external-change-detection@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.26.1
- @memberjunction/actions@2.26.1
- @memberjunction/communication-engine@2.26.1
- @memberjunction/content-autotagging@2.26.1
- @memberjunction/external-change-detection@2.26.1
- @memberjunction/core@2.26.1
- @memberjunction/core-entities@2.26.1
- @memberjunction/global@2.26.1

## 2.26.0

### Patch Changes

- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/ai-vector-sync@2.26.0
  - @memberjunction/actions@2.26.0
  - @memberjunction/communication-engine@2.26.0
  - @memberjunction/content-autotagging@2.26.0
  - @memberjunction/external-change-detection@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [86e6d3b]
  - @memberjunction/core@2.25.0
  - @memberjunction/external-change-detection@2.25.0
  - @memberjunction/ai-vector-sync@2.25.0
  - @memberjunction/actions@2.25.0
  - @memberjunction/communication-engine@2.25.0
  - @memberjunction/content-autotagging@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.24.1
- @memberjunction/actions@2.24.1
- @memberjunction/communication-engine@2.24.1
- @memberjunction/content-autotagging@2.24.1
- @memberjunction/external-change-detection@2.24.1
- @memberjunction/core@2.24.1
- @memberjunction/core-entities@2.24.1
- @memberjunction/global@2.24.1

## 2.24.0

### Patch Changes

- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/ai-vector-sync@2.24.0
  - @memberjunction/actions@2.24.0
  - @memberjunction/communication-engine@2.24.0
  - @memberjunction/content-autotagging@2.24.0
  - @memberjunction/external-change-detection@2.24.0
  - @memberjunction/core@2.24.0

## 2.23.2

### Patch Changes

- @memberjunction/ai-vector-sync@2.23.2
- @memberjunction/actions@2.23.2
- @memberjunction/communication-engine@2.23.2
- @memberjunction/content-autotagging@2.23.2
- @memberjunction/external-change-detection@2.23.2
- @memberjunction/core@2.23.2
- @memberjunction/core-entities@2.23.2
- @memberjunction/global@2.23.2

## 2.23.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.23.1
- @memberjunction/actions@2.23.1
- @memberjunction/communication-engine@2.23.1
- @memberjunction/content-autotagging@2.23.1
- @memberjunction/external-change-detection@2.23.1
- @memberjunction/core@2.23.1
- @memberjunction/core-entities@2.23.1
- @memberjunction/global@2.23.1

## 2.23.0

### Patch Changes

- Updated dependencies [38b7507]
  - @memberjunction/global@2.23.0
  - @memberjunction/external-change-detection@2.23.0
  - @memberjunction/ai-vector-sync@2.23.0
  - @memberjunction/actions@2.23.0
  - @memberjunction/communication-engine@2.23.0
  - @memberjunction/content-autotagging@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/ai-vector-sync@2.22.2
  - @memberjunction/actions@2.22.2
  - @memberjunction/communication-engine@2.22.2
  - @memberjunction/content-autotagging@2.22.2
  - @memberjunction/external-change-detection@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- @memberjunction/ai-vector-sync@2.22.1
- @memberjunction/actions@2.22.1
- @memberjunction/communication-engine@2.22.1
- @memberjunction/content-autotagging@2.22.1
- @memberjunction/external-change-detection@2.22.1
- @memberjunction/core@2.22.1
- @memberjunction/core-entities@2.22.1
- @memberjunction/global@2.22.1

## 2.22.0

### Patch Changes

- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/ai-vector-sync@2.22.0
  - @memberjunction/actions@2.22.0
  - @memberjunction/communication-engine@2.22.0
  - @memberjunction/content-autotagging@2.22.0
  - @memberjunction/external-change-detection@2.22.0
  - @memberjunction/core-entities@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/actions to v2.21.0
- Bump @memberjunction/communication-engine to v2.21.0
- Bump @memberjunction/external-change-detection to v2.21.0
- Bump @memberjunction/ai-vector-sync to v2.21.0
- Bump @memberjunction/content-autotagging to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:27 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/actions to v2.20.3
- Bump @memberjunction/communication-engine to v2.20.3
- Bump @memberjunction/external-change-detection to v2.20.3
- Bump @memberjunction/ai-vector-sync to v2.20.3
- Bump @memberjunction/content-autotagging to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/actions to v2.20.2
- Bump @memberjunction/communication-engine to v2.20.2
- Bump @memberjunction/external-change-detection to v2.20.2
- Bump @memberjunction/ai-vector-sync to v2.20.2
- Bump @memberjunction/content-autotagging to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/actions to v2.20.1
- Bump @memberjunction/communication-engine to v2.20.1
- Bump @memberjunction/external-change-detection to v2.20.1
- Bump @memberjunction/ai-vector-sync to v2.20.1
- Bump @memberjunction/content-autotagging to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:04 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/actions to v2.20.0
- Bump @memberjunction/communication-engine to v2.20.0
- Bump @memberjunction/external-change-detection to v2.20.0
- Bump @memberjunction/ai-vector-sync to v2.20.0
- Bump @memberjunction/content-autotagging to v2.20.0

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/actions to v2.19.5
- Bump @memberjunction/communication-engine to v2.19.5
- Bump @memberjunction/external-change-detection to v2.19.5
- Bump @memberjunction/ai-vector-sync to v2.19.5
- Bump @memberjunction/content-autotagging to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/actions to v2.19.4
- Bump @memberjunction/communication-engine to v2.19.4
- Bump @memberjunction/external-change-detection to v2.19.4
- Bump @memberjunction/ai-vector-sync to v2.19.4
- Bump @memberjunction/content-autotagging to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/actions to v2.19.3
- Bump @memberjunction/communication-engine to v2.19.3
- Bump @memberjunction/external-change-detection to v2.19.3
- Bump @memberjunction/ai-vector-sync to v2.19.3
- Bump @memberjunction/content-autotagging to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/actions to v2.19.2
- Bump @memberjunction/communication-engine to v2.19.2
- Bump @memberjunction/external-change-detection to v2.19.2
- Bump @memberjunction/ai-vector-sync to v2.19.2
- Bump @memberjunction/content-autotagging to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/actions to v2.19.1
- Bump @memberjunction/communication-engine to v2.19.1
- Bump @memberjunction/external-change-detection to v2.19.1
- Bump @memberjunction/ai-vector-sync to v2.19.1
- Bump @memberjunction/content-autotagging to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:48 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/actions to v2.19.0
- Bump @memberjunction/communication-engine to v2.19.0
- Bump @memberjunction/external-change-detection to v2.19.0
- Bump @memberjunction/ai-vector-sync to v2.19.0
- Bump @memberjunction/content-autotagging to v2.19.0

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/actions to v2.18.3
- Bump @memberjunction/communication-engine to v2.18.3
- Bump @memberjunction/external-change-detection to v2.18.3
- Bump @memberjunction/ai-vector-sync to v2.18.3
- Bump @memberjunction/content-autotagging to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/actions to v2.18.2
- Bump @memberjunction/communication-engine to v2.18.2
- Bump @memberjunction/external-change-detection to v2.18.2
- Bump @memberjunction/ai-vector-sync to v2.18.2
- Bump @memberjunction/content-autotagging to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/actions to v2.18.1
- Bump @memberjunction/communication-engine to v2.18.1
- Bump @memberjunction/external-change-detection to v2.18.1
- Bump @memberjunction/ai-vector-sync to v2.18.1
- Bump @memberjunction/content-autotagging to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/actions to v2.18.0
- Bump @memberjunction/communication-engine to v2.18.0
- Bump @memberjunction/external-change-detection to v2.18.0
- Bump @memberjunction/ai-vector-sync to v2.18.0
- Bump @memberjunction/content-autotagging to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:08 GMT

### Minor changes

- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/actions to v2.17.0
- Bump @memberjunction/communication-engine to v2.17.0
- Bump @memberjunction/external-change-detection to v2.17.0
- Bump @memberjunction/ai-vector-sync to v2.17.0
- Bump @memberjunction/content-autotagging to v2.17.0

## 2.16.1

Tue, 14 Jan 2025 14:12:27 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/actions to v2.16.1
- Bump @memberjunction/communication-engine to v2.16.1
- Bump @memberjunction/external-change-detection to v2.16.1
- Bump @memberjunction/ai-vector-sync to v2.16.1
- Bump @memberjunction/content-autotagging to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/actions to v2.16.0
- Bump @memberjunction/communication-engine to v2.16.0
- Bump @memberjunction/external-change-detection to v2.16.0
- Bump @memberjunction/ai-vector-sync to v2.16.0
- Bump @memberjunction/content-autotagging to v2.16.0

## 2.15.2

Mon, 13 Jan 2025 18:14:28 GMT

### Patches

- Bump patch version (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/actions to v2.15.2
- Bump @memberjunction/communication-engine to v2.15.2
- Bump @memberjunction/external-change-detection to v2.15.2
- Bump @memberjunction/ai-vector-sync to v2.15.2
- Bump @memberjunction/content-autotagging to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/actions to v2.14.0
- Bump @memberjunction/communication-engine to v2.14.0
- Bump @memberjunction/external-change-detection to v2.14.0
- Bump @memberjunction/ai-vector-sync to v2.14.0
- Bump @memberjunction/content-autotagging to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/actions to v2.13.4
- Bump @memberjunction/communication-engine to v2.13.4
- Bump @memberjunction/external-change-detection to v2.13.4
- Bump @memberjunction/ai-vector-sync to v2.13.4
- Bump @memberjunction/content-autotagging to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/actions to v2.13.3
- Bump @memberjunction/communication-engine to v2.13.3
- Bump @memberjunction/external-change-detection to v2.13.3
- Bump @memberjunction/ai-vector-sync to v2.13.3
- Bump @memberjunction/content-autotagging to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/actions to v2.13.2
- Bump @memberjunction/communication-engine to v2.13.2
- Bump @memberjunction/external-change-detection to v2.13.2
- Bump @memberjunction/ai-vector-sync to v2.13.2
- Bump @memberjunction/content-autotagging to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/actions to v2.13.1
- Bump @memberjunction/communication-engine to v2.13.1
- Bump @memberjunction/external-change-detection to v2.13.1
- Bump @memberjunction/ai-vector-sync to v2.13.1
- Bump @memberjunction/content-autotagging to v2.13.1

## 2.13.0

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/actions to v2.13.0
- Bump @memberjunction/communication-engine to v2.13.0
- Bump @memberjunction/external-change-detection to v2.13.0
- Bump @memberjunction/ai-vector-sync to v2.13.0
- Bump @memberjunction/content-autotagging to v2.13.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/actions to v2.12.0
- Bump @memberjunction/communication-engine to v2.12.0
- Bump @memberjunction/external-change-detection to v2.12.0
- Bump @memberjunction/ai-vector-sync to v2.12.0
- Bump @memberjunction/content-autotagging to v2.12.0

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/actions to v2.11.0
- Bump @memberjunction/communication-engine to v2.11.0
- Bump @memberjunction/external-change-detection to v2.11.0
- Bump @memberjunction/ai-vector-sync to v2.11.0
- Bump @memberjunction/content-autotagging to v2.11.0

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/actions to v2.10.0
- Bump @memberjunction/communication-engine to v2.10.0
- Bump @memberjunction/external-change-detection to v2.10.0
- Bump @memberjunction/ai-vector-sync to v2.10.0
- Bump @memberjunction/content-autotagging to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/actions to v2.9.0
- Bump @memberjunction/communication-engine to v2.9.0
- Bump @memberjunction/external-change-detection to v2.9.0
- Bump @memberjunction/ai-vector-sync to v2.9.0
- Bump @memberjunction/content-autotagging to v2.9.0

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/actions to v2.8.0
- Bump @memberjunction/communication-engine to v2.8.0
- Bump @memberjunction/external-change-detection to v2.8.0
- Bump @memberjunction/ai-vector-sync to v2.8.0
- Bump @memberjunction/content-autotagging to v2.8.0

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/actions to v2.7.1
- Bump @memberjunction/communication-engine to v2.7.1
- Bump @memberjunction/external-change-detection to v2.7.1
- Bump @memberjunction/ai-vector-sync to v2.7.1
- Bump @memberjunction/content-autotagging to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/actions to v2.7.0
- Bump @memberjunction/communication-engine to v2.7.0
- Bump @memberjunction/external-change-detection to v2.7.0
- Bump @memberjunction/ai-vector-sync to v2.7.0
- Bump @memberjunction/content-autotagging to v2.7.0

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/actions to v2.6.1
- Bump @memberjunction/communication-engine to v2.6.1
- Bump @memberjunction/external-change-detection to v2.6.1
- Bump @memberjunction/ai-vector-sync to v2.6.1
- Bump @memberjunction/content-autotagging to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/actions to v2.6.0
- Bump @memberjunction/communication-engine to v2.6.0
- Bump @memberjunction/external-change-detection to v2.6.0
- Bump @memberjunction/ai-vector-sync to v2.6.0
- Bump @memberjunction/content-autotagging to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:03 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/actions to v2.5.2
- Bump @memberjunction/communication-engine to v2.5.2
- Bump @memberjunction/external-change-detection to v2.5.2
- Bump @memberjunction/ai-vector-sync to v2.5.2
- Bump @memberjunction/content-autotagging to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/actions to v2.5.1
- Bump @memberjunction/communication-engine to v2.5.1
- Bump @memberjunction/external-change-detection to v2.5.1
- Bump @memberjunction/ai-vector-sync to v2.5.1
- Bump @memberjunction/content-autotagging to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)
- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/actions to v2.5.0
- Bump @memberjunction/communication-engine to v2.5.0
- Bump @memberjunction/external-change-detection to v2.5.0
- Bump @memberjunction/ai-vector-sync to v2.5.0
- Bump @memberjunction/content-autotagging to v2.5.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/actions to v2.4.1
- Bump @memberjunction/communication-engine to v2.4.1
- Bump @memberjunction/external-change-detection to v2.4.1
- Bump @memberjunction/ai-vector-sync to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/actions to v2.4.0
- Bump @memberjunction/communication-engine to v2.4.0
- Bump @memberjunction/external-change-detection to v2.4.0
- Bump @memberjunction/ai-vector-sync to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/actions to v2.3.3
- Bump @memberjunction/communication-engine to v2.3.3
- Bump @memberjunction/external-change-detection to v2.3.3
- Bump @memberjunction/ai-vector-sync to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/actions to v2.3.2
- Bump @memberjunction/communication-engine to v2.3.2
- Bump @memberjunction/external-change-detection to v2.3.2
- Bump @memberjunction/ai-vector-sync to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/actions to v2.3.1
- Bump @memberjunction/communication-engine to v2.3.1
- Bump @memberjunction/external-change-detection to v2.3.1
- Bump @memberjunction/ai-vector-sync to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/actions to v2.3.0
- Bump @memberjunction/communication-engine to v2.3.0
- Bump @memberjunction/external-change-detection to v2.3.0
- Bump @memberjunction/ai-vector-sync to v2.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/actions to v2.2.1
- Bump @memberjunction/communication-engine to v2.2.1
- Bump @memberjunction/external-change-detection to v2.2.1
- Bump @memberjunction/ai-vector-sync to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/actions to v2.2.0
- Bump @memberjunction/communication-engine to v2.2.0
- Bump @memberjunction/external-change-detection to v2.2.0
- Bump @memberjunction/ai-vector-sync to v2.2.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/actions to v2.1.5
- Bump @memberjunction/communication-engine to v2.1.5
- Bump @memberjunction/external-change-detection to v2.1.5
- Bump @memberjunction/ai-vector-sync to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/actions to v2.1.4
- Bump @memberjunction/communication-engine to v2.1.4
- Bump @memberjunction/external-change-detection to v2.1.4
- Bump @memberjunction/ai-vector-sync to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/actions to v2.1.3
- Bump @memberjunction/communication-engine to v2.1.3
- Bump @memberjunction/external-change-detection to v2.1.3
- Bump @memberjunction/ai-vector-sync to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/actions to v2.1.2
- Bump @memberjunction/communication-engine to v2.1.2
- Bump @memberjunction/external-change-detection to v2.1.2
- Bump @memberjunction/ai-vector-sync to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/actions to v2.1.1
- Bump @memberjunction/communication-engine to v2.1.1
- Bump @memberjunction/external-change-detection to v2.1.1
- Bump @memberjunction/ai-vector-sync to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:27 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.8.1
- Bump @memberjunction/core to v1.8.1
- Bump @memberjunction/core-entities to v1.8.1
- Bump @memberjunction/actions to v1.8.1
- Bump @memberjunction/communication-engine to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:44 GMT

### Minor changes

- Applying package updates [skip ci] (jonathan.stfelix@bluecypress.io)
- Bump @memberjunction/global to v1.8.0
- Bump @memberjunction/core to v1.8.0
- Bump @memberjunction/core-entities to v1.8.0
- Bump @memberjunction/actions to v1.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.7.1

Wed, 12 Jun 2024 20:13:29 GMT

### Patches

- Bump @memberjunction/global to v1.7.1
- Bump @memberjunction/core to v1.7.1
- Bump @memberjunction/core-entities to v1.7.1
- Bump @memberjunction/actions to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:38 GMT

### Minor changes

- Bump @memberjunction/global to v1.7.0
- Bump @memberjunction/core to v1.7.0
- Bump @memberjunction/core-entities to v1.7.0
- Bump @memberjunction/actions to v1.7.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/global to v1.6.1
- Bump @memberjunction/core to v1.6.1
- Bump @memberjunction/core-entities to v1.6.1
- Bump @memberjunction/actions to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/global to v1.6.0
- Bump @memberjunction/core to v1.6.0
- Bump @memberjunction/core-entities to v1.6.0
- Bump @memberjunction/actions to v1.6.0

## 1.5.3

Tue, 11 Jun 2024 04:01:37 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.5.3
- Bump @memberjunction/core to v1.5.3
- Bump @memberjunction/core-entities to v1.5.3
- Bump @memberjunction/actions to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/global to v1.5.2
- Bump @memberjunction/core to v1.5.2
- Bump @memberjunction/core-entities to v1.5.2
- Bump @memberjunction/actions to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/global to v1.5.1
- Bump @memberjunction/core to v1.5.1
- Bump @memberjunction/core-entities to v1.5.1
- Bump @memberjunction/actions to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/global to v1.5.0
- Bump @memberjunction/core to v1.5.0
- Bump @memberjunction/core-entities to v1.5.0
- Bump @memberjunction/actions to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:53 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/global to v1.4.1
- Bump @memberjunction/core to v1.4.1
- Bump @memberjunction/core-entities to v1.4.1
- Bump @memberjunction/actions to v1.4.1
