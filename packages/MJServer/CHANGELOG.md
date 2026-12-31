# Change Log - @memberjunction/server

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
  - @memberjunction/core-actions@5.51.12
  - @memberjunction/encryption@5.51.12
  - @memberjunction/actions@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-agents@5.51.12
  - @memberjunction/ai-mcp-client@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/ai-vector-sync@5.51.12
  - @memberjunction/api-keys@5.51.12
  - @memberjunction/codegen-lib@5.51.12
  - @memberjunction/communication-engine@5.51.12
  - @memberjunction/communication-ms-graph@5.51.12
  - @memberjunction/communication-types@5.51.12
  - @memberjunction/credentials@5.51.12
  - @memberjunction/data-context@5.51.12
  - @memberjunction/generic-database-provider@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/graphql-dataprovider@5.51.12
  - @memberjunction/scheduling-actions@5.51.12
  - @memberjunction/scheduling-engine@5.51.12
  - @memberjunction/search-engine@5.51.12
  - @memberjunction/templates@5.51.12
  - @memberjunction/ai-agent-manager-actions@5.51.12
  - @memberjunction/ai-agent-manager@5.51.12
  - @memberjunction/ai-engine-base@5.51.12
  - @memberjunction/clustering-engine@5.51.12
  - @memberjunction/computer-use@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/aiengine@5.51.12
  - @memberjunction/tag-engine@5.51.12
  - @memberjunction/tag-engine-base@5.51.12
  - @memberjunction/computer-use-engine@5.51.12
  - @memberjunction/ai-bridge-base@5.51.12
  - @memberjunction/ai-bridge-ringcentral@5.51.12
  - @memberjunction/ai-bridge-teams@5.51.12
  - @memberjunction/ai-bridge-twilio@5.51.12
  - @memberjunction/ai-bridge-vonage@5.51.12
  - @memberjunction/ai-bridge-server@5.51.12
  - @memberjunction/remote-browser-base@5.51.12
  - @memberjunction/remote-browser-cdp@5.51.12
  - @memberjunction/remote-browser-selfhost@5.51.12
  - @memberjunction/remote-browser-server@5.51.12
  - @memberjunction/ai-vectordb@5.51.12
  - @memberjunction/ai-vectors-pinecone@5.51.12
  - @memberjunction/actions-apollo@5.51.12
  - @memberjunction/actions-bizapps-accounting@5.51.12
  - @memberjunction/actions-bizapps-crm@5.51.12
  - @memberjunction/actions-bizapps-formbuilders@5.51.12
  - @memberjunction/actions-bizapps-lms@5.51.12
  - @memberjunction/actions-bizapps-social@5.51.12
  - @memberjunction/auth-providers@5.51.12
  - @memberjunction/entity-communications-base@5.51.12
  - @memberjunction/entity-communications-server@5.51.12
  - @memberjunction/notifications@5.51.12
  - @memberjunction/communication-sendgrid@5.51.12
  - @memberjunction/component-registry-client-sdk@5.51.12
  - @memberjunction/doc-utils@5.51.12
  - @memberjunction/external-change-detection@5.51.12
  - @memberjunction/integration-engine@5.51.12
  - @memberjunction/integration-engine-base@5.51.12
  - @memberjunction/integration-schema-builder@5.51.12
  - @memberjunction/interactive-component-types@5.51.12
  - @memberjunction/lists@5.51.12
  - @memberjunction/livekit-room-server@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/data-context-server@5.51.12
  - @memberjunction/queue@5.51.12
  - @memberjunction/storage@5.51.12
  - @memberjunction/postgresql-dataprovider@5.51.12
  - @memberjunction/record-comparison@5.51.12
  - @memberjunction/redis-provider@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/scheduling-engine-base@5.51.12
  - @memberjunction/schema-engine@5.51.12
  - @memberjunction/server-extensions-core@5.51.12
  - @memberjunction/testing-engine@5.51.12
  - @memberjunction/testing-engine-base@5.51.12
  - @memberjunction/version-history@5.51.12
  - @memberjunction/esignature@5.51.12
  - @memberjunction/ai@5.51.12
  - @memberjunction/integration-progress-artifacts@5.51.12
  - @memberjunction/scheduling-base-types@5.51.12
  - @memberjunction/ai-provider-bundle@5.51.12
  - @memberjunction/config@5.51.12
  - @memberjunction/lists-base@5.51.12
  - @memberjunction/sql-dialect@5.51.12
  - @memberjunction/sql-parser@5.51.12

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

- ed2d04d: Security fix in conversation access.
- 93bd443: Security fix in conversation message saves.
- 2f32503: Security fix in entity communications.
- 7bcc1e2: When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck), the REST view endpoints, the MCP server's view tools, the A2A server's entity query and the entity communication recipient view now return a fixed message, whether the provider returns the failure or throws it. The provider's message is written to the server log.
- f63e5ca: Security fix in change history reads. Filters and sorts on the change payload columns of `MJ: Record Changes` are refused for non-system callers; filter on Entity, EntityID, RecordID, Type or ChangedAt.
- bad64c0: Security fix in record dependency lookups.
- 524a3c1: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [30b52d9]
- Updated dependencies [2f32503]
- Updated dependencies [7bcc1e2]
- Updated dependencies [03d98dd]
- Updated dependencies [01e6865]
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
  - @memberjunction/communication-types@5.51.11
  - @memberjunction/encryption@5.51.11
  - @memberjunction/credentials@5.51.11
  - @memberjunction/generic-database-provider@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/postgresql-dataprovider@5.51.11
  - @memberjunction/core-actions@5.51.11
  - @memberjunction/ai-agents@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/lists@5.51.11
  - @memberjunction/ai-agent-manager@5.51.11
  - @memberjunction/ai-mcp-client@5.51.11
  - @memberjunction/clustering-engine@5.51.11
  - @memberjunction/tag-engine@5.51.11
  - @memberjunction/record-comparison@5.51.11
  - @memberjunction/scheduling-actions@5.51.11
  - @memberjunction/templates@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/core-entities-server@5.51.11
  - @memberjunction/graphql-dataprovider@5.51.11
  - @memberjunction/communication-engine@5.51.11
  - @memberjunction/entity-communications-base@5.51.11
  - @memberjunction/entity-communications-server@5.51.11
  - @memberjunction/sql-parser@5.51.11
  - @memberjunction/sql-dialect@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/codegen-lib@5.51.11
  - @memberjunction/queue@5.51.11
  - @memberjunction/scheduling-engine@5.51.11
  - @memberjunction/ai-agent-manager-actions@5.51.11
  - @memberjunction/ai-engine-base@5.51.11
  - @memberjunction/computer-use@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/aiengine@5.51.11
  - @memberjunction/tag-engine-base@5.51.11
  - @memberjunction/computer-use-engine@5.51.11
  - @memberjunction/ai-bridge-base@5.51.11
  - @memberjunction/ai-bridge-ringcentral@5.51.11
  - @memberjunction/ai-bridge-teams@5.51.11
  - @memberjunction/ai-bridge-twilio@5.51.11
  - @memberjunction/ai-bridge-vonage@5.51.11
  - @memberjunction/ai-bridge-server@5.51.11
  - @memberjunction/remote-browser-base@5.51.11
  - @memberjunction/remote-browser-cdp@5.51.11
  - @memberjunction/remote-browser-selfhost@5.51.11
  - @memberjunction/remote-browser-server@5.51.11
  - @memberjunction/ai-vectordb@5.51.11
  - @memberjunction/ai-vectors-pinecone@5.51.11
  - @memberjunction/ai-vector-sync@5.51.11
  - @memberjunction/api-keys@5.51.11
  - @memberjunction/actions-apollo@5.51.11
  - @memberjunction/actions-bizapps-accounting@5.51.11
  - @memberjunction/actions-bizapps-crm@5.51.11
  - @memberjunction/actions-bizapps-formbuilders@5.51.11
  - @memberjunction/actions-bizapps-lms@5.51.11
  - @memberjunction/actions-bizapps-social@5.51.11
  - @memberjunction/auth-providers@5.51.11
  - @memberjunction/notifications@5.51.11
  - @memberjunction/communication-ms-graph@5.51.11
  - @memberjunction/communication-sendgrid@5.51.11
  - @memberjunction/component-registry-client-sdk@5.51.11
  - @memberjunction/doc-utils@5.51.11
  - @memberjunction/external-change-detection@5.51.11
  - @memberjunction/integration-engine@5.51.11
  - @memberjunction/integration-engine-base@5.51.11
  - @memberjunction/integration-schema-builder@5.51.11
  - @memberjunction/interactive-component-types@5.51.11
  - @memberjunction/livekit-room-server@5.51.11
  - @memberjunction/data-context@5.51.11
  - @memberjunction/data-context-server@5.51.11
  - @memberjunction/storage@5.51.11
  - @memberjunction/redis-provider@5.51.11
  - @memberjunction/scheduling-engine-base@5.51.11
  - @memberjunction/schema-engine@5.51.11
  - @memberjunction/search-engine@5.51.11
  - @memberjunction/server-extensions-core@5.51.11
  - @memberjunction/testing-engine@5.51.11
  - @memberjunction/testing-engine-base@5.51.11
  - @memberjunction/version-history@5.51.11
  - @memberjunction/esignature@5.51.11
  - @memberjunction/ai@5.51.11
  - @memberjunction/integration-progress-artifacts@5.51.11
  - @memberjunction/scheduling-base-types@5.51.11
  - @memberjunction/ai-provider-bundle@5.51.11
  - @memberjunction/config@5.51.11
  - @memberjunction/lists-base@5.51.11

## 5.51.10

### Patch Changes

- 1b04a9d: Security fix in file storage access (backport of #5175).
- 2339058: Security fix in artifact file downloads (backport of #6215).
- 0eb8b26: Security fix in owner checks for user routines and resource permissions (#6782).
- 2a5b6f5: Security fix in action run checks (#6783).
  - The action run authorization policy is shared code in `@memberjunction/actions-base` (`EvaluateActionRunAuthorization`, `CheckActionRunAuthorization`, `ActionClassAuthorizesCaller`). `@memberjunction/server` re-exports the first two from its old path.
  - Test Runtime Action tests only Runtime actions (`NOT_RUNTIME_ACTION` otherwise) that the caller may run (`NOT_AUTHORIZED` otherwise). Inline code needs an Owner-type caller; anyone else gets `OWNER_REQUIRED` and nothing runs.

- 686baa5: Security fix in server package versions and message limits (#6784).
  - Raises the minimum versions of `body-parser` (2.4.0, and 1.20.9 for the copy Express 4 uses), `ws` (8.23.0), `express-rate-limit` (8.2.2) and `@modelcontextprotocol/sdk` (1.32.2). Root `overrides` keep older copies out of the lock file.
  - Each WebSocket server MJAPI creates now has a message size limit and closes the socket with code 1009 when a client sends a larger message: 1 MiB on the GraphQL subscriptions socket, 2 MiB on the realtime proxy tunnel, and 64 KiB on the Twilio and Vonage media sockets.
  - The MCP Server hands `POST /mcp/messages` requests straight to the SDK transport, which refuses a body larger than 4 MB.
  - From `@modelcontextprotocol/sdk` 1.32.0, MCP HTTP/SSE client transports only follow redirects that stay on the same origin. Configure MCP server URLs with their final host and port.

- 2ef77d0: Security fix in sign-in email verification (#6785).
  - Sign-in refuses an identity provider token whose `email_verified` (or Entra ID `xms_edov`) claim is false, before the user lookup and before automatic user creation. This applies to MJServer sign-in, MCP server bearer tokens and the MCP OAuth proxy.
  - Each auth provider accepts a new `requireVerifiedEmail` option (default off). When it is on, sign-in needs a verified claim and uses only the token's `email` claim to find the user.

- ef19353: Security fix in record access checks.
- c6d31f1: Failed entity saves and deletes no longer return the executed SQL to the caller. The caller gets the database's own message without the statement, its parameters or the provider's "Error executing SQL" wrapper; the server log keeps the full text. MJServer's GraphQL server also removes provider SQL from any error message before it is sent.
- 3610088: Only an Owner may now create, change or delete the records that define access: Entity Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles. On MJ: Users, no save or delete may leave the platform without an active Owner other than the system user, and only an Owner may change the EmployeeID, LinkedRecordType, LinkedEntityID and LinkedEntityRecordID links on a user record. Metadata sync and CodeGen run as the system user and are unaffected. Deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.
- 8e5cb28: Security fix in permission lookups (#7591).
- 00d8e94: Security fix in conversation message checks.
  - Conversation messages (`MJ: Conversation Details`) saved or deleted on the server now go through the conversation's permission check, the same as on 6.x: the user must own the conversation or hold an `Edit` or `Owner` resource permission on it, and only the owner may set `UserRating` or `UserFeedback`. Saves with no user context are unchanged.
  - A refused save or delete now records the reason in `LatestResult`.
  - When the user cannot read the conversation, the check looks it up as the system user and refuses the write if it exists.
  - Web-widget guest chats write the conversation and the agent's reply as the guest, while the run's own records stay with the system user. `AgentRunner.RunAgentInConversation` takes an optional `ConversationWriter` for this, and `UserPayload.ElevatedFrom` names the guest.
  - Realtime sessions write the hidden artifact anchor message as the caller.
  - A saved message cannot be moved to another conversation, and its `ID`, `ConversationID`, `UserRating` and `UserFeedback` cannot take their values from a transaction variable.
  - The server registers the system user lookup on every database platform, so the conversation lookup also works on PostgreSQL.

  Upgrade note: code that saves a conversation message as a different user from the conversation's owner now needs that user to hold an `Edit` or `Owner` permission on the conversation. This includes answering an agent request that was reassigned to another user. Code that changes `ConversationID` on an existing message, or sets one of the fields above from a transaction variable, is now refused.

- 6df9bb9: Security fix in remote operations and realtime sessions (backport of #6671).
- 9fdb8f0: Security fix in artifact, collection and dashboard sharing (backport of #6671 and #7537).
- 8b8643e: Security fix in view and query reads (backport of #6671).
- e1f383d: Security fix in record key handling.
- 1672886: `ExecuteTransactionGroup` accepts transaction variables only when they link a new record to the records that refer to it: each `Define` reads the primary key of an item the group creates, and each `Use` writes, on a different item the group creates, a foreign key that relates to the entity of that `Define` item. Each variable is registered with the entity's own field name. Any other variable refuses the group before any item is saved, with an error that names the variable.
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
- Updated dependencies [d062e45]
- Updated dependencies [b49986a]
- Updated dependencies [9fdb8f0]
- Updated dependencies [1567335]
- Updated dependencies [1361a93]
- Updated dependencies [e1f383d]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/storage@5.51.10
  - @memberjunction/search-engine@5.51.10
  - @memberjunction/core-actions@5.51.10
  - @memberjunction/core-entities-server@5.51.10
  - @memberjunction/ai-agents@5.51.10
  - @memberjunction/aiengine@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/ai-mcp-client@5.51.10
  - @memberjunction/doc-utils@5.51.10
  - @memberjunction/codegen-lib@5.51.10
  - @memberjunction/generic-database-provider@5.51.10
  - @memberjunction/postgresql-dataprovider@5.51.10
  - @memberjunction/ai-agent-manager-actions@5.51.10
  - @memberjunction/ai-agent-manager@5.51.10
  - @memberjunction/ai-engine-base@5.51.10
  - @memberjunction/clustering-engine@5.51.10
  - @memberjunction/computer-use@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/tag-engine@5.51.10
  - @memberjunction/tag-engine-base@5.51.10
  - @memberjunction/computer-use-engine@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/ai-bridge-base@5.51.10
  - @memberjunction/ai-bridge-ringcentral@5.51.10
  - @memberjunction/ai-bridge-teams@5.51.10
  - @memberjunction/ai-bridge-twilio@5.51.10
  - @memberjunction/ai-bridge-vonage@5.51.10
  - @memberjunction/ai-bridge-server@5.51.10
  - @memberjunction/remote-browser-base@5.51.10
  - @memberjunction/remote-browser-cdp@5.51.10
  - @memberjunction/remote-browser-selfhost@5.51.10
  - @memberjunction/remote-browser-server@5.51.10
  - @memberjunction/ai-vectordb@5.51.10
  - @memberjunction/ai-vectors-pinecone@5.51.10
  - @memberjunction/ai-vector-sync@5.51.10
  - @memberjunction/api-keys@5.51.10
  - @memberjunction/actions-apollo@5.51.10
  - @memberjunction/actions-bizapps-accounting@5.51.10
  - @memberjunction/actions-bizapps-crm@5.51.10
  - @memberjunction/actions-bizapps-formbuilders@5.51.10
  - @memberjunction/actions-bizapps-lms@5.51.10
  - @memberjunction/actions-bizapps-social@5.51.10
  - @memberjunction/actions@5.51.10
  - @memberjunction/auth-providers@5.51.10
  - @memberjunction/communication-types@5.51.10
  - @memberjunction/communication-engine@5.51.10
  - @memberjunction/entity-communications-base@5.51.10
  - @memberjunction/entity-communications-server@5.51.10
  - @memberjunction/notifications@5.51.10
  - @memberjunction/communication-ms-graph@5.51.10
  - @memberjunction/communication-sendgrid@5.51.10
  - @memberjunction/component-registry-client-sdk@5.51.10
  - @memberjunction/credentials@5.51.10
  - @memberjunction/encryption@5.51.10
  - @memberjunction/external-change-detection@5.51.10
  - @memberjunction/graphql-dataprovider@5.51.10
  - @memberjunction/integration-engine@5.51.10
  - @memberjunction/integration-engine-base@5.51.10
  - @memberjunction/integration-schema-builder@5.51.10
  - @memberjunction/interactive-component-types@5.51.10
  - @memberjunction/lists@5.51.10
  - @memberjunction/livekit-room-server@5.51.10
  - @memberjunction/data-context@5.51.10
  - @memberjunction/data-context-server@5.51.10
  - @memberjunction/queue@5.51.10
  - @memberjunction/record-comparison@5.51.10
  - @memberjunction/redis-provider@5.51.10
  - @memberjunction/scheduling-actions@5.51.10
  - @memberjunction/scheduling-engine-base@5.51.10
  - @memberjunction/scheduling-engine@5.51.10
  - @memberjunction/schema-engine@5.51.10
  - @memberjunction/server-extensions-core@5.51.10
  - @memberjunction/templates@5.51.10
  - @memberjunction/testing-engine@5.51.10
  - @memberjunction/testing-engine-base@5.51.10
  - @memberjunction/version-history@5.51.10
  - @memberjunction/esignature@5.51.10
  - @memberjunction/ai-provider-bundle@5.51.10
  - @memberjunction/ai@5.51.10
  - @memberjunction/config@5.51.10
  - @memberjunction/integration-progress-artifacts@5.51.10
  - @memberjunction/lists-base@5.51.10
  - @memberjunction/global@5.51.10
  - @memberjunction/sql-dialect@5.51.10
  - @memberjunction/sql-parser@5.51.10
  - @memberjunction/scheduling-base-types@5.51.10

## 5.51.9

### Patch Changes

- 64eabbf: Security fix in realtime agent sessions for anonymous visitors (backport of #5997).
- 0f70265: Security fix in MJServer API-key scope checks, REST entity lists, and the server's choice of system user for startup, CodeGen and CLI work (backport of #6295).
- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/core-entities-server@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/codegen-lib@5.51.9
  - @memberjunction/ai-agent-manager-actions@5.51.9
  - @memberjunction/ai-agent-manager@5.51.9
  - @memberjunction/ai-agents@5.51.9
  - @memberjunction/ai-engine-base@5.51.9
  - @memberjunction/clustering-engine@5.51.9
  - @memberjunction/computer-use@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/aiengine@5.51.9
  - @memberjunction/tag-engine@5.51.9
  - @memberjunction/tag-engine-base@5.51.9
  - @memberjunction/ai-mcp-client@5.51.9
  - @memberjunction/computer-use-engine@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/ai-bridge-base@5.51.9
  - @memberjunction/ai-bridge-ringcentral@5.51.9
  - @memberjunction/ai-bridge-teams@5.51.9
  - @memberjunction/ai-bridge-twilio@5.51.9
  - @memberjunction/ai-bridge-vonage@5.51.9
  - @memberjunction/ai-bridge-server@5.51.9
  - @memberjunction/remote-browser-base@5.51.9
  - @memberjunction/remote-browser-cdp@5.51.9
  - @memberjunction/remote-browser-selfhost@5.51.9
  - @memberjunction/remote-browser-server@5.51.9
  - @memberjunction/ai-vectordb@5.51.9
  - @memberjunction/ai-vectors-pinecone@5.51.9
  - @memberjunction/ai-vector-sync@5.51.9
  - @memberjunction/api-keys@5.51.9
  - @memberjunction/actions-apollo@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/actions-bizapps-accounting@5.51.9
  - @memberjunction/actions-bizapps-crm@5.51.9
  - @memberjunction/actions-bizapps-formbuilders@5.51.9
  - @memberjunction/actions-bizapps-lms@5.51.9
  - @memberjunction/actions-bizapps-social@5.51.9
  - @memberjunction/core-actions@5.51.9
  - @memberjunction/actions@5.51.9
  - @memberjunction/auth-providers@5.51.9
  - @memberjunction/communication-types@5.51.9
  - @memberjunction/communication-engine@5.51.9
  - @memberjunction/entity-communications-base@5.51.9
  - @memberjunction/entity-communications-server@5.51.9
  - @memberjunction/notifications@5.51.9
  - @memberjunction/communication-ms-graph@5.51.9
  - @memberjunction/communication-sendgrid@5.51.9
  - @memberjunction/component-registry-client-sdk@5.51.9
  - @memberjunction/credentials@5.51.9
  - @memberjunction/doc-utils@5.51.9
  - @memberjunction/encryption@5.51.9
  - @memberjunction/external-change-detection@5.51.9
  - @memberjunction/generic-database-provider@5.51.9
  - @memberjunction/graphql-dataprovider@5.51.9
  - @memberjunction/integration-engine@5.51.9
  - @memberjunction/integration-engine-base@5.51.9
  - @memberjunction/integration-schema-builder@5.51.9
  - @memberjunction/interactive-component-types@5.51.9
  - @memberjunction/lists@5.51.9
  - @memberjunction/livekit-room-server@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/data-context@5.51.9
  - @memberjunction/data-context-server@5.51.9
  - @memberjunction/queue@5.51.9
  - @memberjunction/storage@5.51.9
  - @memberjunction/postgresql-dataprovider@5.51.9
  - @memberjunction/record-comparison@5.51.9
  - @memberjunction/redis-provider@5.51.9
  - @memberjunction/scheduling-actions@5.51.9
  - @memberjunction/scheduling-engine-base@5.51.9
  - @memberjunction/scheduling-engine@5.51.9
  - @memberjunction/schema-engine@5.51.9
  - @memberjunction/search-engine@5.51.9
  - @memberjunction/server-extensions-core@5.51.9
  - @memberjunction/templates@5.51.9
  - @memberjunction/testing-engine@5.51.9
  - @memberjunction/testing-engine-base@5.51.9
  - @memberjunction/version-history@5.51.9
  - @memberjunction/esignature@5.51.9
  - @memberjunction/ai-provider-bundle@5.51.9
  - @memberjunction/ai@5.51.9
  - @memberjunction/config@5.51.9
  - @memberjunction/integration-progress-artifacts@5.51.9
  - @memberjunction/lists-base@5.51.9
  - @memberjunction/global@5.51.9
  - @memberjunction/sql-dialect@5.51.9
  - @memberjunction/sql-parser@5.51.9
  - @memberjunction/scheduling-base-types@5.51.9

## 5.51.8

### Patch Changes

- be3a8da: Security fix in MJServer error responses (backport of #7257).
- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/core-entities-server@5.51.8
  - @memberjunction/ai-agent-manager-actions@5.51.8
  - @memberjunction/ai-agent-manager@5.51.8
  - @memberjunction/ai-agents@5.51.8
  - @memberjunction/ai-engine-base@5.51.8
  - @memberjunction/clustering-engine@5.51.8
  - @memberjunction/computer-use@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/aiengine@5.51.8
  - @memberjunction/tag-engine@5.51.8
  - @memberjunction/tag-engine-base@5.51.8
  - @memberjunction/ai-mcp-client@5.51.8
  - @memberjunction/computer-use-engine@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/ai-bridge-base@5.51.8
  - @memberjunction/ai-bridge-ringcentral@5.51.8
  - @memberjunction/ai-bridge-teams@5.51.8
  - @memberjunction/ai-bridge-twilio@5.51.8
  - @memberjunction/ai-bridge-vonage@5.51.8
  - @memberjunction/ai-bridge-server@5.51.8
  - @memberjunction/remote-browser-base@5.51.8
  - @memberjunction/remote-browser-cdp@5.51.8
  - @memberjunction/remote-browser-selfhost@5.51.8
  - @memberjunction/remote-browser-server@5.51.8
  - @memberjunction/ai-vectordb@5.51.8
  - @memberjunction/ai-vectors-pinecone@5.51.8
  - @memberjunction/ai-vector-sync@5.51.8
  - @memberjunction/api-keys@5.51.8
  - @memberjunction/actions-apollo@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/actions-bizapps-accounting@5.51.8
  - @memberjunction/actions-bizapps-crm@5.51.8
  - @memberjunction/actions-bizapps-formbuilders@5.51.8
  - @memberjunction/actions-bizapps-lms@5.51.8
  - @memberjunction/actions-bizapps-social@5.51.8
  - @memberjunction/core-actions@5.51.8
  - @memberjunction/actions@5.51.8
  - @memberjunction/auth-providers@5.51.8
  - @memberjunction/codegen-lib@5.51.8
  - @memberjunction/communication-types@5.51.8
  - @memberjunction/communication-engine@5.51.8
  - @memberjunction/entity-communications-base@5.51.8
  - @memberjunction/entity-communications-server@5.51.8
  - @memberjunction/notifications@5.51.8
  - @memberjunction/communication-ms-graph@5.51.8
  - @memberjunction/communication-sendgrid@5.51.8
  - @memberjunction/component-registry-client-sdk@5.51.8
  - @memberjunction/credentials@5.51.8
  - @memberjunction/doc-utils@5.51.8
  - @memberjunction/encryption@5.51.8
  - @memberjunction/external-change-detection@5.51.8
  - @memberjunction/generic-database-provider@5.51.8
  - @memberjunction/graphql-dataprovider@5.51.8
  - @memberjunction/integration-engine@5.51.8
  - @memberjunction/integration-engine-base@5.51.8
  - @memberjunction/integration-schema-builder@5.51.8
  - @memberjunction/interactive-component-types@5.51.8
  - @memberjunction/lists@5.51.8
  - @memberjunction/livekit-room-server@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/data-context@5.51.8
  - @memberjunction/data-context-server@5.51.8
  - @memberjunction/queue@5.51.8
  - @memberjunction/storage@5.51.8
  - @memberjunction/postgresql-dataprovider@5.51.8
  - @memberjunction/record-comparison@5.51.8
  - @memberjunction/redis-provider@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/scheduling-actions@5.51.8
  - @memberjunction/scheduling-engine-base@5.51.8
  - @memberjunction/scheduling-engine@5.51.8
  - @memberjunction/schema-engine@5.51.8
  - @memberjunction/search-engine@5.51.8
  - @memberjunction/server-extensions-core@5.51.8
  - @memberjunction/templates@5.51.8
  - @memberjunction/testing-engine@5.51.8
  - @memberjunction/testing-engine-base@5.51.8
  - @memberjunction/version-history@5.51.8
  - @memberjunction/esignature@5.51.8
  - @memberjunction/ai-provider-bundle@5.51.8
  - @memberjunction/ai@5.51.8
  - @memberjunction/config@5.51.8
  - @memberjunction/integration-progress-artifacts@5.51.8
  - @memberjunction/lists-base@5.51.8
  - @memberjunction/global@5.51.8
  - @memberjunction/sql-dialect@5.51.8
  - @memberjunction/sql-parser@5.51.8
  - @memberjunction/scheduling-base-types@5.51.8

## 5.51.7

### Patch Changes

- 323f5bf: Security fix for row-level security: related rows loaded with a record, and saving entity permissions (backport of #6289).
- Updated dependencies [323f5bf]
- Updated dependencies [1065e96]
- Updated dependencies [b868da8]
  - @memberjunction/generic-database-provider@5.51.7
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/graphql-dataprovider@5.51.7
  - @memberjunction/core-entities-server@5.51.7
  - @memberjunction/core-actions@5.51.7
  - @memberjunction/codegen-lib@5.51.7
  - @memberjunction/postgresql-dataprovider@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-agent-manager-actions@5.51.7
  - @memberjunction/ai-agent-manager@5.51.7
  - @memberjunction/ai-agents@5.51.7
  - @memberjunction/ai-engine-base@5.51.7
  - @memberjunction/clustering-engine@5.51.7
  - @memberjunction/computer-use@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/aiengine@5.51.7
  - @memberjunction/tag-engine@5.51.7
  - @memberjunction/tag-engine-base@5.51.7
  - @memberjunction/ai-mcp-client@5.51.7
  - @memberjunction/computer-use-engine@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/ai-bridge-base@5.51.7
  - @memberjunction/ai-bridge-ringcentral@5.51.7
  - @memberjunction/ai-bridge-teams@5.51.7
  - @memberjunction/ai-bridge-twilio@5.51.7
  - @memberjunction/ai-bridge-vonage@5.51.7
  - @memberjunction/ai-bridge-server@5.51.7
  - @memberjunction/remote-browser-base@5.51.7
  - @memberjunction/remote-browser-cdp@5.51.7
  - @memberjunction/remote-browser-selfhost@5.51.7
  - @memberjunction/remote-browser-server@5.51.7
  - @memberjunction/ai-vectordb@5.51.7
  - @memberjunction/ai-vectors-pinecone@5.51.7
  - @memberjunction/ai-vector-sync@5.51.7
  - @memberjunction/api-keys@5.51.7
  - @memberjunction/actions-apollo@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/actions-bizapps-accounting@5.51.7
  - @memberjunction/actions-bizapps-crm@5.51.7
  - @memberjunction/actions-bizapps-formbuilders@5.51.7
  - @memberjunction/actions-bizapps-lms@5.51.7
  - @memberjunction/actions-bizapps-social@5.51.7
  - @memberjunction/actions@5.51.7
  - @memberjunction/auth-providers@5.51.7
  - @memberjunction/communication-types@5.51.7
  - @memberjunction/communication-engine@5.51.7
  - @memberjunction/entity-communications-base@5.51.7
  - @memberjunction/entity-communications-server@5.51.7
  - @memberjunction/notifications@5.51.7
  - @memberjunction/communication-ms-graph@5.51.7
  - @memberjunction/communication-sendgrid@5.51.7
  - @memberjunction/component-registry-client-sdk@5.51.7
  - @memberjunction/credentials@5.51.7
  - @memberjunction/doc-utils@5.51.7
  - @memberjunction/encryption@5.51.7
  - @memberjunction/external-change-detection@5.51.7
  - @memberjunction/integration-engine@5.51.7
  - @memberjunction/integration-engine-base@5.51.7
  - @memberjunction/integration-schema-builder@5.51.7
  - @memberjunction/interactive-component-types@5.51.7
  - @memberjunction/lists@5.51.7
  - @memberjunction/livekit-room-server@5.51.7
  - @memberjunction/data-context@5.51.7
  - @memberjunction/data-context-server@5.51.7
  - @memberjunction/queue@5.51.7
  - @memberjunction/storage@5.51.7
  - @memberjunction/record-comparison@5.51.7
  - @memberjunction/redis-provider@5.51.7
  - @memberjunction/scheduling-actions@5.51.7
  - @memberjunction/scheduling-engine-base@5.51.7
  - @memberjunction/scheduling-engine@5.51.7
  - @memberjunction/schema-engine@5.51.7
  - @memberjunction/search-engine@5.51.7
  - @memberjunction/server-extensions-core@5.51.7
  - @memberjunction/templates@5.51.7
  - @memberjunction/testing-engine@5.51.7
  - @memberjunction/testing-engine-base@5.51.7
  - @memberjunction/version-history@5.51.7
  - @memberjunction/esignature@5.51.7
  - @memberjunction/ai-provider-bundle@5.51.7
  - @memberjunction/ai@5.51.7
  - @memberjunction/config@5.51.7
  - @memberjunction/integration-progress-artifacts@5.51.7
  - @memberjunction/lists-base@5.51.7
  - @memberjunction/global@5.51.7
  - @memberjunction/sql-dialect@5.51.7
  - @memberjunction/sql-parser@5.51.7
  - @memberjunction/scheduling-base-types@5.51.7

## 5.51.6

### Patch Changes

- 14adf22: Security fix in TestQuerySQL and the dashboard WebURL panel (backport of #5817 and its follow-up #5851).
- 8dcd058: Security fix for resolver and REST filter inputs, access token checks, field transform expressions, component registry auth defaults, and client media and script URLs (backport of #6034).
- 594c8b1: Fix escaping order in string handling flagged by CodeQL: Google Drive queries escape backslashes before quotes, and folder lookups, file-type filters and provider-specific values are escaped too (a name with a quote no longer breaks the query), skill frontmatter and `WWW-Authenticate` descriptions escape backslashes, Component Studio emits valid accessors for non-identifier display fields and quotes field names as string literals, HTML entity decoders decode each entity once (`&amp;lt;` stays `&lt;`), the mobile HTML renderer drops out-of-range numeric entities instead of throwing, new-user domain patterns treat regex metacharacters literally, and two no-op replaces in the LinkedIn article action are removed.
- 18b8eb9: Security fix: live-room tokens, agent starts in a named room, and live-room invites now check that the caller belongs in the room (the owner of an agent session in it, or a user invited to it). Rooms with no live agent stay open.
- 0052031: Magic-link redemption no longer creates an application's first Application Roles row, so an application open to everyone stays open; an allowlisted application still gets the invited role once. The role lookup filter is escaped. Backport of the #3537 part of #6295.
- fade0f4: REST API-key scope checks now run the same check as the GraphQL resolvers: the key is looked up as the system user and a `full_access` key passes. Looking the key up as the key's own user answered 403 "API key not found" on REST writes and views for any user who cannot read `MJ: API Keys`.
- fade0f4: Security hardening sweep: Data Mapper refuses templates that reach JavaScript internals (SSTI defense) and drops nunjucks function globals; HTTP Request action strips credential headers on cross-origin redirects; /media serves only passive content types inline (attachment otherwise) and adds Referrer-Policy: no-referrer; REST transport now enforces API-key scopes (entity:create/update/delete, view:run, view:batch) like GraphQL, including on the entity list route; multi-tenancy header mode rejects requests that omit the tenant header instead of degrading to an unscoped session (admin roles and the system user exempt); MCP server stops accepting API keys from query strings and compares the system key in constant time; CSV export neutralizes leading formula characters in text cells (signed numbers stay as they are); user-search terms refuse structural SQL characters when a UserSearchParamFormatAPI format splices the term outside a string literal.
- 89ea11a: Security fix for multi-tenancy header mode: the tenant identifier is validated at the request boundary (400 on a malformed or repeated header), escaped where the tenant filter is built, and stamped on a per-request copy of the user rather than the shared cached user.
- Updated dependencies [14adf22]
- Updated dependencies [8dcd058]
- Updated dependencies [594c8b1]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [fade0f4]
- Updated dependencies [dc33c7f]
- Updated dependencies [fade0f4]
  - @memberjunction/sql-parser@5.51.6
  - @memberjunction/global@5.51.6
  - @memberjunction/external-change-detection@5.51.6
  - @memberjunction/storage@5.51.6
  - @memberjunction/ai-agents@5.51.6
  - @memberjunction/core-actions@5.51.6
  - @memberjunction/actions-bizapps-social@5.51.6
  - @memberjunction/integration-engine@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/generic-database-provider@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/postgresql-dataprovider@5.51.6
  - @memberjunction/codegen-lib@5.51.6
  - @memberjunction/core-entities-server@5.51.6
  - @memberjunction/ai-agent-manager-actions@5.51.6
  - @memberjunction/ai-agent-manager@5.51.6
  - @memberjunction/ai-engine-base@5.51.6
  - @memberjunction/clustering-engine@5.51.6
  - @memberjunction/computer-use@5.51.6
  - @memberjunction/ai@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/aiengine@5.51.6
  - @memberjunction/tag-engine@5.51.6
  - @memberjunction/tag-engine-base@5.51.6
  - @memberjunction/ai-mcp-client@5.51.6
  - @memberjunction/computer-use-engine@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/ai-bridge-base@5.51.6
  - @memberjunction/ai-bridge-ringcentral@5.51.6
  - @memberjunction/ai-bridge-teams@5.51.6
  - @memberjunction/ai-bridge-twilio@5.51.6
  - @memberjunction/ai-bridge-vonage@5.51.6
  - @memberjunction/ai-bridge-server@5.51.6
  - @memberjunction/remote-browser-base@5.51.6
  - @memberjunction/remote-browser-cdp@5.51.6
  - @memberjunction/remote-browser-selfhost@5.51.6
  - @memberjunction/remote-browser-server@5.51.6
  - @memberjunction/ai-vectordb@5.51.6
  - @memberjunction/ai-vectors-pinecone@5.51.6
  - @memberjunction/ai-vector-sync@5.51.6
  - @memberjunction/api-keys@5.51.6
  - @memberjunction/actions-apollo@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/actions-bizapps-accounting@5.51.6
  - @memberjunction/actions-bizapps-crm@5.51.6
  - @memberjunction/actions-bizapps-formbuilders@5.51.6
  - @memberjunction/actions-bizapps-lms@5.51.6
  - @memberjunction/actions@5.51.6
  - @memberjunction/auth-providers@5.51.6
  - @memberjunction/communication-types@5.51.6
  - @memberjunction/communication-engine@5.51.6
  - @memberjunction/entity-communications-base@5.51.6
  - @memberjunction/entity-communications-server@5.51.6
  - @memberjunction/notifications@5.51.6
  - @memberjunction/communication-ms-graph@5.51.6
  - @memberjunction/communication-sendgrid@5.51.6
  - @memberjunction/component-registry-client-sdk@5.51.6
  - @memberjunction/credentials@5.51.6
  - @memberjunction/doc-utils@5.51.6
  - @memberjunction/encryption@5.51.6
  - @memberjunction/graphql-dataprovider@5.51.6
  - @memberjunction/integration-engine-base@5.51.6
  - @memberjunction/integration-progress-artifacts@5.51.6
  - @memberjunction/integration-schema-builder@5.51.6
  - @memberjunction/lists@5.51.6
  - @memberjunction/livekit-room-server@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/data-context@5.51.6
  - @memberjunction/data-context-server@5.51.6
  - @memberjunction/queue@5.51.6
  - @memberjunction/record-comparison@5.51.6
  - @memberjunction/redis-provider@5.51.6
  - @memberjunction/scheduling-actions@5.51.6
  - @memberjunction/scheduling-engine-base@5.51.6
  - @memberjunction/scheduling-base-types@5.51.6
  - @memberjunction/scheduling-engine@5.51.6
  - @memberjunction/schema-engine@5.51.6
  - @memberjunction/search-engine@5.51.6
  - @memberjunction/server-extensions-core@5.51.6
  - @memberjunction/templates@5.51.6
  - @memberjunction/testing-engine@5.51.6
  - @memberjunction/testing-engine-base@5.51.6
  - @memberjunction/version-history@5.51.6
  - @memberjunction/esignature@5.51.6
  - @memberjunction/interactive-component-types@5.51.6
  - @memberjunction/ai-provider-bundle@5.51.6
  - @memberjunction/config@5.51.6
  - @memberjunction/lists-base@5.51.6
  - @memberjunction/sql-dialect@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [1db5794]
- Updated dependencies [5115043]
  - @memberjunction/api-keys@5.51.5
  - @memberjunction/core@5.51.5
  - @memberjunction/generic-database-provider@5.51.5
  - @memberjunction/ai-agent-manager-actions@5.51.5
  - @memberjunction/ai-agent-manager@5.51.5
  - @memberjunction/ai-agents@5.51.5
  - @memberjunction/ai-engine-base@5.51.5
  - @memberjunction/clustering-engine@5.51.5
  - @memberjunction/computer-use@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/aiengine@5.51.5
  - @memberjunction/tag-engine@5.51.5
  - @memberjunction/tag-engine-base@5.51.5
  - @memberjunction/ai-mcp-client@5.51.5
  - @memberjunction/computer-use-engine@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/ai-bridge-base@5.51.5
  - @memberjunction/ai-bridge-ringcentral@5.51.5
  - @memberjunction/ai-bridge-teams@5.51.5
  - @memberjunction/ai-bridge-twilio@5.51.5
  - @memberjunction/ai-bridge-vonage@5.51.5
  - @memberjunction/ai-bridge-server@5.51.5
  - @memberjunction/remote-browser-base@5.51.5
  - @memberjunction/remote-browser-cdp@5.51.5
  - @memberjunction/remote-browser-selfhost@5.51.5
  - @memberjunction/remote-browser-server@5.51.5
  - @memberjunction/ai-vectordb@5.51.5
  - @memberjunction/ai-vectors-pinecone@5.51.5
  - @memberjunction/ai-vector-sync@5.51.5
  - @memberjunction/actions-apollo@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/actions-bizapps-accounting@5.51.5
  - @memberjunction/actions-bizapps-crm@5.51.5
  - @memberjunction/actions-bizapps-formbuilders@5.51.5
  - @memberjunction/actions-bizapps-lms@5.51.5
  - @memberjunction/actions-bizapps-social@5.51.5
  - @memberjunction/core-actions@5.51.5
  - @memberjunction/actions@5.51.5
  - @memberjunction/auth-providers@5.51.5
  - @memberjunction/codegen-lib@5.51.5
  - @memberjunction/communication-types@5.51.5
  - @memberjunction/communication-engine@5.51.5
  - @memberjunction/entity-communications-base@5.51.5
  - @memberjunction/entity-communications-server@5.51.5
  - @memberjunction/notifications@5.51.5
  - @memberjunction/communication-ms-graph@5.51.5
  - @memberjunction/communication-sendgrid@5.51.5
  - @memberjunction/component-registry-client-sdk@5.51.5
  - @memberjunction/credentials@5.51.5
  - @memberjunction/doc-utils@5.51.5
  - @memberjunction/encryption@5.51.5
  - @memberjunction/external-change-detection@5.51.5
  - @memberjunction/graphql-dataprovider@5.51.5
  - @memberjunction/integration-engine@5.51.5
  - @memberjunction/integration-engine-base@5.51.5
  - @memberjunction/integration-schema-builder@5.51.5
  - @memberjunction/interactive-component-types@5.51.5
  - @memberjunction/lists@5.51.5
  - @memberjunction/livekit-room-server@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/core-entities-server@5.51.5
  - @memberjunction/data-context@5.51.5
  - @memberjunction/data-context-server@5.51.5
  - @memberjunction/queue@5.51.5
  - @memberjunction/storage@5.51.5
  - @memberjunction/postgresql-dataprovider@5.51.5
  - @memberjunction/record-comparison@5.51.5
  - @memberjunction/redis-provider@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/scheduling-actions@5.51.5
  - @memberjunction/scheduling-engine-base@5.51.5
  - @memberjunction/scheduling-engine@5.51.5
  - @memberjunction/schema-engine@5.51.5
  - @memberjunction/search-engine@5.51.5
  - @memberjunction/server-extensions-core@5.51.5
  - @memberjunction/templates@5.51.5
  - @memberjunction/testing-engine@5.51.5
  - @memberjunction/testing-engine-base@5.51.5
  - @memberjunction/version-history@5.51.5
  - @memberjunction/esignature@5.51.5
  - @memberjunction/ai-provider-bundle@5.51.5
  - @memberjunction/ai@5.51.5
  - @memberjunction/config@5.51.5
  - @memberjunction/integration-progress-artifacts@5.51.5
  - @memberjunction/lists-base@5.51.5
  - @memberjunction/global@5.51.5
  - @memberjunction/sql-dialect@5.51.5
  - @memberjunction/sql-parser@5.51.5
  - @memberjunction/scheduling-base-types@5.51.5

## 5.51.4

### Patch Changes

- 4349a70: Cache-invalidation events no longer carry row data unless the deployment opts in, and the consumers that needed that row now re-read it through an access-controlled path.

  The `cacheInvalidation` subscription is delivered to every connected client with no per-user filter, and both publish sites attached the full row (`JSON.stringify(entity.GetAll())`) to every save. Row-level security and any consumer-side scoping apply on the read path, which a push bypasses — so every signed-in session received the contents of rows it had no right to read.

  **Server.** `recordData` is populated only for entities named in the new `cacheSettings.recordDataBroadcastEntities`, default `[]`. `['*']` restores the previous behaviour wholesale. `EntityName` and `PrimaryKeyValues` still broadcast unconditionally — they disclose nothing a client cannot already derive, and they are what tells a consumer _which_ record changed.

  **Core.** New `ResolveEntityEventRow(event, provider?, contextUser?)` and `ResolveEntityEventKey(event)`. The first returns the row from the live entity (local events), from `recordData` (allowlisted entities), or by re-reading that one record by primary key through the provider — as the signed-in user, so the server decides what comes back. A session that may not read the record gets `null` rather than an exception or someone else's data. The second reads identity from the primary key, which is always present.

  **Consumers.** `ConversationEngine` hydrates once in its already-async event dispatcher and passes the row to its five handlers, which stay synchronous; identity now comes from the primary key, so a conversation delete and a project delete need no row at all. The dispatcher asks `EntityEventRowIsFree(event)` first — a row that is already in hand, from the live entity or from allowlisted `recordData`, is never worth skipping, and the per-entity skips below it are about avoiding THE READ. The AI Agent Run form resolves `Status` the same way, behind its id match; `AgentRunID` on a step cannot be gated that way (it is the foreign key being matched), so while that form is open on a Running agent every step save in the deployment costs it one keyed read, bounded by the run's lifetime. The Form Builder cockpit resolves `Name` only after its id match has already missed. A conversation whose re-read comes back null — refused, gone, or failed — is left as it was rather than handed to `SetMany`, and a remote delete on the detail path no longer re-reads a row that is guaranteed gone.

  **Cost, stated plainly for whoever sets the allowlist.** `BaseEngine` is unchanged in code and is the broadest behavioural change here: it applies a remote save in place only when `recordData` is present, so with the default `[]` every remote save of an `AutoRefresh` entity falls through to a full `RunView` reload of each matching config (`LoadSingleConfig(..., bypassCache=true)`), not a keyed read. Remote deletes still apply in place from the primary key. Engine-cached reference entities that every signed-in user may read are the ones worth listing.

  Without the consumer half, defaulting `recordDataBroadcastEntities` to `[]` would have made `ConversationEngine`'s remote handling a silent no-op — including the eviction whose own comment warns that a warm cache "would keep serving without this row forever".

- ef7738f: The `cacheInvalidation` subscription no longer tells a subscriber the key of a record they could not read. A session whose every read of an entity goes through a row-level security filter now receives the entity, the action and the time only, with no key and no row data, which the client already treats as a whole-entity invalidation; a session with an unfiltered read keeps the key, as before. The entity-level filter is unchanged (#5241).
- 4fe6b23: `BaseEntityResult.CompleteMessage` now renders a `ValidationErrorInfo` as its prose instead of as a JSON blob.

  The getter mapped its `Errors` array with `err.message || JSON.stringify(err)` — **lowercase** `message` — while MJ's own `ValidationErrorInfo` carries **`Message`**. Every validation error therefore fell through to the JSON fallback, and `CompleteMessage` is what the server hands the client on a failed save (`ResolverBase`'s write-refusal throws put it in the `GraphQLError`; `SaveEntityGraphOperation` puts it in `ErrorMessage`). So a carefully-worded refusal written in a subclass's `ValidateAsync()` — or MJ core's own `EntityField.Validate()` — reached the user as `{"Source":"Name","Message":"Name cannot be longer than 50 characters…","Value":"…the entire rejected value…","Type":"Failure"}`.

  Both readers are fixed through one shared helper, `BaseEntityResult.ErrorText()` (`Message` → `message` → JSON): the `Errors` array and the single `Error` property, which carried the same lowercase-only assumption. The JSON fallback is kept for a shape with neither field, so nothing that used to say something now says nothing.

  A second, independent half of the same user-visible failure is fixed alongside it: only `ResolverBase.CreateRecord` read `CompleteMessage`. `UpdateRecord` and `DeleteRecord` read the bare `Message`, which a validation refusal leaves `null` — so the `?? 'Unknown error'` fallback fired and the reason was discarded entirely. The same rule on the same entity therefore explained itself on a create and said "Unknown error" on an update. Both now read `CompleteMessage`, which is a strict superset of `Message` and still yields `undefined` when there is nothing to say, so the fallback still fires rather than showing a blank error.

- 5f9df91: Security: auto-provisioned users no longer get the `Developer` role by default (#4260)

  `DEFAULT_SERVER_CONFIG.userHandling.newUserRoles` shipped as `['UI', 'Developer']`. On the baseline seed the `Developer` role holds unfiltered `CanUpdate` on 439 of the database's 446 entities, `MJ: Users` among them — where `AllowUpdateAPI` is true and both `Type` and `Name` are updatable fields, with no row-level filter scoping the grant to the caller's own row.

  Every gate in the chain passed: the config default assigned the role, `EntityPermission` granted Update, the entity and field `AllowUpdateAPI` flags allowed it, `BaseEntity.CheckPermissions` passed, and CodeGen had already issued `GRANT EXECUTE ON __mj.spUpdateUser TO cdp_Developer`. So anyone who obtained an account through JWT auto-provisioning or a magic-link redeem could write **any** row of `MJ: Users`, including setting their own `Type` to `'Owner'` — the column MJ's superuser checks read. That is privilege escalation from "can obtain a token from the configured IdP" to "platform Owner".

  This mattered on more than a bare install. `loadConfig()` deep-merges via `mergeConfigs`, so a host writing a _partial_ `userHandling` block inherited this array — the Zod `.default([])` never fired, because the key was never absent after the merge. The shipped default was the effective posture of every deployment that did not name `newUserRoles` explicitly.

  **The default is now `['UI']`**, the seeded end-user role: conversations, views, dashboards, artifacts, settings — and no write on `MJ: Users`. The same correction is applied to the `README` example and the in-repo `MJCLI` reference config, both of which are copied into real deployments.

  **Upgrade impact.** No migration, and no change for a host that sets `newUserRoles` explicitly. If you relied on the default to give new users developer-level access, set it yourself:

  ```js
  userHandling: {
    newUserRoles: ["UI", "Developer"];
  }
  ```

  Do that only where you're comfortable granting every such identity broad data-plane write across ~439 entities — the guard described below stops it from making them a platform Owner, but the underlying `Developer`/`Integration` update grant is otherwise unfiltered.

  **Re-adding `Developer` is no longer an escalation risk, but is still inadvisable.** It does not reopen the `MJ: Users` privilege escalation described above: `@memberjunction/core-entities-server` ships a server-side guard on `MJ: Users` in this same release (see the `user-elevation-guard` changeset) that refuses privilege-elevating writes — create, delete, and changing `Type`, `Name`, or another user's row — for **any** caller whose `Type` is not `'Owner'`. That guard is role-blind: it holds whatever `newUserRoles` names, `Developer` and `Integration` included, and for custom roles this changeset never anticipated.

  What it does still hand out is broad data-plane access. `Developer` and `Integration` hold unfiltered `CanUpdate` on 439 of the database's 446 entities. That grant is unchanged here — narrowing it is a behavioural change for existing hosts, needs its own migration, and is tracked separately. It is the real reason not to give either role to every auto-provisioned user.

- a959528: security: refuse ad-hoc SQL for scope-limited sessions, and escape the filters `ResolverBase` builds itself

  **Ad-hoc SQL (`AdhocQueryResolver.ExecuteAdhocQuery`).** The resolver runs a raw `SELECT` on the read-only pool — it does not go through `RunView`, entity permissions, or row-level security, so the per-session confinement a magic-link principal relies on (expressed as `{{ScopeResourceID}}` / `{{ScopeResourceType}}` RLS tokens substituted on the entity-read path) does not exist on this path at all. An anonymous magic-link guest or a resource-scoped magic-link session could therefore read the whole database outside its granted scope. Those principals are now refused before a data source is acquired, via a new `IsScopeLimitedPrincipal` predicate exported from `@memberjunction/server`. Ordinary authenticated users — the intended consumers, via `GraphQLDataProvider` — are unaffected.

  **`ResolverBase` filter building.** `findBy` (reachable through `UserByEmail`, `FileByName`, `UserViewsByName` and the other by-value resolvers) and the inline view-name lookup in `RunViewByNameGeneric` interpolated client-supplied values into `ExtraFilter` without escaping. `ExtraFilter` is screened by `SQLExpressionValidator`, which blocks stacked statements, `UNION`, comments and `WAITFOR`, so the residual exposure was a same-clause boolean tautology rather than arbitrary SQL — now closed with `EscapeSQLString`. `findBy`'s unquoted slot (numeric and boolean fields, where there is no quote to escape and a string value would simply _be_ SQL) now rejects anything that is not a real number or boolean instead of interpolating it.

- d120f2e: Security: the `RunAction` mutation now authorizes each action. Scope-limited sessions (magic-link and widget guests, resource-scoped links) are refused. An Owner may run any action. Any other user needs a role that holds an authorization linked to the action through `MJ: Action Authorizations`; an inactive or denied linked authorization grants nothing, even through its parent. The links, the authorizations and their role grants are all read from the request's provider. An action with no such link runs only when the class that runs it declares `BaseAction.AuthorizesCaller` itself (the Database Designer and interactive-form actions do); a subclass does not inherit the marker. The client can no longer switch off the action execution log (`SkipActionLog` is ignored).

  `Calculate Expression` now evaluates with a number-only math parser (mathjs 15.2.0) and an allowlist of operators, functions and constants instead of `new Function`, and `Conditional` evaluates with `SafeExpressionEvaluator`. `Run Ad-hoc Query` applies the same checks as `ExecuteAdhocQuery`: it refuses scope-limited sessions, runs only on the read-only database login, and its SQL must pass `ExecuteAdhocQuery`'s table check and timeout limit. MJServer registers both with the action engine at startup (`ActionEngineServer.SetReadOnlyProviderFactory`, `SetAdhocSQLAuthorizer`). Each can be registered once, and a second registration throws. Without them the action refuses.

- 05a3b17: Security: the SQL screens now read quotes, identifiers and comments the way the database does. A new dialect-aware scanner, `ScanSQLForScreening` in `@memberjunction/global`, replaces the regex behind `StripSQLStringLiterals`. It understands T-SQL `[…]` identifiers, double-quoted identifiers, `''` escapes, PostgreSQL `E'…'` and dollar-quoted strings, and `--` and nested block comments. It rejects text it cannot classify, such as an unterminated literal. Before this change, a quote inside a bracket identifier, a comment, or a PostgreSQL string opened a literal the database never saw, so `ValidateUserProvidedSQLClause` and `SQLExpressionValidator` accepted a stacked statement hidden behind it. Providers now pass their dialect to the clause, aggregate and ad-hoc query screens. `SQLValidationOptions.Dialect` and the optional `dialect` argument of the new `ValidateFullQuery` (`validateFullQuery` stays as a deprecated alias) and of `StripSQLStringLiterals` let other callers do the same. Without a dialect, SQL must pass under both SQL Server and PostgreSQL rules. A RunView user search term is screened as the quote-doubled text that the search SQL splices, so a term such as `O'Leary` is still accepted. A full query must open with the unquoted keyword `SELECT` or `WITH`, compared in ASCII. The GetData resolver screens exactly the text it runs: it trims the query, and it no longer screens a copy in which literal `\n`, `\r` and `\t` sequences are rewritten. A query that passed only because of that rewriting, such as one whose first real line follows a `--` comment ending in a literal `\n`, is now refused.
- d4b1edf: Security (C2): sandbox template rendering, and authorize on-demand template runs.
  - **Sandboxed templates.** `HardenNunjucksRuntime()` (new export of `@memberjunction/templates`) guards the nunjucks parser, code generator, runtime and environment lookups that every nunjucks environment in the process shares, including templates loaded through `include` and `import`. The template engine applies it when it loads and checks it before each render. A template that breaks one of the rules below fails with `TemplateSandboxError`.
    - **Before a template compiles**, `AssertTemplateTreeIsSafe()` (new export) checks its parse tree, because the nunjucks compiler copies template-controlled names into the code it generates. Variable, filter, loop, `set`, macro, import and block names must be plain names (letters, combining marks, digits, connector characters such as `_`, and `$`; filter names can contain dots). A test name, and an extension's registered name and method, must not contain a quote, a backslash or a line break, so `is none` and `is not none` still work. A name that every object inherits (such as `toString` or `constructor`), or `prototype`, must not be used as a dictionary key, a keyword argument, a macro or call-block argument, a `set`, loop, import, macro or block name, or a filter or test name; the code generator also refuses it as a dictionary key or keyword argument. Member reads such as `value.toLocaleString()` are not in this rule; they go through the render-time member check. A called member's name must not contain a backslash or a line break. A loop variable must not reuse an identifier that the generated loop code uses (`context`, `frame`, `runtime`, `env`, `cb`, `next`, `tasks`, `undefined`, ...); a unit test checks this list against the code nunjucks 3.2.4 generates for every kind of loop body, including loops inside macros and blocks. A parse tree may hold only nunjucks nodes, plain values and regular expression literals.
    - **While a template renders**, it can no longer reach `Function` (for example `{{ range.constructor("...")() }}`), `eval`, `Object`, `Reflect`, `globalThis` or `process`, and it can no longer read a member of the render context, an environment, a loader, a frame, a template or a nunjucks module, or get one of them from a lookup or a call. It could use those to run code on the server, or to change the shared environment for later renders. A filter, test or global resolves only to a name the environment registered itself, never to a member that every object inherits; this also covers test names that `select` and `reject` receive while the template renders, which must be text, a number or another simple value, not an object, a function or a symbol. The member names `constructor`, `prototype` and the `__define/lookup Getter/Setter__` accessors read as empty unless they hold an object's own data that is not a function, and `__proto__` always reads as empty, whether the member name is literal or computed while rendering. A bare name resolves only to a template variable, an own key of the render data, or an own environment global, never to an inherited property. A macro or call-block argument that a call leaves out is filled only from a keyword argument of that name that the call itself passes, never from an inherited member, so otherwise it reads as empty; keyword arguments written at a call site must be a plain object literal with ordinary names, and keyword arguments passed as a value are read through a copy of their own keys.
  - **Authorized template runs.** The `RunTemplate` mutation and the `Template.Run` remote operation now refuse scope-limited sessions (anonymous magic-link and widget guests, resource-scoped magic-link sessions) and callers without read permission on `MJ: Templates` and `MJ: Template Contents`, before they load anything. The rule is the new `GetTemplateRunRefusal()` export.

- f761180: Security (C3): the realtime relay no longer takes authority from a session's `Config` JSON, which the session owner can edit through the generic entity API. `ExecuteRealtimeSessionTool` re-checks `CanRun` on the session's target agent for the caller on every call. The co-agent, prompt, step and paused run ids in `Config` are used only when they are records of the session at the time of use (new `SessionRunIDVerifier`, which reads the database on every use and keeps no result), on the relay, prompt-run mirror, close and remote-browser goal paths. `BaseAgent` rejects a `lastRunId` that is not a UUID before it reaches a filter.
- 6140c8f: Close stacked-SQL injection through RunView `Aggregates[].expression`. The provider no longer runs a caller's aggregate text. Each expression must be a single aggregate function call over the entity's columns, and the query runs the SQL that the new `CheckAggregateExpression` (in `@memberjunction/sql-parser`) rebuilds from the checked parse tree, with the dialect's quoting. Any other expression returns a per-aggregate error, and the rows and the other aggregates still load. Some expressions that used to run are now refused: arithmetic or functions around the aggregate call (`SUM(x) + 1`, `ROUND(AVG(x), 2)`, `SUM(x) / COUNT(*)`), `CONVERT` (use `CAST`), window clauses, PostgreSQL `FILTER (WHERE …)` and `EXTRACT`, a backslash inside a quoted string or identifier, and `COUNT_BIG(*)` and `TRY_CAST`, which the parser cannot read. The GraphQL boundary screen that guards ExtraFilter and OrderBy now also screens aggregate expressions. `SQLParser.HasStackedStatements` now reads tokens with the dialect's lexer, so a statement separator after a PostgreSQL `E'…'` string is no longer missed. A column reference in an aggregate resolves by `IdentifierMatches` (new in `@memberjunction/sql-dialect`): a reference that rule does not match to a column is refused, even where the database would resolve it (a look-alike letter such as U+212A KELVIN SIGN never stands in for `k`), and on an entity whose columns differ only by case a reference that is not the exact spelling of one of them is refused. A `LIKE … ESCAPE` clause is refused rather than dropped, a parenthesized `NOT (…)` keeps its grouping in the rebuilt SQL, and the lexer reads a PostgreSQL dollar-quote tag that contains non-ASCII letters.
- bd01671: Record-name lookups (`GetEntityRecordName` / `GetEntityRecordNames`) now bind primary-key values as SQL parameters, accept only the entity's primary-key fields as key names, and apply the acting user's read row filter (role RLS and API-key row filters). The GraphQL resolver no longer looks a name up without an acting user. The protected `DatabaseProviderBase.BuildEntityRecordNameSQL` now takes the acting user and returns the SQL together with its parameter values.
- e9a5530: Security: dataset reads no longer run caller SQL or ignore the caller's permissions. The `GetDatasetByName` and `GetDatasetStatusByName` GraphQL queries now screen every `ItemFilters[].Filter` with the same AST screen as a RunView `ExtraFilter` (one statement, read-only, subqueries only over entity base views the caller can read) and pass the session user to the provider; `GetMultipleDatasetStatusByName` passes it too. With a context user, `GenericDatabaseProvider` now requires read permission on each dataset item's entity, applies the user's read row filter to the item query and its status query, and keys the item's cache slot by that filter. A client filter that fails the provider denylist refuses its item. `MJ_Metadata` stays loadable by every authenticated principal. Dataset rows returned over GraphQL get the same encrypted-field API policy as other read paths. On lts/5, `BaseEngine` reads its datasets without a context user on every load, so a shared engine is never narrowed to the permissions of the user whose request refreshed it.
- d59ca3f: Data Context Items of type `sql` no longer run caller-written SQL unchecked (security C7).
  - **`GetDataContextData` / `GetDataContextItemData`.** A data context's SQL items now run only for its owner or an administrator (Owner-type user), never for a scope-limited (magic-link) session, and only on the read-only provider. The read-write pool is never used for them. Before it runs, each item's SQL must pass the checks `ExecuteAdhocQuery` applies: a single read statement (`RenderPipeline` with `RequireReadStatement`) whose every table is an entity base view the caller may read in full. Both queries reject an ID that is not a UUID, and items now load for the calling user.
  - **Per-item results.** A SQL item that may not run is refused on its own. `GetDataContextData` still loads the other items and returns one entry per item, in item order, in `Results` (the data, or null) and `ErrorMessages` (null, or the reason). `Success` is true, and `ErrorMessages` null, only when every item loaded, so a client that treats `Success: false` as an error still sees one.
  - **`DataContextItemServer.LoadFromSQL`** runs the item's SQL through the data source's `RunQuery({ SQL })` ad-hoc path for the context user. It refuses a raw connection pool, a missing context user, and an item with no SQL. `mssql` is no longer used.
  - **`MJ: Data Context Items`.** A new server entity class, `MJDataContextItemEntityServer`, lets only an Owner-type user save an item that is a SQL item or holds SQL text: create it, change any of its fields, or move it. It reads the item's values, not which fields changed. It applies the same rule to `ReplayOnly` saves, which skip `Validate()`.
  - **`UpdateMJDataContextItem` always loads the stored row.** `ResolverBase.UpdateRecord` now always loads the stored row for `MJ: Data Context Items`, as it already does for entities that track record changes. Client-supplied `OldValues___` can no longer decide the item's starting state, so a client cannot hide a SQL item by repeating its new values as old ones or by leaving `Type` and `SQL` out.

  Upgrade note:
  - Deployments without a read-only database login (`dbReadOnlyUsername` / `dbReadOnlyPassword`) can no longer run SQL data context items. The other items of a data context still load.
  - Existing SQL items are refused when a non-owner loads them, when their SQL is not a single read over entity base views, or when the ad-hoc path's keyword check refuses it (for example a `REPLACE(` call, which `ExecuteAdhocQuery` already refuses). `GetDataContextItemData` also no longer returns a refused SQL item's cached data.
  - Users who are not Owner-type can no longer edit any field of a SQL item, including its cached data. They can still delete it, or turn it into another type by removing its SQL.

- 714400d: Security: client SQL fragments reach RunView only through the base-view clause screen. The screen moves from MJServer's `ResolverBase` into `@memberjunction/generic-database-provider` as `ClientClauseScreen`, and the provider exposes it as `ScreenClientClause`. It now also guards `RunViewsWithCacheCheck` (which also gets the `view:batch` API-key scope check), every ad-hoc list source by default (client-supplied, from the list and audience actions, or rebuilt from a stored list snapshot), the REST view routes (which also refuse a `ViewEntity` that was not loaded as an entity), and a saved view's stored WhereClause and sort (on save, and again when the view runs). The screen refuses a subquery over an entity the acting user reads under a row filter (role row-level security), the queried entity included, because a subquery reads the base view without it; the ad-hoc SQL screen uses the same rule. Both screens read table references from a walk of the whole parse tree (subqueries in CASE branches, HAVING and window clauses included, and every FROM item even when an alias repeats), refuse SQL whose SELECT keywords the walk does not account for, refuse a table function in FROM unless it is an unqualified built-in that reads only its arguments, and skip only the parse wrapper's own FROM item. `SQLParser.IdentifierAliases` exposes the names a fallback parse renamed, so bracket-quoted CTE names still resolve. The fallback takes those names from a prefix the SQL does not contain and keeps each one a separate token, so every name in that map is one the parser renamed. `SQLParser.IsIdentifierAliasName` reports that name form, and both screens refuse client SQL that uses it. The ad-hoc SQL screen exempts a FROM item as a CTE reference only when it is unqualified (`dbo` counts as a schema), is in the scope of a WITH that declares the name (its own SELECT or an enclosing one; a CTE body sees the CTEs before it, itself on SQL Server, and every CTE of a PostgreSQL WITH RECURSIVE list), and matches by the dialect's identifier rules (case-insensitive on SQL Server; on PostgreSQL unquoted names fold to lower case and quoted names match exactly). The parse-tree walk takes time linear in the size of the parse tree, and the fallback renaming and the forbidden-function check take time linear in the size of the SQL. A schema-qualified table reference, `dbo` included, resolves only to an entity in that schema. Client clauses may no longer call the functions the dialect forbids in caller SQL (`CallerSQLForbiddenFunctions`), and that shared list now also covers `pg_sleep*` on PostgreSQL and `OPENXML` on SQL Server. Only an Owner-type user may create or change a view with `CustomWhereClause` enabled; such a view's WhereClause is the one stored clause the screen leaves out. On PostgreSQL the screen reads `[Name]` bracket identifiers as the PostgreSQL provider does. Every RunView caller also gets a bracket- and `E''`-aware check that refuses statement separators and comments in filter, sort and search fragments, and a view ID is spliced into SQL only when it is a GUID. A stacked statement hidden from the keyword denylist by a quote inside a bracket identifier no longer reaches the database on these paths.
- adf661f: Security (C9): a client filter fragment must now be one balanced SQL expression, read the way the database reads it, so it cannot close the parentheses the server wraps it in and take server-side row filters out of force. Text the lexer cannot read with certainty is refused.
  - **`IsBalancedSQLFragment` (sql-parser).** Reads a WHERE fragment with the dialect's lexer and refuses it when it closes a parenthesis it did not open, leaves one open, ends inside an unterminated string literal, quoted identifier or comment, contains `;`, or contains a comment (allowed only with the new `AllowComments` option, which the provider uses for admin-written custom view WhereClauses). On PostgreSQL it also refuses characters outside ASCII outside string literals and quoted identifiers, dollar-quoted strings and any other `$` outside a name, an escape string followed by another string literal, and a string placed directly after a name containing `@` or `#` (or a number ending in `e`).
  - **`SplitTopLevelAndTerms` (sql-parser).** Splits a fragment at its top-level ANDs (not inside parentheses, CASE … END or a BETWEEN, and on PostgreSQL not inside a SQL Server-style `[…]` name), or returns `null` when it has a top-level OR.
  - **`LexSQL` (sql-parser).** A `--` line comment now ends at a CR as well as an LF, as on SQL Server and PostgreSQL.
  - **MJServer boundary screen.** `assertClientClauseUsesEntityBaseViews` checks the fragment on its own before its wrapped parse, so `1=1) OR (1=1` is refused for `ExtraFilter`, `OrderBy` and `OverrideExcludeFilter` on `RunDynamicView`, `RunViews`, `RunViewByID` and `RunViewByName`. It also refuses a backslash inside a quoted string or identifier, because the screen's parser reads `\'` inside a plain literal as an escaped quote where SQL Server and PostgreSQL do not.
  - **Provider WHERE assembly.** `GenericDatabaseProvider` checks `ExtraFilter`, `OverrideExcludeFilter` and a stored view's rendered `WhereClause` with its own dialect before splicing them next to row-level security (which also carries guest scope), on every RunView path including the cache check in `RunViewsWithCacheCheck`. When the platform rewrite (`TransformExternalSQLClause`) changes an `ExtraFilter` made of top-level AND terms, the new `PrepareExtraFilterSQL` rewrites, checks and parenthesizes each term on its own, so a predicate a PreRunView hook ANDed on stays a separate term. New protected helpers: `AssertClauseBalanced`, `PrepareExtraFilterSQL`.
  - **Multi-tenancy hook.** `createTenantPreRunViewHook` refuses a filter that fails the check and builds `(<ExtraFilter>) AND (<tenant predicate>)`, with the tenant predicate in its own parentheses.

- 3fa4b09: Security hardening across the data layer: escape/validate composite-key values before SQL interpolation, enforce CanRead on subquery/ad-hoc query entity targets, SELECT-only validation on GetData, bracket-safe SQL Server identifier quoting, and JSON-safe codegen description emission.
- f324af2: Saved queries, ad-hoc SQL and composed queries now render and run correctly on SQL Server and PostgreSQL in the shapes that previously failed or returned the wrong rows.
  - **Row caps and paging.** A query's own `TOP` / `LIMIT` / `OFFSET … FETCH` is kept: when the caller also passes `MaxRows`, the smaller wins and `TotalRowCount` follows. CTEs, `WITH RECURSIVE`, query hints, `SELECT DISTINCT`, set operations, `TOP PERCENT` / `WITH TIES` and SQL the parser cannot read are paged and capped by editing the statement in place, or as a derived table, instead of being rewritten from the syntax tree. Ad-hoc SQL with `MaxRows` is paged in the database instead of fetching every row. A requested cap that cannot be applied is logged; paging a `FOR JSON` / `FOR XML` query fails with an error that says so.
  - **Composition.** A dependency's trailing `;`, SQL Server `OPTION (…)` hints, template tags (`{% if %}` and similar) and doubled quotes in static values now compose correctly. The real composition token is resolved, not a copy in a comment or string literal. Composing into an outer `WITH` / `WITH RECURSIVE` produces one valid clause, and a dependency CTE that shares a name with one of the outer query's CTEs is renamed instead of declared twice. A query that references the same dependency twice saves one dependency row.
  - **PostgreSQL.** Pools get the `statement_timeout` and `idle_in_transaction_session_timeout` that match SQL Server's request timeout. Caller-supplied SQL runs in a rolled-back read-only transaction, and the read-only provider gets its own pool on the read-only login. Column references are read as names, and comment stripping no longer breaks dollar-quoted and `E''` strings.
  - **Caller-supplied SQL** must be a single read query. Ad-hoc SQL over GraphQL (`ExecuteAdhocQuery`) now runs through the read-only provider's own ad-hoc path, so it works on PostgreSQL too and pages the same way everywhere. `RunQueryParams.TimeoutSeconds` (ad-hoc SQL) and `ExecuteSQLOptions.timeoutMs` set a per-call limit that the database enforces: the request is cancelled on SQL Server, and `statement_timeout` applies on PostgreSQL. That limit can shorten the server's own limit but never lengthen it.
  - **What caller-supplied SQL may call.** Ad-hoc SQL, `TestQuerySQL` and query specs are refused when they call a function that runs SQL given as a string, or reads files or other databases (on PostgreSQL `query_to_xml` and its family, `ts_stat` and `ts_rewrite`, `dblink`, the server-file and large-object functions, and server-administration functions; on SQL Server `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE` and the trace and audit file readers). The list is the new `SQLDialect.CallerSQLForbiddenFunctions`. On PostgreSQL, advisory locks taken by such SQL are released before its connection returns to the pool, and MJAPI warns at startup when the read-only login can read base tables or server files.
  - **Dialects.** The rendering pipeline reads `SQLDialect` members (`SelectListPagingOrderBy`, `PagingRequiresOrderBy`, `QueryHintKeyword`, `SupportsEscapeStringLiterals`, `SupportsDollarQuotedStrings`, `StringLiteralPrefix`, `EscapeLikePattern`, `BooleanParameterValue`) instead of checking the platform name, so a new dialect declares its behaviour in one class.
  - **Text filters.** `sqlString` / `sqlIn` keep non-ASCII text on SQL Server, and the LIKE filters escape `[` (SQL Server) and `\` (PostgreSQL). SQL Server bracket-quoted identifiers escape `]`.
  - `RunQueryParams.MaxRows` documents that there is no default row limit, and that `MaxRows` limits the rows returned, not the work the database does.

- 4dc13db: Bind `statusUpdates` push-subscription delivery to the authenticated connection identity (fixes a session-hijack, B49).

  The `statusUpdates` GraphQL subscription filtered only on the client-supplied `sessionId` (`payload.sessionId === args.sessionId`) and never checked it against the subscriber's authenticated identity. Because `sessionId` is a client-generated (per-tab) UUID persisted in browser storage, a subscriber who obtained another user's `sessionId` would receive their pushes (agent-run progress, MCP/test/remote-browser progress, notifications).

  **Fix:** every push now carries the authenticated owner's user ID, and the subscription filter additionally requires it to match the subscriber CONNECTION's server-authenticated identity (`context.userPayload.userRecord.ID`, established once at WS connect and refreshed on token expiry). `sessionId` still routes a push to the right browser tab, but is no longer the trust anchor — knowing it is no longer sufficient. The filter fails closed (missing owner or connection identity → no delivery).

  **Centralized so it can't regress:** all ~22 publish sites now route through a single `publishStatusUpdate(pubSub, { sessionId, ownerUserId, message })` helper (resolvers via the new `ResolverBase.PublishStatusUpdate` wrapper; non-resolver services/heartbeat call the helper directly). `ownerUserId` is a **required** field, so the compiler rejects any publish that omits identity — a future publisher physically cannot forget it. Also normalized three previously-malformed publishes that sent no `sessionId`. The security-critical filter is unit-tested in isolation.

  `ownerUserId` is used only server-side by the filter and is deliberately not exposed on the client-facing `PushStatusNotification` (no user IDs leak to subscribers).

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
- Updated dependencies [e26ad53]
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
- Updated dependencies [5f9df91]
  - @memberjunction/ai-agents@5.51.4
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/ai-vector-sync@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/redis-provider@5.51.4
  - @memberjunction/graphql-dataprovider@5.51.4
  - @memberjunction/sql-dialect@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/core-actions@5.51.4
  - @memberjunction/core-entities-server@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/templates@5.51.4
  - @memberjunction/actions@5.51.4
  - @memberjunction/generic-database-provider@5.51.4
  - @memberjunction/sql-parser@5.51.4
  - @memberjunction/data-context-server@5.51.4
  - @memberjunction/lists@5.51.4
  - @memberjunction/codegen-lib@5.51.4
  - @memberjunction/postgresql-dataprovider@5.51.4
  - @memberjunction/ai-agent-manager@5.51.4
  - @memberjunction/scheduling-engine@5.51.4
  - @memberjunction/testing-engine@5.51.4
  - @memberjunction/ai-agent-manager-actions@5.51.4
  - @memberjunction/ai-engine-base@5.51.4
  - @memberjunction/clustering-engine@5.51.4
  - @memberjunction/computer-use@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/aiengine@5.51.4
  - @memberjunction/tag-engine@5.51.4
  - @memberjunction/tag-engine-base@5.51.4
  - @memberjunction/ai-mcp-client@5.51.4
  - @memberjunction/computer-use-engine@5.51.4
  - @memberjunction/ai-bridge-base@5.51.4
  - @memberjunction/ai-bridge-ringcentral@5.51.4
  - @memberjunction/ai-bridge-teams@5.51.4
  - @memberjunction/ai-bridge-twilio@5.51.4
  - @memberjunction/ai-bridge-vonage@5.51.4
  - @memberjunction/ai-bridge-server@5.51.4
  - @memberjunction/remote-browser-base@5.51.4
  - @memberjunction/remote-browser-cdp@5.51.4
  - @memberjunction/remote-browser-selfhost@5.51.4
  - @memberjunction/remote-browser-server@5.51.4
  - @memberjunction/ai-vectordb@5.51.4
  - @memberjunction/ai-vectors-pinecone@5.51.4
  - @memberjunction/api-keys@5.51.4
  - @memberjunction/actions-apollo@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/actions-bizapps-accounting@5.51.4
  - @memberjunction/actions-bizapps-crm@5.51.4
  - @memberjunction/actions-bizapps-formbuilders@5.51.4
  - @memberjunction/actions-bizapps-lms@5.51.4
  - @memberjunction/actions-bizapps-social@5.51.4
  - @memberjunction/auth-providers@5.51.4
  - @memberjunction/communication-types@5.51.4
  - @memberjunction/communication-engine@5.51.4
  - @memberjunction/entity-communications-base@5.51.4
  - @memberjunction/entity-communications-server@5.51.4
  - @memberjunction/notifications@5.51.4
  - @memberjunction/communication-ms-graph@5.51.4
  - @memberjunction/communication-sendgrid@5.51.4
  - @memberjunction/component-registry-client-sdk@5.51.4
  - @memberjunction/credentials@5.51.4
  - @memberjunction/doc-utils@5.51.4
  - @memberjunction/encryption@5.51.4
  - @memberjunction/external-change-detection@5.51.4
  - @memberjunction/integration-engine@5.51.4
  - @memberjunction/integration-engine-base@5.51.4
  - @memberjunction/integration-schema-builder@5.51.4
  - @memberjunction/interactive-component-types@5.51.4
  - @memberjunction/livekit-room-server@5.51.4
  - @memberjunction/data-context@5.51.4
  - @memberjunction/queue@5.51.4
  - @memberjunction/storage@5.51.4
  - @memberjunction/record-comparison@5.51.4
  - @memberjunction/scheduling-actions@5.51.4
  - @memberjunction/scheduling-engine-base@5.51.4
  - @memberjunction/schema-engine@5.51.4
  - @memberjunction/search-engine@5.51.4
  - @memberjunction/server-extensions-core@5.51.4
  - @memberjunction/testing-engine-base@5.51.4
  - @memberjunction/version-history@5.51.4
  - @memberjunction/esignature@5.51.4
  - @memberjunction/ai-provider-bundle@5.51.4
  - @memberjunction/ai@5.51.4
  - @memberjunction/integration-progress-artifacts@5.51.4
  - @memberjunction/scheduling-base-types@5.51.4
  - @memberjunction/config@5.51.4
  - @memberjunction/lists-base@5.51.4

## 5.51.3

### Patch Changes

- 3231af9: fix(server): correct the cache-refresh interval unit — the metadata cache was refreshing every ~50 hours instead of the configured 3 minutes. `databaseSettings.metadataCacheRefreshInterval` is milliseconds (default 180000 = 3 min), but MJServer passed it undivided into `SQLServerProviderConfigData`'s `checkRefreshIntervalSeconds` argument (seconds), and `SQLServerDataProvider` then scheduled `setInterval(RefreshIfNeeded, CheckRefreshIntervalSeconds * 1000)` → 180000 × 1000 ≈ 50 h, so the metadata cache effectively never auto-refreshed (the likely root cause of "stale metadata until MJAPI restart"). Fix (both required together): divide by 1000 at the two `MJServer/src/index.ts` call sites (matching the already-correct PostgreSQL siblings), and multiply `CheckRefreshIntervalSeconds` by 1000 where it is passed to `UserCache.Instance.Refresh` in `SQLServerDataProvider/src/config.ts` (that parameter is milliseconds) — otherwise fixing only the first half would make the user cache hammer the DB every 180 ms. After both, the metadata and user caches each refresh every 3 minutes, as configured.
- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [b82415e]
- Updated dependencies [21b5425]
- Updated dependencies [896268b]
- Updated dependencies [896268b]
- Updated dependencies [d492f0c]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/generic-database-provider@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/graphql-dataprovider@5.51.3
  - @memberjunction/codegen-lib@5.51.3
  - @memberjunction/postgresql-dataprovider@5.51.3
  - @memberjunction/credentials@5.51.3
  - @memberjunction/ai-engine-base@5.51.3
  - @memberjunction/ai-agent-manager-actions@5.51.3
  - @memberjunction/ai-agent-manager@5.51.3
  - @memberjunction/ai-agents@5.51.3
  - @memberjunction/clustering-engine@5.51.3
  - @memberjunction/computer-use@5.51.3
  - @memberjunction/aiengine@5.51.3
  - @memberjunction/tag-engine@5.51.3
  - @memberjunction/tag-engine-base@5.51.3
  - @memberjunction/ai-mcp-client@5.51.3
  - @memberjunction/computer-use-engine@5.51.3
  - @memberjunction/ai-bridge-base@5.51.3
  - @memberjunction/ai-bridge-ringcentral@5.51.3
  - @memberjunction/ai-bridge-teams@5.51.3
  - @memberjunction/ai-bridge-twilio@5.51.3
  - @memberjunction/ai-bridge-vonage@5.51.3
  - @memberjunction/ai-bridge-server@5.51.3
  - @memberjunction/remote-browser-base@5.51.3
  - @memberjunction/remote-browser-cdp@5.51.3
  - @memberjunction/remote-browser-selfhost@5.51.3
  - @memberjunction/remote-browser-server@5.51.3
  - @memberjunction/ai-vectordb@5.51.3
  - @memberjunction/ai-vectors-pinecone@5.51.3
  - @memberjunction/ai-vector-sync@5.51.3
  - @memberjunction/api-keys@5.51.3
  - @memberjunction/actions-apollo@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/actions-bizapps-accounting@5.51.3
  - @memberjunction/actions-bizapps-crm@5.51.3
  - @memberjunction/actions-bizapps-formbuilders@5.51.3
  - @memberjunction/actions-bizapps-lms@5.51.3
  - @memberjunction/actions-bizapps-social@5.51.3
  - @memberjunction/core-actions@5.51.3
  - @memberjunction/actions@5.51.3
  - @memberjunction/auth-providers@5.51.3
  - @memberjunction/communication-types@5.51.3
  - @memberjunction/communication-engine@5.51.3
  - @memberjunction/entity-communications-base@5.51.3
  - @memberjunction/entity-communications-server@5.51.3
  - @memberjunction/notifications@5.51.3
  - @memberjunction/communication-ms-graph@5.51.3
  - @memberjunction/communication-sendgrid@5.51.3
  - @memberjunction/component-registry-client-sdk@5.51.3
  - @memberjunction/doc-utils@5.51.3
  - @memberjunction/encryption@5.51.3
  - @memberjunction/external-change-detection@5.51.3
  - @memberjunction/integration-engine@5.51.3
  - @memberjunction/integration-engine-base@5.51.3
  - @memberjunction/integration-schema-builder@5.51.3
  - @memberjunction/interactive-component-types@5.51.3
  - @memberjunction/lists@5.51.3
  - @memberjunction/livekit-room-server@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/core-entities-server@5.51.3
  - @memberjunction/data-context@5.51.3
  - @memberjunction/data-context-server@5.51.3
  - @memberjunction/queue@5.51.3
  - @memberjunction/storage@5.51.3
  - @memberjunction/record-comparison@5.51.3
  - @memberjunction/redis-provider@5.51.3
  - @memberjunction/scheduling-actions@5.51.3
  - @memberjunction/scheduling-engine-base@5.51.3
  - @memberjunction/scheduling-engine@5.51.3
  - @memberjunction/schema-engine@5.51.3
  - @memberjunction/search-engine@5.51.3
  - @memberjunction/server-extensions-core@5.51.3
  - @memberjunction/templates@5.51.3
  - @memberjunction/testing-engine@5.51.3
  - @memberjunction/testing-engine-base@5.51.3
  - @memberjunction/version-history@5.51.3
  - @memberjunction/esignature@5.51.3
  - @memberjunction/ai@5.51.3
  - @memberjunction/integration-progress-artifacts@5.51.3
  - @memberjunction/scheduling-base-types@5.51.3
  - @memberjunction/ai-provider-bundle@5.51.3
  - @memberjunction/config@5.51.3
  - @memberjunction/lists-base@5.51.3
  - @memberjunction/sql-dialect@5.51.3

## 5.51.2

### Patch Changes

- 22cb904: fix(server): map GraphQL transport field names onto copies, never onto the cache's own rows

  `ResolverBase` renamed `__mj_*` keys to their `_mj__*` wire aliases by writing onto its
  argument. Those arguments are routinely rows straight out of `findBy`/`RunView` — the server
  cache's own objects, held **by reference** under a reference-sharing storage provider. Preparing
  one GraphQL response therefore rewrote `__mj_CreatedAt` inside the live cache, and because that
  cache is process-wide, a single response left every later read across every worker serving
  transport-shaped rows that `BaseEntity.SetMany` rejects.

  It reached both halves of the transport rename:
  - `MapFieldNamesToCodeNames` (single-record) — every `UserByEmail` / `UserByID` /
    `UserByEmployeeID` call, and every CodeGen-generated single-record resolver whose entity has
    caching enabled.
  - The `RunView` result path — `FieldMapper.MapFields` renames by mutating, and
    `ArrayFilterEncryptedFieldsForAPI` mutates too.

  Both now map onto copies. `MapFieldNamesToCodeNames` shallow-copies its argument up front and
  returns the copy; `ArrayMapFieldNamesToCodeNames` returns a new array of new objects rather than
  mapping in place and handing back the caller's array. Shallow is sufficient — the only post-map
  mutators rename top-level keys and redact scalar fields.

  Behaviour is unchanged for callers: the same transport-shaped result comes back. What changes is
  that the provider's own row objects are no longer written to.

  Extracted from #3425 for the 5.x line; the freeze-on-write half of that PR is deliberately not
  included here, since converting in-place row mutation into a `TypeError` is a behaviour change
  that does not belong in a patch on a certified line.

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/aiengine@5.51.2
  - @memberjunction/ai-agents@5.51.2
  - @memberjunction/scheduling-engine@5.51.2
  - @memberjunction/scheduling-engine-base@5.51.2
  - @memberjunction/ai-agent-manager-actions@5.51.2
  - @memberjunction/ai-agent-manager@5.51.2
  - @memberjunction/ai-engine-base@5.51.2
  - @memberjunction/clustering-engine@5.51.2
  - @memberjunction/computer-use@5.51.2
  - @memberjunction/ai@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/tag-engine@5.51.2
  - @memberjunction/tag-engine-base@5.51.2
  - @memberjunction/ai-mcp-client@5.51.2
  - @memberjunction/computer-use-engine@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/ai-bridge-base@5.51.2
  - @memberjunction/ai-bridge-ringcentral@5.51.2
  - @memberjunction/ai-bridge-teams@5.51.2
  - @memberjunction/ai-bridge-twilio@5.51.2
  - @memberjunction/ai-bridge-vonage@5.51.2
  - @memberjunction/ai-bridge-server@5.51.2
  - @memberjunction/remote-browser-base@5.51.2
  - @memberjunction/remote-browser-cdp@5.51.2
  - @memberjunction/remote-browser-selfhost@5.51.2
  - @memberjunction/remote-browser-server@5.51.2
  - @memberjunction/ai-vectordb@5.51.2
  - @memberjunction/ai-vectors-pinecone@5.51.2
  - @memberjunction/ai-vector-sync@5.51.2
  - @memberjunction/api-keys@5.51.2
  - @memberjunction/actions-apollo@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/actions-bizapps-accounting@5.51.2
  - @memberjunction/actions-bizapps-crm@5.51.2
  - @memberjunction/actions-bizapps-formbuilders@5.51.2
  - @memberjunction/actions-bizapps-lms@5.51.2
  - @memberjunction/actions-bizapps-social@5.51.2
  - @memberjunction/core-actions@5.51.2
  - @memberjunction/actions@5.51.2
  - @memberjunction/auth-providers@5.51.2
  - @memberjunction/codegen-lib@5.51.2
  - @memberjunction/communication-types@5.51.2
  - @memberjunction/communication-engine@5.51.2
  - @memberjunction/entity-communications-base@5.51.2
  - @memberjunction/entity-communications-server@5.51.2
  - @memberjunction/notifications@5.51.2
  - @memberjunction/communication-ms-graph@5.51.2
  - @memberjunction/communication-sendgrid@5.51.2
  - @memberjunction/component-registry-client-sdk@5.51.2
  - @memberjunction/credentials@5.51.2
  - @memberjunction/doc-utils@5.51.2
  - @memberjunction/encryption@5.51.2
  - @memberjunction/external-change-detection@5.51.2
  - @memberjunction/generic-database-provider@5.51.2
  - @memberjunction/graphql-dataprovider@5.51.2
  - @memberjunction/integration-engine@5.51.2
  - @memberjunction/integration-engine-base@5.51.2
  - @memberjunction/integration-progress-artifacts@5.51.2
  - @memberjunction/integration-schema-builder@5.51.2
  - @memberjunction/lists@5.51.2
  - @memberjunction/livekit-room-server@5.51.2
  - @memberjunction/core-entities-server@5.51.2
  - @memberjunction/data-context@5.51.2
  - @memberjunction/data-context-server@5.51.2
  - @memberjunction/queue@5.51.2
  - @memberjunction/storage@5.51.2
  - @memberjunction/postgresql-dataprovider@5.51.2
  - @memberjunction/record-comparison@5.51.2
  - @memberjunction/redis-provider@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/scheduling-actions@5.51.2
  - @memberjunction/scheduling-base-types@5.51.2
  - @memberjunction/schema-engine@5.51.2
  - @memberjunction/search-engine@5.51.2
  - @memberjunction/server-extensions-core@5.51.2
  - @memberjunction/templates@5.51.2
  - @memberjunction/testing-engine@5.51.2
  - @memberjunction/testing-engine-base@5.51.2
  - @memberjunction/version-history@5.51.2
  - @memberjunction/esignature@5.51.2
  - @memberjunction/interactive-component-types@5.51.2
  - @memberjunction/ai-provider-bundle@5.51.2
  - @memberjunction/config@5.51.2
  - @memberjunction/lists-base@5.51.2
  - @memberjunction/sql-dialect@5.51.2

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

- e10a71f: security: harden SQL-filter validation, the OAuth callback handler, API-key lookup, and the new-user domain gate

  **SQL literal stripping (`@memberjunction/global`, `@memberjunction/core`).** Both of MJ's SQL screens — `DatabaseProviderBase.ValidateUserProvidedSQLClause` (which guards `ExtraFilter`, `OrderBy` and `UserSearchString`) and `SQLExpressionValidator` (which guards `Aggregates` and ad-hoc queries) — stripped string literals with a regex that honored **backslash escaping**. SQL Server and PostgreSQL do not treat `\` as an escape, so a payload such as `x = 'a\') ; DROP TABLE Users; --'` was swallowed whole as one "literal" and stripped away before the keyword denylist ran, while the database closed the literal at the real quote and executed the stacked statement. Both screens now share a single `StripSQLStringLiterals` helper that matches SQL-standard doubled-quote (`''`) semantics, and a regression suite in each package pins the behavior.

  **OAuth callback handler (`@memberjunction/server`).** Caller-supplied `connectionId` was interpolated into a raw `ExtraFilter` without escaping; it is now validated as a UUID at the request boundary and escaped at the SQL sink. `frontendReturnUrl` was redirected to after only a URL-parse check, making the callback an open redirect from the trusted MJAPI origin; its origin is now validated against `cors.allowedOrigins` (plus the built-in redirect origins) both when the flow is initiated and when the redirect is issued.

  If you run frontends other than MJExplorer against MJAPI, note that the return-URL allowlist is derived from `cors.allowedOrigins`. Deployments on the default `['*']` are unaffected — every return URL is still allowed. Deployments that have narrowed `cors.allowedOrigins` are mostly self-protecting, since a browser frontend must already be on that list to call `/oauth/initiate` at all, but three cases can now fall back to MJAPI's built-in page instead of returning to the app: a return URL on a _different_ origin than the caller, a server-to-server initiate whose return origin was never CORS-listed, and any proxy setup where the browser-visible origin differs from the configured one (matching is exact on scheme + host + port). Each rejection is logged with the offending URL.

  **API-key lookup (`@memberjunction/api-keys`).** `ValidateKeyByHash` now asserts its argument is a SHA-256 hex digest before building the SQL filter, enforcing the injection-safety invariant at the sink for all present and future callers.

  **⚠️ Behavior change — `userHandling.newUserAuthorizedDomains`.** The new-user domain gate previously authorized against the hostname parsed from the request's `Origin` header, which is trivially spoofable on non-browser requests: a holder of any valid IdP token could auto-provision an account under an authorized domain by forging `Origin`. It now authorizes against the **email domain of the verified identity token**.

  If `newUserLimitedToAuthorizedDomains` is enabled, review `newUserAuthorizedDomains` before upgrading:
  - Entries that are **frontend hostnames** (`app.example.com`, `localhost`) must be replaced with the **email domains** your users sign in with (`example.com`). Deployments where the two happened to coincide are unaffected.
  - Wildcards match in full, so `*.example.com` matches `mail.example.com` but **not** `example.com` — list both if you need both.
  - Identity providers that issue a bare username with no `email` claim can no longer auto-provision; the denial is logged explicitly. Configure the provider to emit an `email` claim, or set `newUserLimitedToAuthorizedDomains: false`.

  The gate is off by default (`newUserLimitedToAuthorizedDomains: false`, `newUserAuthorizedDomains: []`), so deployments that never enabled it are unaffected.

  **⚠️ Related expansion — MCP OAuth auto-provisioning.** Auto-provisioning previously also required a non-empty request `Origin` as a precondition for entering the check at all. `MCPServer`'s `resolveOAuthUser` passes no request domain, so with the domain gate enabled, MCP OAuth users could never be auto-created regardless of their email domain. Now that the spoofable precondition is gone, an MCP OAuth user whose **JWKS-verified** token carries an authorized email domain plus given/family name claims **will** be auto-provisioned, consistent with the browser path. If you run MCP with `newUserLimitedToAuthorizedDomains` enabled and were relying on that side effect to keep MJ user records from being created, add the restriction explicitly (narrow `newUserAuthorizedDomains`, or set `autoCreateNewUsers: false`).

- Updated dependencies [c0c3a0d]
- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/actions@5.51.1
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/generic-database-provider@5.51.1
  - @memberjunction/api-keys@5.51.1
  - @memberjunction/ai-agent-manager-actions@5.51.1
  - @memberjunction/ai-agents@5.51.1
  - @memberjunction/computer-use-engine@5.51.1
  - @memberjunction/actions-apollo@5.51.1
  - @memberjunction/actions-bizapps-accounting@5.51.1
  - @memberjunction/actions-bizapps-crm@5.51.1
  - @memberjunction/actions-bizapps-formbuilders@5.51.1
  - @memberjunction/actions-bizapps-lms@5.51.1
  - @memberjunction/actions-bizapps-social@5.51.1
  - @memberjunction/core-actions@5.51.1
  - @memberjunction/codegen-lib@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/scheduling-actions@5.51.1
  - @memberjunction/scheduling-engine@5.51.1
  - @memberjunction/ai-agent-manager@5.51.1
  - @memberjunction/ai-engine-base@5.51.1
  - @memberjunction/clustering-engine@5.51.1
  - @memberjunction/computer-use@5.51.1
  - @memberjunction/ai@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/aiengine@5.51.1
  - @memberjunction/tag-engine@5.51.1
  - @memberjunction/tag-engine-base@5.51.1
  - @memberjunction/ai-mcp-client@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/ai-bridge-base@5.51.1
  - @memberjunction/ai-bridge-ringcentral@5.51.1
  - @memberjunction/ai-bridge-teams@5.51.1
  - @memberjunction/ai-bridge-twilio@5.51.1
  - @memberjunction/ai-bridge-vonage@5.51.1
  - @memberjunction/ai-bridge-server@5.51.1
  - @memberjunction/remote-browser-base@5.51.1
  - @memberjunction/remote-browser-cdp@5.51.1
  - @memberjunction/remote-browser-selfhost@5.51.1
  - @memberjunction/remote-browser-server@5.51.1
  - @memberjunction/ai-vectordb@5.51.1
  - @memberjunction/ai-vectors-pinecone@5.51.1
  - @memberjunction/ai-vector-sync@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/auth-providers@5.51.1
  - @memberjunction/communication-types@5.51.1
  - @memberjunction/communication-engine@5.51.1
  - @memberjunction/entity-communications-base@5.51.1
  - @memberjunction/entity-communications-server@5.51.1
  - @memberjunction/notifications@5.51.1
  - @memberjunction/communication-ms-graph@5.51.1
  - @memberjunction/communication-sendgrid@5.51.1
  - @memberjunction/component-registry-client-sdk@5.51.1
  - @memberjunction/credentials@5.51.1
  - @memberjunction/doc-utils@5.51.1
  - @memberjunction/encryption@5.51.1
  - @memberjunction/external-change-detection@5.51.1
  - @memberjunction/graphql-dataprovider@5.51.1
  - @memberjunction/integration-engine@5.51.1
  - @memberjunction/integration-engine-base@5.51.1
  - @memberjunction/integration-progress-artifacts@5.51.1
  - @memberjunction/integration-schema-builder@5.51.1
  - @memberjunction/lists@5.51.1
  - @memberjunction/livekit-room-server@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/core-entities-server@5.51.1
  - @memberjunction/data-context@5.51.1
  - @memberjunction/data-context-server@5.51.1
  - @memberjunction/queue@5.51.1
  - @memberjunction/storage@5.51.1
  - @memberjunction/postgresql-dataprovider@5.51.1
  - @memberjunction/record-comparison@5.51.1
  - @memberjunction/redis-provider@5.51.1
  - @memberjunction/scheduling-engine-base@5.51.1
  - @memberjunction/scheduling-base-types@5.51.1
  - @memberjunction/schema-engine@5.51.1
  - @memberjunction/search-engine@5.51.1
  - @memberjunction/server-extensions-core@5.51.1
  - @memberjunction/templates@5.51.1
  - @memberjunction/testing-engine@5.51.1
  - @memberjunction/testing-engine-base@5.51.1
  - @memberjunction/version-history@5.51.1
  - @memberjunction/esignature@5.51.1
  - @memberjunction/interactive-component-types@5.51.1
  - @memberjunction/ai-provider-bundle@5.51.1
  - @memberjunction/config@5.51.1
  - @memberjunction/lists-base@5.51.1
  - @memberjunction/sql-dialect@5.51.1

## 5.51.0

### Patch Changes

- c382605: Fix realtime relayed-tool dispatch for scoped anonymous magic-link sessions (#3371): delegated agent runs, co-agent observability writes (creation, transcript/tool-turn appends, usage accumulation, finalize), and recording uploads now execute under the system user once session ownership is proven — gated on MagicLinkScope, excluding public web-widget guests, and failing closed to the caller when no system user is available. The session's `allowedAgents` colleague union is now CanRun-gated against the original caller before dispatch, so elevation cannot widen agent authority, and delegated runs carry the visitor's id as `userId` so run attribution and context-memory scope stay the person's. Adds the IT68 scoped-anon-elevation deterministic integration bundle proving the permission contract on a live database.
- Updated dependencies [c382605]
- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/codegen-lib@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-agent-manager@5.51.0
  - @memberjunction/core-actions@5.51.0
  - @memberjunction/scheduling-engine@5.51.0
  - @memberjunction/testing-engine@5.51.0
  - @memberjunction/ai-agent-manager-actions@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/clustering-engine@5.51.0
  - @memberjunction/computer-use@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/aiengine@5.51.0
  - @memberjunction/tag-engine@5.51.0
  - @memberjunction/tag-engine-base@5.51.0
  - @memberjunction/ai-mcp-client@5.51.0
  - @memberjunction/computer-use-engine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-bridge-base@5.51.0
  - @memberjunction/ai-bridge-ringcentral@5.51.0
  - @memberjunction/ai-bridge-teams@5.51.0
  - @memberjunction/ai-bridge-twilio@5.51.0
  - @memberjunction/ai-bridge-vonage@5.51.0
  - @memberjunction/ai-bridge-server@5.51.0
  - @memberjunction/remote-browser-base@5.51.0
  - @memberjunction/remote-browser-cdp@5.51.0
  - @memberjunction/remote-browser-selfhost@5.51.0
  - @memberjunction/remote-browser-server@5.51.0
  - @memberjunction/ai-vectordb@5.51.0
  - @memberjunction/ai-vectors-pinecone@5.51.0
  - @memberjunction/ai-vector-sync@5.51.0
  - @memberjunction/api-keys@5.51.0
  - @memberjunction/actions-apollo@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions-bizapps-accounting@5.51.0
  - @memberjunction/actions-bizapps-crm@5.51.0
  - @memberjunction/actions-bizapps-formbuilders@5.51.0
  - @memberjunction/actions-bizapps-lms@5.51.0
  - @memberjunction/actions-bizapps-social@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/auth-providers@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/communication-engine@5.51.0
  - @memberjunction/entity-communications-base@5.51.0
  - @memberjunction/entity-communications-server@5.51.0
  - @memberjunction/notifications@5.51.0
  - @memberjunction/communication-ms-graph@5.51.0
  - @memberjunction/communication-sendgrid@5.51.0
  - @memberjunction/component-registry-client-sdk@5.51.0
  - @memberjunction/credentials@5.51.0
  - @memberjunction/doc-utils@5.51.0
  - @memberjunction/encryption@5.51.0
  - @memberjunction/external-change-detection@5.51.0
  - @memberjunction/generic-database-provider@5.51.0
  - @memberjunction/graphql-dataprovider@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/integration-engine-base@5.51.0
  - @memberjunction/integration-schema-builder@5.51.0
  - @memberjunction/interactive-component-types@5.51.0
  - @memberjunction/lists@5.51.0
  - @memberjunction/livekit-room-server@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/data-context@5.51.0
  - @memberjunction/data-context-server@5.51.0
  - @memberjunction/queue@5.51.0
  - @memberjunction/storage@5.51.0
  - @memberjunction/postgresql-dataprovider@5.51.0
  - @memberjunction/record-comparison@5.51.0
  - @memberjunction/redis-provider@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/scheduling-actions@5.51.0
  - @memberjunction/scheduling-engine-base@5.51.0
  - @memberjunction/schema-engine@5.51.0
  - @memberjunction/search-engine@5.51.0
  - @memberjunction/server-extensions-core@5.51.0
  - @memberjunction/templates@5.51.0
  - @memberjunction/testing-engine-base@5.51.0
  - @memberjunction/version-history@5.51.0
  - @memberjunction/esignature@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/config@5.51.0
  - @memberjunction/integration-progress-artifacts@5.51.0
  - @memberjunction/lists-base@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0
  - @memberjunction/scheduling-base-types@5.51.0

## 5.50.0

### Patch Changes

- 623dfc5: Break CodeGen FK cycle between AIAgentRun, AIPromptRun, and ConversationDetail. Move SummaryPromptRunID from ConversationDetail to a new ConversationCompactionRun audit table. Remove AgentRunID from AIPromptRun (derivable via AIAgentRunStep.TargetLogID). Remove agentRunId from AIPromptParams and all write sites across the prompt/agent stack.
- dd04a24: Declare phantom dependencies surfaced by strict installs: MJServer now declares `@types/express` (devDependency — express type imports across `src/`; pinned `^4.17.25` because that is the copy MJServer has always compiled against via its `@types/compression` dependency, and `express-rate-limit`'s handler types bind to it — the v5 types migration is a separate change) and `@memberjunction/integration-engine-base` (dependency — imported by `IntegrationDiscoveryResolver`); ng-action-gallery now declares `@memberjunction/ng-test-utils` (devDependency — imported by its DOM test). npm's hoisting hid these; strict package managers (pnpm) fail on them. No behavior change.
- 764d6f6: Fix three client-reported issues (search coverage, Configure App dialog, default-app provisioning):
  - **C3 — Search coverage:** decouple the per-entity fetch depth from the global `topK` budget in both `EntitySearchProvider` and `FullTextSearchProvider` (new tunable `PerEntityFetchDepth`, default 15), so multi-entity searches no longer starve individual entities of results. Also lower `MIN_TERM_LENGTH` from 3 to 2 across the engine and both providers so short queries (e.g. "US", "AI") are searchable.
  - **F1 — Configure App dialog glitch:** the `[(ShowDialog)]` setter now emits `ShowDialogChange`, so the app-switcher's flag round-trips correctly; the dialog resets its app lists on open/close and reloads the user's applications on a deferred microtask (avoids `ExpressionChangedAfterItHasBeenCheckedError`). Removed the redundant double-drive in the app switcher.
  - **F2 — Default-app provisioning (`Status = 'Active'` filter):** the JWT new-user provisioning path selected default applications with `DefaultForNewUser` but **without** the `Status = 'Active'` check that the client self-heal path already applied, so an inactive app flagged `DefaultForNewUser` could be provisioned onto new users there. Both paths now use a single shared selector, `UserInfoEngine.GetDefaultApplicationsForNewUser`, which filters to Active + `DefaultForNewUser` in `DefaultSequence` order — eliminating the drift.

- dd04a24: Widen the zod pin from `~3.24.4` to `^3.25.0` so it satisfies `@modelcontextprotocol/sdk`'s peer requirement (`zod ^3.25 || ^4.0`). The old tilde pin has no overlap with the SDK's peer range, which breaks strict package managers (pnpm) and MJCLI's oclif manifest generation under strict installs. zod 3.25.x keeps the classic v3 API at the root import, so this is a version-range correction with no behavior change.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [54a037f]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [c221553]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [0686d52]
- Updated dependencies [c7b6710]
- Updated dependencies [764d6f6]
- Updated dependencies [408e4bf]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [03fc891]
- Updated dependencies [76c0ffb]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/computer-use-engine@5.50.0
  - @memberjunction/codegen-lib@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/communication-ms-graph@5.50.0
  - @memberjunction/search-engine@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/schema-engine@5.50.0
  - @memberjunction/communication-sendgrid@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/core-actions@5.50.0
  - @memberjunction/ai-mcp-client@5.50.0
  - @memberjunction/config@5.50.0
  - @memberjunction/storage@5.50.0
  - @memberjunction/testing-engine@5.50.0
  - @memberjunction/ai-agent-manager-actions@5.50.0
  - @memberjunction/ai-agent-manager@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/clustering-engine@5.50.0
  - @memberjunction/aiengine@5.50.0
  - @memberjunction/tag-engine@5.50.0
  - @memberjunction/tag-engine-base@5.50.0
  - @memberjunction/ai-bridge-base@5.50.0
  - @memberjunction/ai-bridge-ringcentral@5.50.0
  - @memberjunction/ai-bridge-teams@5.50.0
  - @memberjunction/ai-bridge-twilio@5.50.0
  - @memberjunction/ai-bridge-vonage@5.50.0
  - @memberjunction/ai-bridge-server@5.50.0
  - @memberjunction/remote-browser-base@5.50.0
  - @memberjunction/remote-browser-server@5.50.0
  - @memberjunction/ai-vector-sync@5.50.0
  - @memberjunction/api-keys@5.50.0
  - @memberjunction/actions-apollo@5.50.0
  - @memberjunction/actions-bizapps-accounting@5.50.0
  - @memberjunction/actions-bizapps-crm@5.50.0
  - @memberjunction/actions-bizapps-formbuilders@5.50.0
  - @memberjunction/actions-bizapps-lms@5.50.0
  - @memberjunction/actions-bizapps-social@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/communication-engine@5.50.0
  - @memberjunction/entity-communications-base@5.50.0
  - @memberjunction/entity-communications-server@5.50.0
  - @memberjunction/notifications@5.50.0
  - @memberjunction/credentials@5.50.0
  - @memberjunction/doc-utils@5.50.0
  - @memberjunction/encryption@5.50.0
  - @memberjunction/external-change-detection@5.50.0
  - @memberjunction/generic-database-provider@5.50.0
  - @memberjunction/graphql-dataprovider@5.50.0
  - @memberjunction/integration-engine-base@5.50.0
  - @memberjunction/lists@5.50.0
  - @memberjunction/livekit-room-server@5.50.0
  - @memberjunction/data-context@5.50.0
  - @memberjunction/queue@5.50.0
  - @memberjunction/record-comparison@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/scheduling-actions@5.50.0
  - @memberjunction/scheduling-engine-base@5.50.0
  - @memberjunction/scheduling-engine@5.50.0
  - @memberjunction/templates@5.50.0
  - @memberjunction/testing-engine-base@5.50.0
  - @memberjunction/version-history@5.50.0
  - @memberjunction/esignature@5.50.0
  - @memberjunction/computer-use@5.50.0
  - @memberjunction/remote-browser-cdp@5.50.0
  - @memberjunction/remote-browser-selfhost@5.50.0
  - @memberjunction/ai-vectordb@5.50.0
  - @memberjunction/ai-vectors-pinecone@5.50.0
  - @memberjunction/auth-providers@5.50.0
  - @memberjunction/component-registry-client-sdk@5.50.0
  - @memberjunction/integration-schema-builder@5.50.0
  - @memberjunction/interactive-component-types@5.50.0
  - @memberjunction/data-context-server@5.50.0
  - @memberjunction/postgresql-dataprovider@5.50.0
  - @memberjunction/redis-provider@5.50.0
  - @memberjunction/server-extensions-core@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/integration-progress-artifacts@5.50.0
  - @memberjunction/lists-base@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0
  - @memberjunction/scheduling-base-types@5.50.0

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

### Patch Changes

- 5e93c10: Add `agent-memory-tests.ts` — a client-first, live-model integration suite covering the AI agent MEMORY lifecycle end-to-end over the GraphQL wire (`GraphQLAIClient` → live MJAPI).

  The specific memories an LLM forms are nondeterministic, so every assertion is a deterministic predicate at the PROCESS level, isolated by a per-run marker so pre-existing `MJ: AI Agent Notes` rows can never satisfy it:
  - **Formation** — memory-triggering convos produce notes with the in-flight write invariants (`Status='Provisional'`, `AuthorType='Agent'`, agent-scoped).
  - **Hardening** — running the Memory Manager transitions those specific note IDs to `Active` with the 7-day `ExpiresAt` TTL cleared.
  - **Injection** — a later agent run references those same note IDs in its run-step `memoryAttribution`, scoped to that run's window so the Memory Manager's own hardening steps cannot false-positive it.

  Self-cleaning (every marker note is deleted in `finally`) and gated behind `RUN_AGENT_TESTS=1`; registered in the `run-all.ts` Live Model tier.

- c5e4b9e: Agent conversation compaction: durable cross-turn summaries stored on the conversation (Sequence + SummaryPromptRunID, budget knobs on AIAgentType/AIAgent, Compaction run steps), conversation-history retrieval tools (getMessageBySequence, getMessagesByRange, searchConversation, summarizeRange), edit handling with OriginalMessageChanged flagging and a wired chat edit affordance, plus hardening fixes: failed message expansions now surface a reason to the model (breaks an unbounded retry loop), json5 ESM import fix restores the local JSON-repair tier, and SQLConverter no longer truncates PG column comments at escaped apostrophes.
- 4c441dd: Close out every open cache-audit defect (B39–B44) plus the reachable differential throw found in adversarial round 3.
  - **B40** — `CacheLocal` + `Aggregates` returned no aggregates at all, even on a cold miss. Three independent drops in one pipe: the client's cache-check input map omitted `Aggregates` from the request, the resolver's coreParams map omitted them again, and the engine's `stale` reply dropped the computed results. All three now forward; the client parses values back to native types. `client-cache` is 13/13 and now registered in the deterministic gate.
  - **B39** — a `ViewID`-only `RunView` failed for _every_ caller (including the view's owner): the internal `MJ: User Views` lookup ran without a context user, and a miss fell through to `undefined` ("Entity undefined not found in metadata"). The user is now threaded through `EntityStatusCheck` → `GetEntityNameFromRunViewParams`, and a genuine miss throws an error naming the view and the cause.
  - **B41** — the differential-merge decline path now performs a **real full fetch** (CacheLocal stripped + BypassCache, so re-entry into the smart-cache transport is structurally impossible) instead of throwing away the caller's whole batch; with that fallback in place, the `hasNarrowingSegment` guard is restored on `ApplyDifferentialUpdate`.
  - **B42** — `OrderBy` (fingerprint segment [2]) joins the maintenance classifier: an in-place upsert appends out of order, so ordered slots invalidate on save (delete still removes in place — removal preserves relative order).
  - **B43** — the RunQuery TTL cache-hit now checks `UserCanRun` before serving; the fingerprint carries no user segment, so user A's warmed slot was served to user B with no permission check. Deny or unresolvable metadata falls through to normal, authorized execution.
  - **B44** — an every-field `Fields` list (the `entity_object` widening) now normalizes to `f:*` in the client fingerprint **only**, restoring in-place maintenance for the client's most common slot shape without touching what is fetched.

  Also: the round-3 finding that the "unreachable" differential throw was in fact reachable (aggregate slots and defensive `MaxRows` caps both failed live) is fixed at the server seam — `RunViewsWithCacheCheck` no longer offers a differential for subset/aggregate-shaped params, falling back to the same full-refresh path its own validation already uses.

- 0e52ff6: Add the `cache-gauntlet` integration bundle (CG1–CG6) — live coverage of the subset-slot × mutation cell that shipped two production cache bugs.

  An audit of the 61 existing cache checks found the exact bug class had **no live coverage**: `S16` tests that `MaxRows` _fingerprints_ separately (slot identity), `S17` tests that a _filtered_ slot invalidates on save, and `S23` tests that an _unfiltered_ slot upserts in place — but nothing ever saved into a **subset** slot. Both #3195 (`totalRowCount` collapse) and #3199 (rows maintained in place) lived in that gap.

  The bundle also pins the per-operation asymmetry that made #3199's delete half a _separate_ bug: filtered-DELETE is legitimately maintained in place (a deleted row matches no predicate), while subset-DELETE is not (removal shrinks the slot below the caller's limit). CG3 guards the legitimate half so a future over-correction doesn't needlessly invalidate it.

  Verified to actually catch the regression: with `isSubsetFingerprint` neutered, CG1/CG2/CG4/CG5 go red while CG3 correctly stays green — the checks discriminate rather than firing indiscriminately.

  Two adjacent gaps were investigated and are documented rather than silently left:
  - **Cross-server invalidation is already covered** by the existing `cross-server-invalidation-tests.ts` rig (XS1/XS2), but it has **no subset-slot coverage** and is **not registered in `run-all.ts`**, so it can rot unnoticed.
  - **Schema-drift staleness is now covered by CG6 — and it found a real defect (B38).** In-place maintenance (`UpsertSingleEntity`/`RemoveSingleEntity` → `storeCachedResults`) carries `totalRowCount` forward but **not `schemaHash`**, so a single save strips the hash; `isSchemaStaleCacheEntry` short-circuits on a missing hash and never fires for that slot again. Reproduced directly: cold read → `1bd8ea31`, after one SAVE → `NONE`. Schema-drift protection therefore only covers slots never written to. This is the same class of omission as #3195, which fixed `totalRowCount` on this exact write path. **CG6 is intentionally RED** pending the fix.

- 1e5b9b2: Fix a structural defect in RunView cache maintenance classification, plus the two holes it caused.

  Three shipped bugs (#3195 `totalRowCount`, #3199 rows, B38 `schemaHash`) were all symptoms of one root cause: `isFilteredFingerprint` inspected **only** fingerprint segment `[1]`, so segments appended later were silently classified as "safe to maintain in place":
  - **H1** — a saved view's `WhereClause` lives on the VIEW, not in `params.ExtraFilter`, so the filter segment stays `_`. Its slot was upserted in place on save and served rows the view's own `WhereClause` excludes. Views are how users are shown a restricted row set, so this reads as a data/permission leak.
  - **H3** — the per-user RLS predicate is appended as `rls:<hash>` after the filter segment is built. Same misclassification: a save by user A was upserted into user B's RLS-scoped slot, injecting a row B's predicate excludes. An RLS bypass.

  `hasNarrowingSegment()` replaces the segment-`[1]` check with a **deny-by-default allowlist**: only `imr:` (which widens the set) and the connection suffix are treated as safe; everything else, _including unknown future segments_, is treated as narrowing. A new segment can now cost a cache refill, but can never silently serve wrong rows.

  **H2** — aggregates were dropped by in-place maintenance, so a caller that asked for `COUNT(*)` got `Success: true` with no aggregate. The first fix attempt _carried the cached aggregate forward_ and was worse: it served `rows=7` alongside `COUNT(*)=6`. A caller can detect a missing aggregate; it cannot detect a stale one. Aggregate-bearing slots (`aggHash` segment) are now invalidated on **either** mutation, since the value is not derivable in JS. The delete branch previously bypassed classification entirely and now consults it.

  **H4/H5** — `ApplyDifferentialUpdate` refuses to merge into subset, narrowing, or aggregate slots, invalidating instead. It recomputed `schemaHash` (stamping today's schema onto rows fetched under the old one, masking drift) and still shrank subset slots — the third instance of #3199, previously unpinned by any test.

  **H6** — `cross-server-invalidation-tests.ts` documented that run-all included it behind `RUN_CROSS_SERVER=1`; that inclusion never existed, so it had never run in the gate. Now registered behind its documented gate.

  New `cache-gauntlet` checks CG7 (view slot) and CG8 (aggregate consistency) pin H1 and H2 live; the unit slot-maintenance matrix gains view/aggregate rows plus deny-by-default property tests.

- 3d0255b: Add server-free `./registry` and `./checks/*` subpath exports so client-first integration dispatchers stop loading server packages through the root barrel.

  The barrel re-exports `./bootstrap` (server) plus every check module, so a client dispatcher reaching for `TestRunner`/`IntegrationCheckRegistry` transitively loaded `@memberjunction/core-entities-server` — and the ClassFactory then resolved entities to their SERVER subclasses (`MJTagScopeEntityServer`) instead of the client classes a browser loads. That silently defeated the point of client-first testing.

  `./registry` exports only verified server-free primitives (runner, registry, check types, tiers, config — `check.ts`'s every import is `import type` and therefore erased). Client dispatchers pair it with `./client` plus a direct side-effect import of their own bundle via `./checks/*`, so only the intended checks register.

  Verified: `MJ: Tag Scopes` now resolves to `MJTagScopeEntity` (was `MJTagScopeEntityServer`), and the registry contains only the dispatcher's own bundle.

- 693973b: fix(server): accept GraphQL WS subscriptions on the default `GRAPHQL_ROOT_PATH`. The HTTP GraphQL endpoint is mounted with Express prefix matching (`app.use('/', …)` also serves `/graphql`), but the WebSocket upgrade handler required an exact pathname match — so a client whose WS URL ends in `/graphql` while the server ran on the default root path (`/`) had working HTTP but silently 400-rejected subscriptions. A shared `IsGraphQLWsPath` helper now treats `/graphql` as an alias of `/` (only when the root path is the default `/`), so custom non-default root paths (`/api`, etc.) still require an exact match and are unaffected.
- 6c910ef: Dialect-aware query extraction with QuerySQL-triggered re-extraction, PG double-quoted identifier unwrapping in SQL parser, lazy-load QueryEngine in MJQuerySQLEntityServer, and suppress full_access scope probe from API key usage logs
- 314f667: Stop silently truncating nested-child data in REST integration sync, plus two reliability fixes.
  - **Nested-child completeness** — `DescendTemplateVars` now drains a parent's FULL paginated child collection instead of capping it at `ctx.BatchSize`. The outer batch size bounds how many PARENTS a call processes (resumable via the parent keyset, never mid-child), so applying it to the per-parent child fetch permanently dropped every record past the first batch with no bookmark to ever revisit it. Live-verified: Wild Apricot Donation/Event/Invoice/Payment (single-parent, capped at 200 each) and a Mailchimp list's full 501-member set now land completely.
  - **Write-verification errors** — classify a create that returns no rows (`"no rows returned from SQL"`) as a distinct, non-retryable `WRITE_VERIFICATION_ERROR` instead of the retryable `DATABASE_ERROR` catch-all; retrying an identical write only reproduces the identical miss.
  - **Narrower DATABASE_ERROR match** — the over-broad `"sql"` substring match was routing deterministic failures through retry-with-backoff for no reason; it now keys on real transient signals (deadlock / connection lost).
  - **StartSync run-detection window** — extend the poll for the run record (fast first 2s, longer tail) so a large connector's synchronous setup (e.g. HubSpot's 168 entity maps) isn't misreported as "no run created" while it is genuinely syncing.

- f1ab36f: Integration-test expansion Wave 1 — three new bundles (26 checks), all client-first where a client surface exists.

  **`app-wiring` (10 checks, client-first)** — the "every shipped app is wired correctly" contract, parameterized over ALL applications so new apps inherit it automatically. Provider↔table parity, nav-item well-formedness, exactly-one-default-tab, **globally-unique DriverClass** (the catalog's latent risk #1), unique slugs, entity/role/settings link resolution, `CanAdmin ⇒ CanAccess`, agent-reference resolution, and non-Active apps excluded from new-user fan-out. Measured 25 apps / 77 nav items / **77 distinct DriverClass values, zero collisions**.

  **`view-execution` (9 checks, client-first)** — the Viewing System data layer over the real wire: dynamic filter row-set equality (by PK set, not counts), Filter-JSON→WHERE compilation, ExtraFilter injection guard, `Fields` projection (+forced PK), OFFSET and keyset pagination completeness (no dup/gap), composite-PK keyset refusal, MaxRows/IgnoreMaxRows, and aggregates-vs-pagination.

  **`metadata-consistency` (7 checks, server transport)** — metadata↔physical-DB audit sweeping all entities: generated views and CRUD procs exist, CHECK-constraint values match `EntityFieldValue`, FK indexes present, field sequences gapless and matching base-view column order, column descriptions, and SchemaInfo coverage/casing.

  Also adds the `G5` static CI gate (`.github/scripts/check-driverclass-registrations.sh`) for DriverClass→Angular `@RegisterClass` resolution, which no server-side check can observe.

  All three ship both parity siblings (tsx dispatcher + metadata IT record joined to the deterministic suite). Every collection-iterating check asserts its collection is non-empty first, so a failed load cannot pass vacuously.

  **MC6 is a ratchet, not an absolute gate**: 270 core-schema columns predate the describe-every-column rule, so it fails only when that count _grows_. PK/FK columns are exempt per `migrations/CLAUDE.md` (correcting an initial 1003 false-positive count).

- 4a03c37: Integration-test expansion Wave 2 — two new bundles (22 checks) covering the core write-side and the permission model.

  **`entity-writes` (8 checks, client-first)** — Record-Change fidelity (exact before/after `ChangesJSON`, offenders identified by content not position), virtual-field capture on both INSERT and UPDATE, keyset `AfterKey` completeness over a real fixture set, keyset guardrail refusals each differing from a passing control by exactly one illegal ingredient, dedup-linger invalidation after save, UUID case-insensitive FK round-trip, `datetimeoffset` round-trip to the millisecond, and server-side `ValidateAsync` enforcement that survives `SkipAsyncValidation`.

  **`permission-engine` (14 checks, client-first)** — provider fan-out from the `MJ: Permission Domains` catalog (every active row ClassFactory-resolves a matching provider), normalized `PermissionAction`/`GranteeType` vocabulary conformance, catalog↔provider capability agreement, unknown-domain fails **closed**, and the **two-access-path asymmetry** for Agents and Skills (cached helper open-by-default vs unified provider closed-by-default over the same table) — where the divergence itself is the assertion, so it cannot collapse silently. Plus grant-flips-the-default-off, permission collapse ordering, and two genuinely distinct identities proving a role-less user gets neither entity CRUD nor any of 13 authorizations.

  Both bundles ship all parity siblings and register best-effort teardown for their mutation-tier checks.

  Note: `permission-engine`'s PE13 is intentionally RED — it pins a confirmed defect where a single unresolvable provider breaks `GetAllUserPermissions` for every user. It is mutation-tier, so the default CI gate stays green.

- de86aa5: Pin the MagicLink provisioned-external-user notice as a deliberate default-log line. Following the startup-notice cleanup that made the ephemeral-keypair and provider-registered messages verbose-only, this documents at the call site why the provisioning notice in `MagicLinkService.createScopedUser` is intentionally NOT verbose-gated — provisioning an external account via magic-link redemption is a security-relevant event that belongs in the default server log — and adds a unit test asserting it still emits with `MJ_VERBOSE` unset, so a future log-cleanup sweep cannot silently quiet it. No runtime behavior change.
- 3355951: fix(server): stop logging routine unauthenticated requests as full stack traces. A request presenting no credentials at all (health check, CORS preflight-adjacent probe, or a client mid-auth-handshake) is routine and no longer produces a raw error/stack-trace dump — only genuinely exceptional auth failures (malformed/tampered tokens, invalid API keys, inactive users) still log in full. Also fixes the WebSocket connect path, where an absent `Authorization` param was coerced to the literal string `"undefined"` and mis-logged as `Invalid token payload` instead of taking the quiet missing-token path.
- bc388e3: Realtime QA hardening — every finding from the adversarial audit of the driver-family consolidation (PR #3177) plus the broader co-agent architecture, fixed with regression tests (plan: `plans/complete/realtime-qa-hardening.md`).

  **Regression fixes (A-items)** — bodyless provider `error` frames are recoverable again on raw-WS providers (adapter synthesizes the payload; transport failures stay fatal); `Capabilities.CanReconfigureTurnMode` is profile-gated (`supportsLiveReconfigure` — HuggingFace now truthfully reports false and `Reconfigure` no-ops); protected wire fields (`type`/`instructions`/`tools`) can no longer be overridden through the open Config bag (closing a strict-endpoint session.update kill vector) while the documented `audio` override remains; the client-direct minted `SessionConfig` now applies the residual bag with the same construction order as server-bridged (the two topologies are actually identical); deferred-config listener cleanup on early teardown; family-wide empty-transcript suppression; settle-handle + adapter buffer hygiene.

  **Robustness (B-items)** — connect/readiness deadlines everywhere (client WS `connectTimeoutMs` covering open + `session.created`, with socket-death/`Disconnect` releasing the awaited `Connect`; server `configReadinessTimeoutMs` rejecting `WaitForConfigApplied` on silent endpoints without cancelling the deferred apply); stale-`response.done` protection (a cancelled turn's trailing done can't release the busy lock under a locally-initiated replacement); TRUE-barge-in drops queued tool-result auto-triggers (the model never speaks over a user who took the floor; delivery via the user's next turn); WebRTC remote-stream handlers cleared on Disconnect; WS sends gated on socket-open.

  **Architecture (C-items)** — `realtime.session` tuning config (`effortLevel`/`parallelToolCalls`/`mcpTools`/`inputTranscriptionModel`) now flows config→bag→driver on BOTH topologies (`GetSessionTuningSettings`; the PR #3177 driver features are live end-to-end); per-modality usage detail (`RealtimeUsage.Input/OutputTokenDetails`) captured by the OpenAI driver, accumulated by the runner, and persisted on the realtime `AIPromptRun` for multi-channel cost attribution; HF proxy hardening (optional `MJ_REALTIME_PROXY_ALLOWED_ORIGINS` allowlist, upstream-open deadline, bounded pre-open buffer); the session runner observes the chained cancellation signal and performs bounded transport reconnects (default 1, `MaxTransportReconnects`); MCP approval requests are auto-DENIED so the turn continues instead of dead-air blocking; Gemini scrubs+warns on foreign OpenAI-protocol/transport keys (`REALTIME_SHARED_CONFIG_KEYS` exported from Core); `RealtimeTranscript.ReplacesPrevious` added for streamed-final providers.

  Suite totals after the wave: ai-openai 147, ai-realtime-client 391, ai-agents 1653, ai-gemini 87, ai-xai 50, ai-huggingface 34, MJServer proxy 8 — all passing.

  **Second-pass re-audit fixes**: a follow-up adversarial audit of the hardening itself found the C1 fix was inert (the new realtime.session field was never propagated through the effective-config resolver — now fixed with normalizeSession), plus untested edges introduced by the B2 counter (permanent wedge on a rejected response.create — now self-heals on the error frame), the C7 reconnect (abort/Stop race leaking a live session; stale call_id relayed to the fresh session; no re-entrancy/identity guard — all fixed), the client connect deadline (timer leak on synchronous socket-construction throw), reused-instance socket handling (old socket late close corrupting the new session), the C4 abort window (abort during StartSession lost), model not being a protected wire field, and ReplacesPrevious being ignored at the transcript-persist site. All fixed with regression + interaction-seam tests.

  **Fifth-pass re-audit fixes**: a five-reviewer verification pass found one reachable correctness bug and closed two latent transcript fragilities. (1) The pass-4 client `onErrorFrame` fix cleared the pending narration kind only when no confirmed response was active, so a narration create rejected while a cancelled response drained mistagged the next delegated-answer turn as ephemeral (dropping its transcript) — the kind is now cleared unconditionally on the rejecting error. (2) The transcript in-flight-row bookkeeping moved to an `{id, open}` model so a turn that emits both an interim delta and repeated streamed completeds still collapses to one row, and a short assistant final no longer suppresses the next turn's interim streaming row. Coverage added for the `confirmedResponseActive` busy-lock guard and the per-turn `ReplacesPrevious` reset (xAI + HuggingFace).

  **Fourth-pass re-audit fixes**: a four-reviewer pass found one regression from the third-pass work and several reachable pre-existing defects, all fixed with regression tests. (1) The third-pass usage un-gate let a trailing usage frame accumulate after `Stop()` and arm a post-finalize checkpoint timer — now gated on the runner lifecycle (`!stopped`) instead. (2) `RealtimeTranscript.ReplacesPrevious` is now wired END-TO-END: the shared server session flags the 2nd+ streamed user transcription completed (Grok streams repeated growing finals) and `persistRealtimeTranscript` uses status-disambiguated reuse, so server-bridged Grok/ElevenLabs no longer mint a duplicate `ConversationDetail` per caption (previously the flag was only ever set client-side). (3) The client `onErrorFrame` self-heal now clears the eager `responseActive`/narration phantom left by a rejected local `response.create` (a `confirmedResponseActive` flag distinguishes it from a live VAD turn) so `IsBusy` no longer wedges on compat endpoints. (4) The tool broker aborts EVERY concurrent delegation on barge-in (was: only the newest, orphaning the rest). (5) The HuggingFace server session declares its native 16 kHz sample rate (was: bridge fell back to 24 kHz into a 16 kHz pipeline). (6) A stuck delegate can no longer leak stale narration-burst timing across a reconnect (burst state reset decoupled from the delegation counter).

  **Third-pass re-audit fixes**: a third adversarial pass against the latest `next` found three residual seams: (1) the C8 transcript-persist fix only bound the in-flight key on the INTERIM branch, so a FINALS-ONLY streamed provider (e.g. Grok user captions, ElevenLabs corrections) that never emits an interim delta still minted a duplicate `ConversationDetail` row per correction — the create+finalize branch now binds the key too; (2) the C7 reconnect blanket-zeroed the runner's shared `activeDelegations` counter, which — combined with each aborted delegation's self-decrementing `finally` — could double-decrement and steal a CONCURRENT post-reconnect delegation's narration burst; the reset is gone (frames self-unwind); (3) `OnUsage` was identity-gated like every other handler, so a trailing usage frame flushed on the just-dropped socket was silently discarded — usage is runner-GLOBAL (cumulative) and is now un-gated. Plus a bounded-worst-case characterization test for the S1 self-heal. All fixed with regression + interaction-seam tests.

- 70c658c: Add configurable startup mode ('full' | 'task') for fast CLI/script boot. StartupManager.Startup() accepts startup options; 'task' mode skips all @RegisterForStartup engine pre-warm (engines lazy-load on first touch) while 'full' preserves existing behavior. Mode resolves via a shared four-level precedence chain (MJ_STARTUP_MODE env var > programmatic option > mj.config.cjs startup.mode > entry-point default). MJAPI defaults to 'full'; MJCLI, mj-sync, and CodeGen default to 'task'. Measured 14x CPU reduction on mj sync validate.
- b5a8e3f: Fix Query Builder ad-hoc query results being capped at 100 rows with no working pager. The ad-hoc query resolver now paginates the first page (StartRow 0) and reports the true total row count via a COUNT(\*) query instead of a TOP-N cap, and the data grid no longer collapses value-identical rows from queries without an ID column. The artifact viewer title and grid toolbar now show the true total row count.
- Updated dependencies [486b276]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [88d707b]
- Updated dependencies [7af258e]
- Updated dependencies [7db8ef5]
- Updated dependencies [a7733a9]
- Updated dependencies [3b23275]
- Updated dependencies [505c8b5]
- Updated dependencies [ebe5b88]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [88d707b]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [38c69a6]
- Updated dependencies [7d6e8fb]
- Updated dependencies [b64efd1]
- Updated dependencies [d23aa89]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [5473e9a]
- Updated dependencies [38c220c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [fc1c693]
- Updated dependencies [70c658c]
- Updated dependencies [9d6e3d9]
- Updated dependencies [78a5e44]
  - @memberjunction/codegen-lib@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/graphql-dataprovider@5.49.0
  - @memberjunction/generic-database-provider@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/communication-engine@5.49.0
  - @memberjunction/communication-sendgrid@5.49.0
  - @memberjunction/communication-ms-graph@5.49.0
  - @memberjunction/scheduling-engine@5.49.0
  - @memberjunction/core-actions@5.49.0
  - @memberjunction/auth-providers@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai-vector-sync@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/api-keys@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/schema-engine@5.49.0
  - @memberjunction/integration-schema-builder@5.49.0
  - @memberjunction/postgresql-dataprovider@5.49.0
  - @memberjunction/testing-engine@5.49.0
  - @memberjunction/testing-engine-base@5.49.0
  - @memberjunction/ai-vectordb@5.49.0
  - @memberjunction/ai-vectors-pinecone@5.49.0
  - @memberjunction/search-engine@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/templates@5.49.0
  - @memberjunction/ai-agent-manager-actions@5.49.0
  - @memberjunction/ai-agent-manager@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/clustering-engine@5.49.0
  - @memberjunction/computer-use@5.49.0
  - @memberjunction/aiengine@5.49.0
  - @memberjunction/tag-engine@5.49.0
  - @memberjunction/tag-engine-base@5.49.0
  - @memberjunction/ai-mcp-client@5.49.0
  - @memberjunction/computer-use-engine@5.49.0
  - @memberjunction/ai-bridge-base@5.49.0
  - @memberjunction/ai-bridge-ringcentral@5.49.0
  - @memberjunction/ai-bridge-teams@5.49.0
  - @memberjunction/ai-bridge-twilio@5.49.0
  - @memberjunction/ai-bridge-vonage@5.49.0
  - @memberjunction/ai-bridge-server@5.49.0
  - @memberjunction/remote-browser-base@5.49.0
  - @memberjunction/remote-browser-cdp@5.49.0
  - @memberjunction/remote-browser-selfhost@5.49.0
  - @memberjunction/remote-browser-server@5.49.0
  - @memberjunction/actions-apollo@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/actions-bizapps-accounting@5.49.0
  - @memberjunction/actions-bizapps-crm@5.49.0
  - @memberjunction/actions-bizapps-formbuilders@5.49.0
  - @memberjunction/actions-bizapps-lms@5.49.0
  - @memberjunction/actions-bizapps-social@5.49.0
  - @memberjunction/entity-communications-base@5.49.0
  - @memberjunction/entity-communications-server@5.49.0
  - @memberjunction/notifications@5.49.0
  - @memberjunction/component-registry-client-sdk@5.49.0
  - @memberjunction/credentials@5.49.0
  - @memberjunction/doc-utils@5.49.0
  - @memberjunction/encryption@5.49.0
  - @memberjunction/external-change-detection@5.49.0
  - @memberjunction/interactive-component-types@5.49.0
  - @memberjunction/lists@5.49.0
  - @memberjunction/livekit-room-server@5.49.0
  - @memberjunction/data-context@5.49.0
  - @memberjunction/data-context-server@5.49.0
  - @memberjunction/queue@5.49.0
  - @memberjunction/storage@5.49.0
  - @memberjunction/record-comparison@5.49.0
  - @memberjunction/redis-provider@5.49.0
  - @memberjunction/scheduling-actions@5.49.0
  - @memberjunction/scheduling-engine-base@5.49.0
  - @memberjunction/server-extensions-core@5.49.0
  - @memberjunction/version-history@5.49.0
  - @memberjunction/esignature@5.49.0
  - @memberjunction/integration-progress-artifacts@5.49.0
  - @memberjunction/scheduling-base-types@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0
  - @memberjunction/config@5.49.0
  - @memberjunction/lists-base@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Minor Changes

- c20723a: Add a self-hosted **HuggingFace speech-to-speech** realtime (voice) provider, sitting side-by-side with the cloud realtime providers (OpenAI, Gemini, ElevenLabs, AssemblyAI) with no host changes. It treats HuggingFace's open-source VAD → STT → LLM → TTS stack (in its OpenAI-Realtime-compatible `/v1/realtime` mode) as a `Realtime` model — private-by-design (audio never leaves owned infrastructure), cost-free, and component-swappable.

  Because the endpoint is self-hosted, the shipped client-direct audio topology runs through a new provider-agnostic **MJAPI realtime proxy**: the driver mints a one-time ticket into a shared `RealtimeProxyRegistry` (`@memberjunction/ai`) and hands the browser a `wss://<mjapi-public>/realtime-proxy?ticket=…` URL, so the internal endpoint + auth never reach the browser and the box needs no browser-facing ingress. Adds the new `@memberjunction/ai-huggingface` driver package, the `HuggingFaceRealtimeClient` (`@memberjunction/ai-realtime-client`), the `RealtimeProxyServer` + single upgrade-router in `@memberjunction/server`, the class-registration manifest entry (`@memberjunction/server-bootstrap`), and the client-load wiring (`@memberjunction/ng-conversations`), plus the `Hugging Face` vendor + `HuggingFace Speech-to-Speech` model metadata (low PowerRank — opt-in). Additive only; endpoint/auth/sample-rate are deployment config.

### Patch Changes

- 09e1b4b: Fix Apply to my Form (resolve spec code, handle Pending overrides, improve # typeahead), auto-add app schemas to excludeSchemas on OpenApp install/upgrade, surface RenderedSQL through RunQueryResult and TestQuerySQL, strip ORDER BY before outer-wrapping unparseable SQL in MaxRows, fix lazy-config loader variable name collisions in codegen manifest, and add read-only provider support and missing SQL function keywords in PostgreSQL provider
- 8a88366: Allowlist two legitimate global-provider references that were tripping the MultiProviderCompliance guard and holding `next` red. Comment-only change (no runtime or type impact): `context.ts`'s read-only-provider bootstrap pool-share (a verbatim twin of the already-blessed line at 746) and the `lists-tests.ts` integration-test harness now carry the documented `// global-provider-ok: <reason>` inline marker instead of being refactored — both are genuine single-provider/bootstrap uses, not per-provider request paths.
- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [a94bd16]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/generic-database-provider@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/codegen-lib@5.48.0
  - @memberjunction/postgresql-dataprovider@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/lists@5.48.0
  - @memberjunction/core-actions@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-agent-manager-actions@5.48.0
  - @memberjunction/ai-agent-manager@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/clustering-engine@5.48.0
  - @memberjunction/computer-use@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/aiengine@5.48.0
  - @memberjunction/tag-engine@5.48.0
  - @memberjunction/tag-engine-base@5.48.0
  - @memberjunction/ai-mcp-client@5.48.0
  - @memberjunction/computer-use-engine@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-bridge-base@5.48.0
  - @memberjunction/ai-bridge-ringcentral@5.48.0
  - @memberjunction/ai-bridge-teams@5.48.0
  - @memberjunction/ai-bridge-twilio@5.48.0
  - @memberjunction/ai-bridge-vonage@5.48.0
  - @memberjunction/ai-bridge-server@5.48.0
  - @memberjunction/remote-browser-base@5.48.0
  - @memberjunction/remote-browser-cdp@5.48.0
  - @memberjunction/remote-browser-selfhost@5.48.0
  - @memberjunction/remote-browser-server@5.48.0
  - @memberjunction/ai-vectordb@5.48.0
  - @memberjunction/ai-vectors-pinecone@5.48.0
  - @memberjunction/ai-vector-sync@5.48.0
  - @memberjunction/api-keys@5.48.0
  - @memberjunction/actions-apollo@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions-bizapps-accounting@5.48.0
  - @memberjunction/actions-bizapps-crm@5.48.0
  - @memberjunction/actions-bizapps-formbuilders@5.48.0
  - @memberjunction/actions-bizapps-lms@5.48.0
  - @memberjunction/actions-bizapps-social@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/auth-providers@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/communication-engine@5.48.0
  - @memberjunction/entity-communications-base@5.48.0
  - @memberjunction/entity-communications-server@5.48.0
  - @memberjunction/notifications@5.48.0
  - @memberjunction/communication-ms-graph@5.48.0
  - @memberjunction/communication-sendgrid@5.48.0
  - @memberjunction/component-registry-client-sdk@5.48.0
  - @memberjunction/credentials@5.48.0
  - @memberjunction/doc-utils@5.48.0
  - @memberjunction/encryption@5.48.0
  - @memberjunction/external-change-detection@5.48.0
  - @memberjunction/graphql-dataprovider@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/integration-schema-builder@5.48.0
  - @memberjunction/interactive-component-types@5.48.0
  - @memberjunction/livekit-room-server@5.48.0
  - @memberjunction/data-context@5.48.0
  - @memberjunction/data-context-server@5.48.0
  - @memberjunction/queue@5.48.0
  - @memberjunction/storage@5.48.0
  - @memberjunction/record-comparison@5.48.0
  - @memberjunction/redis-provider@5.48.0
  - @memberjunction/scheduling-actions@5.48.0
  - @memberjunction/scheduling-engine-base@5.48.0
  - @memberjunction/scheduling-engine@5.48.0
  - @memberjunction/schema-engine@5.48.0
  - @memberjunction/search-engine@5.48.0
  - @memberjunction/server-extensions-core@5.48.0
  - @memberjunction/templates@5.48.0
  - @memberjunction/testing-engine@5.48.0
  - @memberjunction/testing-engine-base@5.48.0
  - @memberjunction/version-history@5.48.0
  - @memberjunction/esignature@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/config@5.48.0
  - @memberjunction/integration-progress-artifacts@5.48.0
  - @memberjunction/lists-base@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0
  - @memberjunction/scheduling-base-types@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
- Updated dependencies [92ecbf8]
- Updated dependencies [f4dce92]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/codegen-lib@5.47.0
  - @memberjunction/postgresql-dataprovider@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agent-manager-actions@5.47.0
  - @memberjunction/ai-agent-manager@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/clustering-engine@5.47.0
  - @memberjunction/computer-use@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/aiengine@5.47.0
  - @memberjunction/tag-engine@5.47.0
  - @memberjunction/tag-engine-base@5.47.0
  - @memberjunction/ai-mcp-client@5.47.0
  - @memberjunction/computer-use-engine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-bridge-base@5.47.0
  - @memberjunction/ai-bridge-ringcentral@5.47.0
  - @memberjunction/ai-bridge-teams@5.47.0
  - @memberjunction/ai-bridge-twilio@5.47.0
  - @memberjunction/ai-bridge-vonage@5.47.0
  - @memberjunction/ai-bridge-server@5.47.0
  - @memberjunction/remote-browser-base@5.47.0
  - @memberjunction/remote-browser-cdp@5.47.0
  - @memberjunction/remote-browser-selfhost@5.47.0
  - @memberjunction/remote-browser-server@5.47.0
  - @memberjunction/ai-vectordb@5.47.0
  - @memberjunction/ai-vectors-pinecone@5.47.0
  - @memberjunction/ai-vector-sync@5.47.0
  - @memberjunction/api-keys@5.47.0
  - @memberjunction/actions-apollo@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions-bizapps-accounting@5.47.0
  - @memberjunction/actions-bizapps-crm@5.47.0
  - @memberjunction/actions-bizapps-formbuilders@5.47.0
  - @memberjunction/actions-bizapps-lms@5.47.0
  - @memberjunction/actions-bizapps-social@5.47.0
  - @memberjunction/core-actions@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/auth-providers@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/communication-engine@5.47.0
  - @memberjunction/entity-communications-base@5.47.0
  - @memberjunction/entity-communications-server@5.47.0
  - @memberjunction/notifications@5.47.0
  - @memberjunction/communication-ms-graph@5.47.0
  - @memberjunction/communication-sendgrid@5.47.0
  - @memberjunction/component-registry-client-sdk@5.47.0
  - @memberjunction/credentials@5.47.0
  - @memberjunction/doc-utils@5.47.0
  - @memberjunction/encryption@5.47.0
  - @memberjunction/external-change-detection@5.47.0
  - @memberjunction/generic-database-provider@5.47.0
  - @memberjunction/graphql-dataprovider@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/integration-schema-builder@5.47.0
  - @memberjunction/interactive-component-types@5.47.0
  - @memberjunction/lists@5.47.0
  - @memberjunction/livekit-room-server@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/data-context@5.47.0
  - @memberjunction/data-context-server@5.47.0
  - @memberjunction/queue@5.47.0
  - @memberjunction/storage@5.47.0
  - @memberjunction/record-comparison@5.47.0
  - @memberjunction/redis-provider@5.47.0
  - @memberjunction/scheduling-actions@5.47.0
  - @memberjunction/scheduling-engine-base@5.47.0
  - @memberjunction/scheduling-engine@5.47.0
  - @memberjunction/schema-engine@5.47.0
  - @memberjunction/search-engine@5.47.0
  - @memberjunction/server-extensions-core@5.47.0
  - @memberjunction/templates@5.47.0
  - @memberjunction/testing-engine@5.47.0
  - @memberjunction/testing-engine-base@5.47.0
  - @memberjunction/version-history@5.47.0
  - @memberjunction/esignature@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/config@5.47.0
  - @memberjunction/integration-progress-artifacts@5.47.0
  - @memberjunction/lists-base@5.47.0
  - @memberjunction/global@5.47.0
  - @memberjunction/scheduling-base-types@5.47.0

## 5.46.0

### Minor Changes

- ef3e802: feat(prompt-config): scope-aware prompt run-settings override (ScopedPromptConfig + resolver)

  The run-settings sibling of `ScopedPromptPart`. Where `ScopedPromptPart` scope-overrides a
  prompt's TEXT, `ScopedPromptConfig` scope-overrides a prompt's RUN SETTINGS — model/vendor, AI
  configuration, sampling knobs (temperature/topP/topK/minP/penalties/seed/stopSequences),
  response format, and effort level — for an `AIPrompt`, narrowed by the SAME polymorphic scope the
  agent runtime already carries (`PrimaryScopeEntity`/`PrimaryScopeRecordID` + `SecondaryScopes`).
  Any MJ app can tune which model a prompt runs on and how it samples, per scope, by editing rows.
  - **Entity** `__mj.ScopedPromptConfig` — scope columns (mirroring `ScopedPromptPart`) + nullable
    override columns; `Status`/`Priority`. Whole-row-wins by specificity (SecondaryScopes match >
    PrimaryScopeRecord > global, tie-broken by `Priority`); each non-null column overrides the
    prompt default, a NULL column inherits it.
  - **`ScopedPromptConfigResolver`** (`@memberjunction/ai-agents`) — cached on `AIEngine`
    (`ScopedPromptConfigs`); pluggable via `@RegisterClass`; resolves the single most-specific
    in-scope config. `ApplyScopedPromptConfig` overlays it onto the run params
    (model/vendor → `override`, configuration → `configurationId`, effort → `effortLevel`, sampling
    knobs → `additionalParameters`).
  - **`BaseAgent` wiring** — `preparePromptParams` resolves + applies the config using the run's
    existing scope, right before the params are returned. **Runtime-explicit overrides still win.**
  - `StopSequences` overlays as a trimmed `string[]` (the comma-delimited column is split before it
    reaches `additionalParameters`, matching the runner's array contract — not the raw string).
  - Unit tests for the resolver (cascade / priority / status / null-column inherit / runtime-wins,
    plus the StopSequences-array and ResponseFormat mappings).
  - **`@memberjunction/ai-prompts`** — two `AIPromptRunner` fixes:
    1. **Response format override is honored** — the run now prefers `additionalParameters.responseFormat`
       (set by `ApplyScopedPromptConfig`) over the prompt's own `ResponseFormat`, keeping `'Any'`-means-
       silent semantics. Previously a `ScopedPromptConfig.ResponseFormat` was a no-op (the runner only
       read `prompt.ResponseFormat`).
    2. **`Messages` logging** — records caller-supplied `conversationMessages` to `AIPromptRun.Messages`
       even without a template-rendered system prompt (previously dropped for the
       `templateMessageRole='none'` path, leaving `Messages` null).

### Patch Changes

- d526470: Fix the MergeRecords GraphQL mutation end-to-end. Server: rehydrate the input's plain `{ KeyValuePairs }` objects into `CompositeKey` class instances before calling the provider (every merge previously failed with "request.SurvivingRecordCompositeKey.Values is not a function"), and correct the `RecordMergeLogID` / `RecordMergeDeletionLogID` output field types from `Int` to `String` — merge log IDs are uniqueidentifiers since the v2 GUID migration, so successful merges failed at response serialization of the `RecordMergeLogID` GUID. Core: `CompleteMergeLogging` now writes each deletion log's ID back into `RecordStatus[].RecordMergeDeletionLogID` (it was created but never returned, so the field was always null), and `RecordMergeDetailResult.RecordMergeDeletionLogID` is typed `string | null` to match the GUID it actually carries (was `number | null`).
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
  - @memberjunction/ai-agent-manager-actions@5.46.0
  - @memberjunction/ai-agent-manager@5.46.0
  - @memberjunction/clustering-engine@5.46.0
  - @memberjunction/computer-use@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/tag-engine@5.46.0
  - @memberjunction/tag-engine-base@5.46.0
  - @memberjunction/ai-mcp-client@5.46.0
  - @memberjunction/computer-use-engine@5.46.0
  - @memberjunction/ai-bridge-base@5.46.0
  - @memberjunction/ai-bridge-ringcentral@5.46.0
  - @memberjunction/ai-bridge-teams@5.46.0
  - @memberjunction/ai-bridge-twilio@5.46.0
  - @memberjunction/ai-bridge-vonage@5.46.0
  - @memberjunction/ai-bridge-server@5.46.0
  - @memberjunction/remote-browser-base@5.46.0
  - @memberjunction/remote-browser-cdp@5.46.0
  - @memberjunction/remote-browser-selfhost@5.46.0
  - @memberjunction/remote-browser-server@5.46.0
  - @memberjunction/ai-vectordb@5.46.0
  - @memberjunction/ai-vectors-pinecone@5.46.0
  - @memberjunction/ai-vector-sync@5.46.0
  - @memberjunction/api-keys@5.46.0
  - @memberjunction/actions-apollo@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions-bizapps-accounting@5.46.0
  - @memberjunction/actions-bizapps-crm@5.46.0
  - @memberjunction/actions-bizapps-formbuilders@5.46.0
  - @memberjunction/actions-bizapps-lms@5.46.0
  - @memberjunction/actions-bizapps-social@5.46.0
  - @memberjunction/core-actions@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/auth-providers@5.46.0
  - @memberjunction/codegen-lib@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/communication-engine@5.46.0
  - @memberjunction/entity-communications-base@5.46.0
  - @memberjunction/entity-communications-server@5.46.0
  - @memberjunction/notifications@5.46.0
  - @memberjunction/communication-ms-graph@5.46.0
  - @memberjunction/communication-sendgrid@5.46.0
  - @memberjunction/component-registry-client-sdk@5.46.0
  - @memberjunction/credentials@5.46.0
  - @memberjunction/doc-utils@5.46.0
  - @memberjunction/encryption@5.46.0
  - @memberjunction/external-change-detection@5.46.0
  - @memberjunction/generic-database-provider@5.46.0
  - @memberjunction/graphql-dataprovider@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/integration-schema-builder@5.46.0
  - @memberjunction/interactive-component-types@5.46.0
  - @memberjunction/lists@5.46.0
  - @memberjunction/livekit-room-server@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/data-context@5.46.0
  - @memberjunction/data-context-server@5.46.0
  - @memberjunction/queue@5.46.0
  - @memberjunction/storage@5.46.0
  - @memberjunction/postgresql-dataprovider@5.46.0
  - @memberjunction/record-comparison@5.46.0
  - @memberjunction/redis-provider@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/scheduling-actions@5.46.0
  - @memberjunction/scheduling-engine-base@5.46.0
  - @memberjunction/scheduling-engine@5.46.0
  - @memberjunction/schema-engine@5.46.0
  - @memberjunction/search-engine@5.46.0
  - @memberjunction/server-extensions-core@5.46.0
  - @memberjunction/templates@5.46.0
  - @memberjunction/testing-engine@5.46.0
  - @memberjunction/testing-engine-base@5.46.0
  - @memberjunction/version-history@5.46.0
  - @memberjunction/esignature@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/config@5.46.0
  - @memberjunction/integration-progress-artifacts@5.46.0
  - @memberjunction/lists-base@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0
  - @memberjunction/scheduling-base-types@5.46.0

## 5.45.1

### Patch Changes

- 572d219: Render agent final-response streaming in the conversation chat. Adds an optional `kind` discriminator to agent streaming chunks — `'final-response'` marks deltas of the user-facing reply — passed through the server's PubSub payload; the conversation client now routes those chunks, accumulates deltas service-side, renders the growing text in the message bubble, and reconciles with the saved final message on completion. Unmarked streams (e.g. Loop-agent JSON turn envelopes) keep today's behavior exactly (dropped), so agents that don't opt in are unaffected.
- 108a1d3: Fix v5.45 migration bugs: dynamically resolve FK constraint name in APIKeyUsageLog cascade delete (SQL Server + PostgreSQL) and deactivate Skip agent instead of deleting it in Metadata Sync. Add commit-message version override (`[version:X.Y.Z]`) to publish workflow.
- aedfe44: Fix magic-link redemption on PostgreSQL. The atomic single-use consume SQL was T-SQL-only, so redemption on PG failed with a syntax error and minted no session. buildConsumeInviteSQL is now dialect-aware
- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agent-manager-actions@5.45.1
  - @memberjunction/ai-agent-manager@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/clustering-engine@5.45.1
  - @memberjunction/aiengine@5.45.1
  - @memberjunction/tag-engine@5.45.1
  - @memberjunction/computer-use-engine@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-vector-sync@5.45.1
  - @memberjunction/core-actions@5.45.1
  - @memberjunction/codegen-lib@5.45.1
  - @memberjunction/graphql-dataprovider@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/scheduling-engine@5.45.1
  - @memberjunction/templates@5.45.1
  - @memberjunction/testing-engine@5.45.1
  - @memberjunction/ai-vectors-pinecone@5.45.1
  - @memberjunction/communication-ms-graph@5.45.1
  - @memberjunction/generic-database-provider@5.45.1
  - @memberjunction/queue@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/search-engine@5.45.1
  - @memberjunction/communication-engine@5.45.1
  - @memberjunction/notifications@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/postgresql-dataprovider@5.45.1
  - @memberjunction/schema-engine@5.45.1
  - @memberjunction/external-change-detection@5.45.1
  - @memberjunction/entity-communications-server@5.45.1
  - @memberjunction/integration-schema-builder@5.45.1
  - @memberjunction/computer-use@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/tag-engine-base@5.45.1
  - @memberjunction/ai-mcp-client@5.45.1
  - @memberjunction/ai-bridge-base@5.45.1
  - @memberjunction/ai-bridge-ringcentral@5.45.1
  - @memberjunction/ai-bridge-teams@5.45.1
  - @memberjunction/ai-bridge-twilio@5.45.1
  - @memberjunction/ai-bridge-vonage@5.45.1
  - @memberjunction/ai-bridge-server@5.45.1
  - @memberjunction/remote-browser-base@5.45.1
  - @memberjunction/remote-browser-cdp@5.45.1
  - @memberjunction/remote-browser-selfhost@5.45.1
  - @memberjunction/remote-browser-server@5.45.1
  - @memberjunction/ai-vectordb@5.45.1
  - @memberjunction/api-keys@5.45.1
  - @memberjunction/actions-apollo@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions-bizapps-accounting@5.45.1
  - @memberjunction/actions-bizapps-crm@5.45.1
  - @memberjunction/actions-bizapps-formbuilders@5.45.1
  - @memberjunction/actions-bizapps-lms@5.45.1
  - @memberjunction/actions-bizapps-social@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/auth-providers@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/entity-communications-base@5.45.1
  - @memberjunction/communication-sendgrid@5.45.1
  - @memberjunction/component-registry-client-sdk@5.45.1
  - @memberjunction/config@5.45.1
  - @memberjunction/credentials@5.45.1
  - @memberjunction/doc-utils@5.45.1
  - @memberjunction/encryption@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/integration-progress-artifacts@5.45.1
  - @memberjunction/interactive-component-types@5.45.1
  - @memberjunction/lists-base@5.45.1
  - @memberjunction/lists@5.45.1
  - @memberjunction/livekit-room-server@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/data-context@5.45.1
  - @memberjunction/data-context-server@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/storage@5.45.1
  - @memberjunction/record-comparison@5.45.1
  - @memberjunction/redis-provider@5.45.1
  - @memberjunction/sql-dialect@5.45.1
  - @memberjunction/scheduling-actions@5.45.1
  - @memberjunction/scheduling-engine-base@5.45.1
  - @memberjunction/scheduling-base-types@5.45.1
  - @memberjunction/server-extensions-core@5.45.1
  - @memberjunction/testing-engine-base@5.45.1
  - @memberjunction/version-history@5.45.1
  - @memberjunction/esignature@5.45.1

## 5.45.0

### Minor Changes

- 6125dcd: Skill activation governance & observability (v5.45): double activation gate (AISkill.ActivationMode × AIAgent.SkillActivationMode, both defaulting to RequestedOnly — self-activation requires Auto×Auto; /skill user requests unaffected) via new GetAutoActivatableSkillsForAgent; AIAgent.RequirePlanMode forces plan mode on every root run; AIAgentRun.PlanMode stamps plan-mode runs; plan-mode runs block skill activations after approval (re-plan required); AIAgentRunStep.Skills JSON records per-step AgentSkillInvocation provenance (activation type, gate values, agent-stated reason) on Skill/Prompt/Actions/Sub-Agent steps with native-grant precedence; agent-run UX gains a Plan Mode header chip, Skill/Plan step icons, per-step skill chips, and a Skills drill-in tab with provenance cards.
- c1f2d3d: User Routines (P1.5): user-owned scheduled/monitoring routines that run an Agent, Action, or Prompt on a cron schedule. New UserRoutine/UserRoutineRecipient/UserRoutineRun schema; UserRoutineDispatcherDriver scheduled-job driver (1-minute sweep, claim-before-run, bounded concurrency, per-routine isolation, runs as the owner, Template-driven notifications with OnChange result-hash detection, RequestedSkillIDs pre-arming for Agent targets); pure UserRoutineProcessor schedule/notify primitives shared with MJUserRoutineEntityServer (NextRunAt on save, cron validation) and MJUserRoutineRecipientEntityServer (User-xor-Email); lazy non-startup UserRoutineEngine; new @memberjunction/ng-user-routines widget set (list/editor/history + command-center composite + slide-in, cancelable Before/After events, Agent-only creation with categorical ng-trees picker); conversations bottom-sidebar Routines section gated by ShowRoutines input AND entity-Read permission (hosted in both the generic workspace sidebar and Explorer's Chat wrapper); Routines Explorer app; pure cron preset/describe helpers now in @memberjunction/global (CronUtils); mj-tree gains a DefaultExpansion input ('first-level' | 'all' | 'none'); BaseScheduledJob gains IsHighFrequencyByDesign so by-design pollers (the routine dispatcher) opt out of the high-frequency cron warning; Agent-target routines run inside a dedicated per-routine Conversation (Application-scoped via the Routines app so it stays out of the default chat list; RunAgentInConversation writes proper user/assistant turns; standalone fallback when the app is absent); UserRoutine.ConversationID schema + open-conversation and open-execution-record event chains through the conversations hosts; server-side cascade delete (recipients + run bookkeeping) so routines that have run delete cleanly; agent picker is a compact mj-tree-dropdown (DefaultExpansion pass-through added); mj-slide-panel settles to transform:none when open so position:fixed descendants (dropdown panels) keep true viewport coordinates; time-relative sidebar/card/history text is snapshot-based (NG0100 fix); 16-test live integration suite + live Playwright E2E; Explorer notifications page rebuilt (day-grouped cards, sanitized HTML + Markdown message rendering with expand/collapse previews, snapshot relative times, removal of a test harness that created junk Conversations on Mark-All-Read) and the seeded routine notification template gains a compact Markdown Text body that the dispatcher now prefers for in-app delivery (the HTML document stays for email); new @memberjunction/ng-composer package extracts the conversations message composer (mention editor + dropdown + message input box) so the routine editor's InitialMessage field uses the mention editor without an ng-conversations dependency cycle — and the composer's mention/command triggers are PLUGGABLE: a generic ComposerTriggerProvider contract (TriggerChar/Key/Priority/GetSuggestions, generic MentionSuggestion with provider-supplied presets) with two supply modes (explicit [TriggerProviders] list, or ClassFactory discovery via @RegisterClass(ComposerTriggerProvider,'<key>') filtered by [ExcludedTriggerKeys]), leaving ng-composer with ZERO AI knowledge; the AI plugins moved to ng-conversations (composer-plugins: 'agent-mentions' '@' agents+users w/ configuration presets, 'record-mentions' '#' entities+queries, 'skill-commands' '/' skills — tree-shake-guarded by LoadComposerPlugins(); MentionAutocompleteService moved back to ng-conversations as a BaseSingleton engine shared by plugins and components) plus a new mj-ai-composer wrapped component that proxies the full mj-message-input-box surface with the AI triggers built in and familiar EnableAgentMentions/EnableEntityMentions/EnableSkillCommands convenience flags (the chat composer now uses it); the routine editor uses discovery mode with agent-mentions excluded.

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- e370816: Fix external-data-source single-record `Load` through the GraphQL transport (Explorer full-record forms).

  The generated single-record GraphQL query resolver ran `SELECT * FROM <baseView>` directly, which has no analogue for external-data-source entities — their data is proxied live from a remote system and no MJ view exists — so opening an external record's **full** form in Explorer failed (`InnerLoad returned false`), even though the grid (`RunView`) and the provider-level single-record `Load` already routed externally.
  - **`@memberjunction/server`**: new `ResolverBase.LoadExternalRecordByKey` loads an external record by primary key through a `BaseEntity` object, which the data provider dispatches to the external read router (the same path the grid uses), applying the same RLS gate and row post-processing (field decryption / datetime normalization) as the MJ-DB path.
  - **`@memberjunction/codegen-lib`**: the single-record resolver template now branches on `ExternalDataSourceID` — external entities call `LoadExternalRecordByKey`, while every MJ-DB entity keeps the identical `SELECT * FROM <baseView>` path (the branch is inert without the feature). Record-access audit logging (`AuditRecordAccess`) is preserved on the external branch.

  Verified end-to-end in Explorer against a live PostgreSQL source — the full read-only record form now renders the remote row.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [e370816]
- Updated dependencies [f99cbc1]
- Updated dependencies [11d5b4e]
- Updated dependencies [fbee64c]
- Updated dependencies [81a8aa2]
- Updated dependencies [82ca89b]
- Updated dependencies [b2927f1]
- Updated dependencies [b18fcd0]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
- Updated dependencies [d461df0]
  - @memberjunction/core@5.45.0
  - @memberjunction/graphql-dataprovider@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/codegen-lib@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/generic-database-provider@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/aiengine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/scheduling-engine@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/scheduling-engine-base@5.45.0
  - @memberjunction/ai-agent-manager-actions@5.45.0
  - @memberjunction/ai-agent-manager@5.45.0
  - @memberjunction/clustering-engine@5.45.0
  - @memberjunction/computer-use@5.45.0
  - @memberjunction/tag-engine@5.45.0
  - @memberjunction/tag-engine-base@5.45.0
  - @memberjunction/ai-mcp-client@5.45.0
  - @memberjunction/computer-use-engine@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-bridge-base@5.45.0
  - @memberjunction/ai-bridge-ringcentral@5.45.0
  - @memberjunction/ai-bridge-teams@5.45.0
  - @memberjunction/ai-bridge-twilio@5.45.0
  - @memberjunction/ai-bridge-vonage@5.45.0
  - @memberjunction/ai-bridge-server@5.45.0
  - @memberjunction/remote-browser-base@5.45.0
  - @memberjunction/remote-browser-cdp@5.45.0
  - @memberjunction/remote-browser-selfhost@5.45.0
  - @memberjunction/remote-browser-server@5.45.0
  - @memberjunction/ai-vectordb@5.45.0
  - @memberjunction/ai-vectors-pinecone@5.45.0
  - @memberjunction/ai-vector-sync@5.45.0
  - @memberjunction/api-keys@5.45.0
  - @memberjunction/actions-apollo@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions-bizapps-accounting@5.45.0
  - @memberjunction/actions-bizapps-crm@5.45.0
  - @memberjunction/actions-bizapps-formbuilders@5.45.0
  - @memberjunction/actions-bizapps-lms@5.45.0
  - @memberjunction/actions-bizapps-social@5.45.0
  - @memberjunction/core-actions@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/auth-providers@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/communication-engine@5.45.0
  - @memberjunction/entity-communications-base@5.45.0
  - @memberjunction/entity-communications-server@5.45.0
  - @memberjunction/notifications@5.45.0
  - @memberjunction/communication-ms-graph@5.45.0
  - @memberjunction/communication-sendgrid@5.45.0
  - @memberjunction/component-registry-client-sdk@5.45.0
  - @memberjunction/credentials@5.45.0
  - @memberjunction/doc-utils@5.45.0
  - @memberjunction/encryption@5.45.0
  - @memberjunction/external-change-detection@5.45.0
  - @memberjunction/integration-schema-builder@5.45.0
  - @memberjunction/interactive-component-types@5.45.0
  - @memberjunction/lists@5.45.0
  - @memberjunction/livekit-room-server@5.45.0
  - @memberjunction/data-context@5.45.0
  - @memberjunction/data-context-server@5.45.0
  - @memberjunction/queue@5.45.0
  - @memberjunction/storage@5.45.0
  - @memberjunction/postgresql-dataprovider@5.45.0
  - @memberjunction/record-comparison@5.45.0
  - @memberjunction/redis-provider@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/scheduling-actions@5.45.0
  - @memberjunction/schema-engine@5.45.0
  - @memberjunction/search-engine@5.45.0
  - @memberjunction/server-extensions-core@5.45.0
  - @memberjunction/templates@5.45.0
  - @memberjunction/testing-engine@5.45.0
  - @memberjunction/testing-engine-base@5.45.0
  - @memberjunction/version-history@5.45.0
  - @memberjunction/esignature@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/integration-progress-artifacts@5.45.0
  - @memberjunction/scheduling-base-types@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0
  - @memberjunction/config@5.45.0
  - @memberjunction/lists-base@5.45.0
  - @memberjunction/sql-dialect@5.45.0

## 5.44.0

### Minor Changes

- 3633fbb: Agent Skills, Plan Mode, and realtime widget UX.

  **Agent Skills** — portable `SKILL.md` import/export, a first-class Skill step wired into the Loop agent runtime, Skills engine caching + agent-gating resolution, the `AI Skills` resource type with "Can Share Skills" authorization, and the AI Skill sharing panel in the entity forms. Includes the skill-markdown converter/operations and the generated entity + resolver surface for the new Skill entities.

  **Plan Mode** — a human-in-the-loop plan-approval gate for the Loop agent (server + client), threaded through the agent client session/types, the GraphQL AI client, and the conversations composer/message-input UI so a run can pause for plan review before executing.

  **Realtime voice widget UX** — fixes and consolidation in `@memberjunction/ng-conversations`:
  - Fixed `NG0100 ExpressionChangedAfterItHasBeenCheckedError` when opening the Details panel (defer the `ResizeObserver` seed + callback to a microtask).
  - The surface/Details panel is now an independent right-hand peek gated on available width (not console chrome / text-reveal), so opening Details keeps the glowing orb and toggling captions off no longer removes the panel; the orb also returns immediately on captions-off.
  - Type-to-compose: any printable keystroke opens the composer and seeds itself as the first character (removed the dedicated "T" hotkey + hint).
  - Control consolidation: the banner is now state + window-chrome only (removed duplicate Captions/End controls, folded "pure audio" into the gear's Density = Simple); Captions is promoted to a first-class control in the compact lean dock.

  **Remote Browser** — `RemoteBrowserSnapshot` now honors its documented best-effort contract: it returns an empty snapshot instead of throwing when the underlying browser adapter has been torn down, so the client's periodic live-view poll never surfaces a recurring GraphQL error (with unit coverage).

- 1367fbb: AI Skill permissions (full agent parity) + `/skill` composer invocation. Skills now use the same dedicated-table, **open-by-default** permission model as AI Agents via `MJ: AI Skill Permissions`: a cached runtime helper (`AISkillPermissionHelper`, open-by-default) and a unified-engine provider (`AISkillPermissionProvider`, closed-by-default / Sharing Center), grantee-exclusivity enforced by `MJAISkillPermissionEntityServer`, and a `GetSkillsForAgent(agent, user?)` filter so the model's skill catalog is intersected with the acting user's Run permission. The old `AI Skills` Resource-Type sharing is retired in favor of a skill-scoped permissions grid (`SkillPermissionsPanel`/`Dialog`/`Service`), with the `Can Share Skills` authorization repointed to it. End users invoke a skill for a message by typing `/skill-name` in the conversation composer (mirrors `@agent`/`#entity`; picker filtered by permission, chips use `AISkill.IconClass`/`Color`); selected IDs thread through the client → resolver → runtime chain as `ExecuteAgentParams.requestedSkillIDs` (both the `RunAIAgent` and `RunAIAgentFromConversationDetail` mutations), and `BaseAgent.preActivateRequestedSkills` activates them at run start only if they survive the guard (agent-accepted ∩ user-permitted). Requires the companion Agent Skills migration + CodeGen.
- 6f74b17: Add an LLM/agentic reasoning pass on top of the embedding/vector duplicate-detection pipeline — "vectors filter, reasoning validates". A small/fast LLM judges high-probability vector candidates (Merge / NotDuplicate / Uncertain) to shrink the human-review set, strengthening or weakening the vector score rather than replacing it. Adds a dual-provider reasoning seam (Prompt/Agent), per-entity gating (EnableLLMReasoning, ReasoningThreshold, AutomationLevel), per-candidate verdict/audit columns, the new @memberjunction/record-comparison engine + resolver/client, and an in-place reasoning UI in the duplicates dashboard. Fully back-compat: EnableLLMReasoning defaults to 0, leaving the vector-only path byte-for-byte unchanged.
- aa9102d: feat(media+realtime): generic media player, end-to-end media streaming, and the realtime/LiveKit recording stack

  A new media + recording platform spanning the player, storage, server, and the realtime/voice stack.

  **Generic media player (`@memberjunction/ng-media-player`, new package)** — a framework-agnostic
  `mj-media-player` (transport, click/drag scrubber, playback speed, ±skip, keyboard, fullscreen,
  multi-track video grid, a real decoded audio waveform that doubles as the scrubber and accepts
  precomputed `MediaTrack.Peaks`, a time-synced clickable transcript, loading/buffering state with an
  `aria-live` status, cancelable `Before*` events, and an imperative API) plus an MJStorage-bound
  `mj-storage-media-player` that resolves a `FileID` to an authenticated, range-streamed source. The
  artifact audio/video viewers and previews now embed it.

  **MJStorage streaming (`@memberjunction/storage`)** — `FileStorageBase.GetObjectStream` +
  `SupportsStreaming` + `StreamingNotSupportedError`, implemented for all seven drivers (Box, AWS S3,
  Azure, GCS, Google Drive, SharePoint, Dropbox).

  **Authenticated media delivery (`@memberjunction/server`)** — a `CreateMediaAccessToken` mutation
  (short-lived, permission-gated, returns precomputed waveform peaks) and a `GET /media/:fileId?token=`
  HTTP-Range streaming route — any stored asset is served to the browser by `FileID` with real
  streaming + permissions, no public links.

  **Realtime co-agent recording (`@memberjunction/ng-conversations`, `@memberjunction/ai-realtime-client`,
  `@memberjunction/ai-agents`)** — client-direct sessions record a seekable 16-bit WAV with capture-time
  waveform peaks (a `peaks.json` sidecar); the agent's remote audio is mixed in when its WebRTC track
  lands (`OnRemoteMediaStream`/`AttachRemoteStream`); transcript cue timing anchors to real audio onset
  across tool-call gaps; recorded sessions stream back through the player. Plus reactive fixes
  (`ConversationEngine.EnsureConversationLoaded` in `@memberjunction/core-entities`) so new conversations
  and recordings appear without a refresh.

  **LiveKit meeting recording (`@memberjunction/livekit-room-server`, `@memberjunction/server`,
  `@memberjunction/graphql-dataprovider`, `@memberjunction/ng-mj-livekit-room`)** — egress output is
  registered as an `MJ: Files` row linked to the Meeting-Room `Conversation` (new `RecordingFileID` /
  `EgressID`), with point-at-sink or copy-to-canonical storage, and played back in the Meet UI.

  **Realtime surface-tab overhaul (`@memberjunction/ng-conversations`)** — channel tabs appear only once
  used (Whiteboard excepted), each color/icon-coded; the Activity tab is gated, restyled, and
  right-aligned; agent-run artifacts move out of per-artifact tabs into the Activity tab with a
  resizable, `UserInfoEngine`-persisted split viewer.

  The Media channel can now show MJStorage files (`fileId`) in addition to URLs. The realtime
  recordings dashboard (`@memberjunction/ng-dashboards`) and CodeGen-regenerated entity forms
  (`@memberjunction/ng-core-entity-forms`) reflect the new recording fields.

- 2f926df: feat(prompt-parts): scope-aware, pluggable prompt construction (ScopedPromptPart + PromptComponentResolver)

  Adds a first-class, scope-aware prompt-construction primitive to MJ core. `ScopedPromptPart` is a
  small, named, role-tagged fragment of prompt text attached to an `AIPrompt` and optionally narrowed
  by the **same polymorphic scope the agent runtime already carries for memory** (`PrimaryScopeEntity`/
  `PrimaryScopeRecordID` + `SecondaryScopes`). Any MJ app can control LLM behavior per scope by editing
  rows, not code.
  - **Entity + controls:** `__mj.ScopedPromptPart` with `Name`, `Role`, `Sort`, `Text`, `Status`, the
    polymorphic scope columns, and the resolver controls `MergeBehavior` (`Override` | `Append`) and
    `Priority`. The inclusion rule is data-driven, not hardcoded.
  - **Resolution + assembly:** cached on `AIEngine` (`ScopedPromptParts`); resolved by
    `PromptComponentResolver` — a **template-method** class whose protected hooks (`getCandidates`,
    `isInScope`, `score`, `selectIncluded`, `order`) are the extension points. Within a part `Name`,
    the most-specific scope wins (`Override`) or all in-scope parts accumulate (`Append`); distinct
    names compose additively. Roles are preserved (System/User/Assistant) — assembled messages drive
    the model directly, not flattened.
  - **Pluggable:** the agent runtime obtains the resolver via
    `MJGlobal.ClassFactory.CreateInstance(PromptComponentResolver)`, so a downstream consumer can
    `@RegisterClass(PromptComponentResolver) class X extends PromptComponentResolver { … }` and override
    the protected hooks for custom inclusion/scope logic — **no core change required**.
  - **Agent wiring:** `BaseAgent` resolves + injects scoped parts (role-faithful) alongside memory/RAG,
    using the run's existing primary/secondary scopes.

  Verified by unit tests (`PromptComponentResolver`) and a full agent run demonstrating the scope cascade.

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
- Updated dependencies [e315b2f]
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
  - @memberjunction/graphql-dataprovider@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/codegen-lib@5.44.0
  - @memberjunction/ai-vectordb@5.44.0
  - @memberjunction/record-comparison@5.44.0
  - @memberjunction/storage@5.44.0
  - @memberjunction/livekit-room-server@5.44.0
  - @memberjunction/esignature@5.44.0
  - @memberjunction/auth-providers@5.44.0
  - @memberjunction/ai-agent-manager@5.44.0
  - @memberjunction/core-actions@5.44.0
  - @memberjunction/scheduling-engine@5.44.0
  - @memberjunction/testing-engine@5.44.0
  - @memberjunction/ai-agent-manager-actions@5.44.0
  - @memberjunction/clustering-engine@5.44.0
  - @memberjunction/tag-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/computer-use-engine@5.44.0
  - @memberjunction/ai-vector-sync@5.44.0
  - @memberjunction/skip-types@5.44.0
  - @memberjunction/templates@5.44.0
  - @memberjunction/ai-vectors-pinecone@5.44.0
  - @memberjunction/communication-ms-graph@5.44.0
  - @memberjunction/generic-database-provider@5.44.0
  - @memberjunction/queue@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/search-engine@5.44.0
  - @memberjunction/tag-engine-base@5.44.0
  - @memberjunction/ai-mcp-client@5.44.0
  - @memberjunction/ai-bridge-server@5.44.0
  - @memberjunction/remote-browser-base@5.44.0
  - @memberjunction/remote-browser-server@5.44.0
  - @memberjunction/api-keys@5.44.0
  - @memberjunction/actions-apollo@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions-bizapps-accounting@5.44.0
  - @memberjunction/actions-bizapps-crm@5.44.0
  - @memberjunction/actions-bizapps-formbuilders@5.44.0
  - @memberjunction/actions-bizapps-lms@5.44.0
  - @memberjunction/actions-bizapps-social@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/communication-engine@5.44.0
  - @memberjunction/entity-communications-base@5.44.0
  - @memberjunction/entity-communications-server@5.44.0
  - @memberjunction/notifications@5.44.0
  - @memberjunction/communication-sendgrid@5.44.0
  - @memberjunction/doc-utils@5.44.0
  - @memberjunction/encryption@5.44.0
  - @memberjunction/external-change-detection@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/lists@5.44.0
  - @memberjunction/data-context@5.44.0
  - @memberjunction/scheduling-actions@5.44.0
  - @memberjunction/scheduling-engine-base@5.44.0
  - @memberjunction/testing-engine-base@5.44.0
  - @memberjunction/version-history@5.44.0
  - @memberjunction/computer-use@5.44.0
  - @memberjunction/remote-browser-cdp@5.44.0
  - @memberjunction/remote-browser-selfhost@5.44.0
  - @memberjunction/component-registry-client-sdk@5.44.0
  - @memberjunction/integration-schema-builder@5.44.0
  - @memberjunction/interactive-component-types@5.44.0
  - @memberjunction/data-context-server@5.44.0
  - @memberjunction/postgresql-dataprovider@5.44.0
  - @memberjunction/redis-provider@5.44.0
  - @memberjunction/schema-engine@5.44.0
  - @memberjunction/server-extensions-core@5.44.0
  - @memberjunction/integration-progress-artifacts@5.44.0
  - @memberjunction/scheduling-base-types@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0
  - @memberjunction/config@5.44.0
  - @memberjunction/lists-base@5.44.0
  - @memberjunction/sql-dialect@5.44.0

## 5.43.0

### Minor Changes

- 9f6aa87: Generic fire-and-forget save queue, realtime multi-agent floor control, and telemetry fixes.

  **Generic fire-and-forget save queue** (`@memberjunction/global`, `@memberjunction/core`, + adopters) — de-duplicates the hand-rolled "INSERT (fire-and-forget) → chained UPDATE" persistence pattern and makes the "stuck at Running" race structurally impossible:
  - `KeyedSerialTaskQueue` (`@memberjunction/global`) — entity-agnostic per-key serial task chain: same-key tasks serialize, different keys run concurrently, failures are tallied for `flush()` and never propagate. Self-bounding (in-flight set + failure counters), so a long-lived queue that never flushes doesn't grow.
  - `BaseEntitySaveQueue` (`@memberjunction/core`) — entity façade: `Insert` / `Update(entity, applyMutation?)` / `Flush`, with an optional `onError` hook for structured logging. `Update`'s mutation runs _inside_ the post-INSERT task, so it can never be reverted by the INSERT's reload.
  - Adopted in all three hand-rolled copies + the new consumer: `GenericProcessRunTracker` (`@memberjunction/record-set-processor`), `AgentRunStepSaveQueue` (`@memberjunction/ai-core-plus`), `ActionEngine`'s execution log (`@memberjunction/actions`), and `AIPromptRunner` / `AIModelRunner` (`@memberjunction/ai-prompts`). Also fixes a pre-existing `MJLruCache` mock gap in the Actions/Engine test suite.

  **Realtime** (`@memberjunction/ai`, `@memberjunction/ai-bridge-server`, `@memberjunction/ai-gemini`, `@memberjunction/ai-openai`, `@memberjunction/livekit-room-server`, `@memberjunction/ng-livekit-room`) — multi-agent floor control, Gemini meeting mode, the session capability surface with first-agent re-gating, and an idle reaper.

  **Telemetry / core** (`@memberjunction/core`, `@memberjunction/server`) — cacheability-aware duplicate-RunView suggestion for `AllowCaching=false` entities; fixes the telemetry pagination-fingerprint false-duplicate and batches the janitor channel reads.

### Patch Changes

- b98366b: Integration framework hardening for wide-catalog and multi-level connectors (extracted from the 20-connector close-out; no connector-specific code).
  - **Wide-table safety (dialect-driven in-row size + column-count limits).** The row-size knowledge now lives in the dialect abstraction, not in platform string-branching: `SQLDialect` gains `MaxInRowSizeBytes` (SQL Server `8060`, PostgreSQL `null`), `MaxColumnCount` (SQL Server `1024`, PostgreSQL `1600`), and `EstimateInRowBytes(rawSqlType)` (SQL Server's per-type in-row footprint; base default a conservative off-row pointer). `SchemaBuilder` consumes these via `GetDialect()` — for a dialect with a hard in-row limit it keeps all primary-key columns + a declared-priority core subset within budget, defers the rest (they still sync and land in `__mj_integration_CustomOverflow`), and emits a structured warning instead of shipping a table that fails every `INSERT` with `Cannot create a row of size … greater than 8060`; a dialect with no in-row limit (PostgreSQL/TOAST) only gets a soft advisory near its column-count cap. `IntegrationEngine` adds an env-clamped per-table column ceiling (`MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE`, max 1000 = SQL Server's 1024 minus framework column headroom) so column-count-driven failures degrade to a reversible auto-disable at apply time. Proven on netFORUM (wide objects 8/17 → 15/17, zero 8060 INSERT failures); 17 row-size unit tests.
  - **Multi-level template-var traversal.** `BaseRESTIntegrationConnector.ResolveParentForVar` adds a per-variable parent map (`Configuration.parentObjectNames` `{ "<var>": "<SiblingObject>" }`, with optional `parentObjectIDFieldNames`), checked before the existing single-valued `parentObjectName`. This lets a path with more than one template variable (e.g. `/events/{eventCode}/sessions/{sessionCode}/…`) resolve each variable to its own parent object instead of collapsing both to one parent and tripping the `PARENT_CYCLE` guard (→ 0 rows). Backward-compatible: connectors that declare no `parentObjectNames` are unaffected.
  - **Large-catalog ApplyAll performance.** `IntegrationDiscoveryResolver.createEntityAndFieldMaps` reuses the already-in-memory persisted field schema (built in Phase 1) instead of issuing a live per-object `DiscoverFields` describe in a sequential loop, and resolves the target entity via an `O(1)` `schema.table → EntityInfo` map instead of an `O(N²)` scan. This removes the per-object round-trips and ~millions of comparisons that pushed very large catalogs (e.g. Salesforce's ~1,695 objects) past the client timeout with zero maps created.

- Updated dependencies [40eb4e0]
- Updated dependencies [d94275b]
- Updated dependencies [fe89e68]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/codegen-lib@5.43.0
  - @memberjunction/postgresql-dataprovider@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/ai-bridge-server@5.43.0
  - @memberjunction/livekit-room-server@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/integration-schema-builder@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/ai-agent-manager-actions@5.43.0
  - @memberjunction/ai-agent-manager@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/clustering-engine@5.43.0
  - @memberjunction/computer-use@5.43.0
  - @memberjunction/aiengine@5.43.0
  - @memberjunction/tag-engine@5.43.0
  - @memberjunction/tag-engine-base@5.43.0
  - @memberjunction/ai-mcp-client@5.43.0
  - @memberjunction/computer-use-engine@5.43.0
  - @memberjunction/remote-browser-base@5.43.0
  - @memberjunction/remote-browser-cdp@5.43.0
  - @memberjunction/remote-browser-selfhost@5.43.0
  - @memberjunction/remote-browser-server@5.43.0
  - @memberjunction/ai-vectordb@5.43.0
  - @memberjunction/ai-vectors-pinecone@5.43.0
  - @memberjunction/ai-vector-sync@5.43.0
  - @memberjunction/api-keys@5.43.0
  - @memberjunction/actions-apollo@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/actions-bizapps-accounting@5.43.0
  - @memberjunction/actions-bizapps-crm@5.43.0
  - @memberjunction/actions-bizapps-formbuilders@5.43.0
  - @memberjunction/actions-bizapps-lms@5.43.0
  - @memberjunction/actions-bizapps-social@5.43.0
  - @memberjunction/core-actions@5.43.0
  - @memberjunction/auth-providers@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/communication-engine@5.43.0
  - @memberjunction/entity-communications-base@5.43.0
  - @memberjunction/entity-communications-server@5.43.0
  - @memberjunction/notifications@5.43.0
  - @memberjunction/communication-ms-graph@5.43.0
  - @memberjunction/communication-sendgrid@5.43.0
  - @memberjunction/component-registry-client-sdk@5.43.0
  - @memberjunction/doc-utils@5.43.0
  - @memberjunction/encryption@5.43.0
  - @memberjunction/external-change-detection@5.43.0
  - @memberjunction/generic-database-provider@5.43.0
  - @memberjunction/graphql-dataprovider@5.43.0
  - @memberjunction/interactive-component-types@5.43.0
  - @memberjunction/lists@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/data-context@5.43.0
  - @memberjunction/data-context-server@5.43.0
  - @memberjunction/queue@5.43.0
  - @memberjunction/storage@5.43.0
  - @memberjunction/redis-provider@5.43.0
  - @memberjunction/scheduling-actions@5.43.0
  - @memberjunction/scheduling-engine-base@5.43.0
  - @memberjunction/scheduling-engine@5.43.0
  - @memberjunction/schema-engine@5.43.0
  - @memberjunction/search-engine@5.43.0
  - @memberjunction/server-extensions-core@5.43.0
  - @memberjunction/skip-types@5.43.0
  - @memberjunction/templates@5.43.0
  - @memberjunction/testing-engine@5.43.0
  - @memberjunction/testing-engine-base@5.43.0
  - @memberjunction/version-history@5.43.0
  - @memberjunction/esignature@5.43.0
  - @memberjunction/integration-progress-artifacts@5.43.0
  - @memberjunction/scheduling-base-types@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0
  - @memberjunction/config@5.43.0
  - @memberjunction/lists-base@5.43.0

## 5.42.0

### Minor Changes

- 9b9b484: Field active-status enforcement relocation, plus the "Meet" app rename, quieter operational logging, and a telemetry suppression refinement.

  **Field active-status enforcement (`@memberjunction/core`, `@memberjunction/generic-database-provider`)**
  - Deprecated-field warnings and disabled-field exceptions are now enforced at the field-access boundary genuine code flows through — `BaseEntity.Get()`, `Set()`, and `SetMany()` (what the generated strongly-typed accessors call) — instead of on the low-level `EntityField.Value` accessor. This flips a leaky blocklist (assert on every `.Value` touch, then suppress at each internal call site) into a precise allowlist, and fixes false deprecation warnings emitted on every load/save of a record that merely _contains_ a deprecated column (e.g. `"MJ: AI Agent Runs".AgentState`) even when no code uses it.
  - New memoized `EntityInfo.HasInactiveFields` fast-path gate: entities whose fields are all `Active` (the vast majority) pay only a single cached boolean check in the hot read/write paths.
  - `EntityField.ActiveStatusAssertions` is retained as a `@deprecated` no-op for backward compatibility; the six now-redundant internal suppression toggles were removed. Warning caller strings are now accurate (`BaseEntity.Get`/`Set`) instead of the misleading `"EntityField.Value setter"`.

  **Telemetry (`@memberjunction/core`)**
  - Suppress "load this into a dedicated engine cache" telemetry suggestions for entities that have explicitly opted out of caching (`EntityInfo.AllowCaching = false`), reusing the existing flag as the single source of truth.

  **Quieter operational logging (`@memberjunction/scheduling-engine`, `@memberjunction/ai-agents`, `@memberjunction/server`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`)**
  - Scheduled-job no-op runs (e.g. the Agent Memory Manager finding no new activity) now collapse to the engine's `Starting`/`Completed` heartbeat; the per-agent and memory-manager internal traces are verbose-only.
  - Cleaner server startup logging: transient boot spinner, true total timing, less redundant output, and the `CustomColumnPromoter` registration log demoted to verbose-only.

  **"Meet" app + local LiveKit dev (`@memberjunction/ng-explorer-core`, `@memberjunction/livekit-room-server`, `@memberjunction/auth-providers`, `@memberjunction/server`)**
  - Renamed the Realtime app to "Meet", with the Live Room now defaulting to the Realtime co-agent instead of starting with no agent, plus a local LiveKit dev server and supporting docs.

- e7c2437: Goal-driven browser control — blend computer-use with the remote browser so a realtime agent (or human) sets a high-level goal ("log into this site and open the latest invoice") and computer-use plans + executes it, instead of issuing granular actions.
  - **`@memberjunction/remote-browser-base`**: `IRemoteBrowserSession.RunComputerUseGoal(goal, options)` + `RemoteBrowserGoalResult` / `RunComputerUseGoalOptions` (with `OnProgress`, `Signal`, `ContextUser`, and `AgentRunID`/`AgentRunStepID` for narration, barge-in, per-user execution, and run-step observability). The `ComputerUse` vs `NativeAI` strategy is resolved by the existing `resolveControlStrategy`.
  - **`@memberjunction/remote-browser-cdp`**: `CdpRemoteBrowserSession.RunComputerUseGoal` drives MJ computer-use against the session's **own** already-attached `PlaywrightBrowserAdapter` (the same instance/CDP connection the human watches — no second browser), behind an injectable `ComputerUseGoalRun` seam (`SetGoalEngineFactory`). **Model-blind credential injection**: a `Context` object's `{{label}}` tokens are substituted with real values in a _cloned_ action at the CDP boundary, so neither the realtime model nor the computer-use controller ever sees the value (the recorded/logged action stays templated).
  - **`@memberjunction/remote-browser-server`**: `RemoteBrowserEngine.AchieveGoal(agentSessionID, goal, opts)` + the pure, testable `dispatchRemoteBrowserGoal()` strategy switch. **Collaborative pause-on-takeover**: a granted human takeover (or session end) aborts the in-flight goal so the computer-use loop pauses cooperatively rather than racing the human on the shared browser.
  - **`@memberjunction/computer-use-engine`**: controller auto-selection now prefers the highest-power LLM that advertises **Image input** modality (vision-capable), falling back to the plain highest-power LLM so selection never hard-fails (`pickHighestPowerVisionLLM`). New `AgentRunStepTracker` nests a child `Prompt` step per controller/judge prompt under the goal's parent step (linking each prompt run via `TargetLogID`), with the per-prompt step writes **fire-and-forget** (queued, flushed once at goal end) so an N-iteration goal pays no synchronous DB round-trips on its hot loop.
  - **`@memberjunction/ai-core-plus`**: new shared, single-source-of-truth step machinery — `initAgentRunStep` / `finalizeAgentRunStep` (field-level create/finalize semantics) AND `AgentRunStepSaveQueue` (the fire-and-forget INSERT/chained-UPDATE/`IgnoreDirtyState`/flush orchestration), reused by both `BaseAgent` and the Computer Use tracker (no copy-paste).
  - **`@memberjunction/ai-agents`**: `BaseAgent` refactored to delegate step field population to the shared helpers AND its save orchestration to the shared `AgentRunStepSaveQueue` (behavior-preserving; full 1348-test suite green).
  - **`@memberjunction/server`**: `ExecuteRemoteBrowserGoal` GraphQL mutation **+ production binding** — `MJProgressComputerUseEngine` (MJ prompt-runner routing, vision-model auto-selection, media persistence, progress narration) is bound to the CDP goal-engine seam at startup via `BindRemoteBrowserGoalEngine`. **Run-step observability**: the resolver creates one parent "Browser goal" `Tool` step on the realtime co-agent run (`beginBrowserGoalStep`) and threads it down so the goal's prompt runs nest under it.
  - **`@memberjunction/ng-conversations`**: `browser_AchieveGoal` realtime tool + channel route to the goal mutation.

  77 new unit tests (cdp 22, remote-browser-server 7, computer-use-engine 15, ai-core-plus 16 step helpers + save-queue, @memberjunction/server 15 goal-engine glue, ai-agents 2 createStepEntity nesting/target/InputData paths) plus the full 1350-test ai-agents suite green after the behavior-preserving refactor. Credentials use MJ's model-blind context-variable injection. No migrations. Live browser + LLM validation is the only step deferred — see `plans/realtime/computer-use-remote-browser-blend.md`.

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

- 5fde509: Add the LiveKit room UX stack — a full-featured, framework-portable LiveKit client plus the MJ realtime-bridge binding, server token/egress support, and an Explorer surface.
  - **`@memberjunction/livekit-room-core`** (new): framework-agnostic pure-TS room controller over `livekit-client` — observable room state, participants, active speakers, audio meters, device control, data-channel messages, audio-autoplay unblock, Krisp noise filter, background blur/virtual background, E2EE, room-free media preview, and a deep **cancelable event architecture** (`event.Cancel = true`).
  - **`@memberjunction/ng-livekit-room`** (new): super-featured portable Angular UI (`mj-livekit-room`) — gallery / active-speaker / **split-view (draggable splitter)** / audio-only layouts with a live switcher, A/V/screen controls, data-channel chat, device + settings menu (noise filter / background blur), **PreJoin lobby**, **StartAudio** unblock, click-to-pin, **agent-state visualizer**, **collaborative whiteboard** (reuses `@memberjunction/ng-whiteboard`, synced over the data channel — agent co-authoring supported), recording control, and E2EE. Every feature gated by a PascalCase `@Input`; core events re-surfaced as `@Output`s. MJ design tokens with fallbacks.
  - **`@memberjunction/livekit-room-server`** (new): scoped client/bot token minting (`livekit-server-sdk`), `LiveKitAgentRoomCoordinator` session-start harness (opens a realtime session → `AIBridgeEngine.StartBridgeSession`), and `LiveKitEgressService` recording.
  - **`@memberjunction/ng-mj-livekit-room`** (new): MJ binding (`mj-livekit-agent-room`) resolving tokens / starting agent sessions / recording via the RealtimeBridge GraphQL surface.
  - **`@memberjunction/graphql-dataprovider`**: adds `GraphQLLiveKitClient` (mint token, start agent room session, start/stop recording).
  - **`@memberjunction/server`**: adds `RealtimeBridgeResolver` (`MintLiveKitClientToken`, `StartLiveKitAgentRoomSession`, `StartLiveKitRecording`, `StopLiveKitRecording`).
  - **`@memberjunction/ng-explorer-core`**: registers a `LiveKitRoomResource` so the room can be opened as an Explorer tab.

  Tests: 74 unit tests across the stack (core 22, server 15, ng-livekit-room 26, GraphQL client 6, resolver 5). No migrations. The agent-talking path additionally requires the deployment to bind a realtime-session factory on `LiveKitAgentRoomCoordinator.Instance` and the LiveKit native room client (`@livekit/rtc-node`) — the documented deployment seams.

- 4ec1732: Make the Meet app's LiveKit Live Room work end-to-end (default agent resolution, realtime model fallback, real backing session row, bridge-driver registration, connect timeout, and active device selection), then build it into a multi-party experience: a pre-join agent picker, threading a target agent so the co-agent actually responds, in-room add/remove of agents, and shareable human invite links. Also improves Entity Vector Sync with a concise per-document summary, verbose-gated pipeline logging, and a batched Entity Record Document existence read that replaces an N+1 query storm.
- 0fa3cbc: Record Set Processing & Record Processes, plus the Remote Operations primitive.

  **Remote Operations** (`@memberjunction/core`, `@memberjunction/global`, `@memberjunction/graphql-dataprovider`, `@memberjunction/server`) — a typed, provider-routed capability the browser and server both invoke through one call site, the peer of `BaseEntity` (CRUD) and `RunView` (set reads):
  - `BaseRemotableOperation<TInput,TOutput>` with `OperationKey` / `RequiredScope` / `RequiresSystemUser` / `ExecutionMode`; `Execute()` routes per-provider, `ExecuteServer()` runs in-process and never throws on logical failure.
  - `IRemoteOperationProvider.RouteOperation` on `ProviderBase` (the documented power tool), in-process dispatch in `DatabaseProviderBase`, GraphQL marshalling in `GraphQLDataProvider`, and the single generic `ExecuteRemoteOperation` resolver that composes the existing API-key-scope + user-permission auth chain.
  - Genericized value-mapping resolver in `@memberjunction/global` (`getValueAtPath` / `resolveMappingRef` / `resolveValueMapping`) — one canonical mapping engine over pluggable named sources.

  **Record Set Processing substrate** (`@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`) — a hardened iterate-a-record-set-and-do-work engine with three pluggable seams (source / processor / run-tracker): batching, bounded concurrency, rate limiting, circuit breaker, checkpoint/resume, and pause/cancel. Ships Array/View/List/Filter/Keyset sources; Action / Agent / Infer record processors; a uniform `WriteBackProcessor` that applies an `OutputMapping` (fields / child record) to any work type; the `RecordProcessExecutor` facade (Scope→source, Work→processor); and the `RecordProcess.RunNow` / `GetRunStatus` / `Pause` / `Resume` / `Cancel` control operations.

  **Record Processes facade** (`@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/scheduling-engine`, `@memberjunction/actions`) — the `MJ: Record Processes` definition (Work × Scope × Trigger) plus generic `MJ: Process Runs` / `Process Run Details` tracking and the `MJ: Remote Operations` registry. `MJRecordProcessEntityServer` reconciles the owned recurrence Scheduled Job on save; `RecordProcessScheduledJobDriver` runs a process on its cron schedule and links each `ProcessRun` back to its `ScheduledJobRun`; the Entity Action `GetRecordList` View/List fan-out backs scoped iteration.

### Patch Changes

- 256ab06: Fix agent-run steps (and prompt runs) occasionally stuck at `Status='Running'` / `CompletedAt=NULL`.

  When a step finished fast enough that its fire-and-forget INSERT was still in flight, the in-memory
  finalize mutation (`Completed`) was reverted by the INSERT's post-save reload
  (`BaseEntity.finalizeSave` → `init()` + `SetMany(insertedRow)`), and the chained force-persisted UPDATE
  then wrote the stale `Running` row. Predominantly hit fast Actions, but any fast step (e.g. a
  quick/cached prompt) could be affected.

  The fire-and-forget save queue now applies finalize/`TargetLogID` mutations INSIDE the post-INSERT
  continuation (after the reload), so they survive: `AgentRunStepSaveQueue.QueueUpdate` gains an optional
  `applyMutation` callback, `finalizeAgentRunStep` gains a `completedAt` option for deterministic re-apply,
  and `BaseAgent.finalizeStepEntity` + the three `TargetLogID` callback sites re-assert their values
  post-INSERT. `AIPromptRunner.updatePromptRun` now awaits the initial INSERT before mutating the final
  state. This mirrors the already-correct `ActionEngine.finalizeActionLog` pattern (which has zero stuck
  rows). Adds regression tests covering the race and the legacy clobber.

  Also removes a per-chunk `console.log` in `RunAIAgentResolver`'s streaming callback (debug noise that
  became hot once single-model prompt streaming was enabled).

- a37bc0c: Fix RemoteBrowserAudioStream unit test by adding a stub BaseArtifactToolLibrary export to the inert ai-core-plus mock, satisfying the runtime base class pulled in transitively via the artifact-tool manager.
- 78f834d: Wire the realtime-session factory so a LiveKit-bridged agent actually talks. Adds `BaseAgent.StartBridgeRealtimeSession()` — opens a raw `IRealtimeSession` for the agent (reusing the same model resolution + system-prompt/memory assembly as the client-direct realtime path, minus the RealtimeSessionRunner since the bridge engine owns turn-taking) — and `CreateBridgeRealtimeSession`, the provider-agnostic factory that resolves the agent + instantiates its `BaseAgent` and calls it. `RealtimeBridgeResolver` binds the factory onto `LiveKitAgentRoomCoordinator` at module load. The coordinator now threads `NativeModuleSpecifier` (default `@memberjunction/ai-bridge-livekit-native`, overridable via `LIVEKIT_NATIVE_MODULE` env / `SetNativeModuleSpecifier`) into the bridge session Configuration so the native room client loads. Completes the agent-talking path for the LiveKit bridge.
- e4235fd: Add clipboard paste-in and copy-out to the remote-browser human-control (Self-Hosted Chrome canvas viewer), which previously couldn't bridge the local and remote clipboards.
  - **Paste-in:** a new `'text'` `RemoteBrowserHumanInput` kind, mapped (CDP) to the existing text-insertion path (`TypeAction` / `Input.insertText`) — no clipboard sync needed. The viewer captures the local `paste`, reads `clipboardData`, and relays the text to the remote page's focused element.
  - **Copy-out:** a new capability-gated `IRemoteBrowserSession.GetSelectionText()` (CDP `page.evaluate(window.getSelection())`) + a `GetRemoteBrowserSelection` GraphQL query; the viewer captures the local `copy`, fetches the remote selection, and writes it to the local clipboard via `navigator.clipboard.writeText` (best-effort, gated on `HumanTakeover`).

  Lets a human controlling the remote browser paste credentials in and copy text out. Tests added for the `'text'` mapping, `GetSelectionText`, and the channel relay.

- 3ee0f22: Fix `browser_AchieveGoal` losing its result on long goal loops — make the goal run async (start + poll) instead of one blocking request.

  A goal-driven browser run (computer-use loop) can take minutes, but `ExecuteRemoteBrowserGoal` ran the whole loop inside a single synchronous GraphQL mutation. The client held one HTTP request open for the entire loop, which died at a transport boundary (browser fetch / proxy / ngrok idle / session-janitor churn) before the loop finished — so the agent got `"no response from the server"` even though the loop completed successfully server-side (confirmed in a live run: 17 successful Gemini-3.1-Flash-Lite controller/judge prompt runs, client got null).
  - **Server:** `ExecuteRemoteBrowserGoal` now STARTS the goal (fires the loop without awaiting), registers it in a new process-local `RemoteBrowserGoalRegistry` (`BaseSingleton`, keyed by agent-session id, TTL-swept), and returns a `GoalRunID` with `Status: 'Running'` immediately. The background completion finalizes the observability step and stores the terminal outcome. New `GetRemoteBrowserGoalResult(agentSessionID, goalRunID)` query reads the registry (ownership-gated).
  - **Client:** the Remote Browser channel's `achieveGoal` starts the goal then POLLS `GetRemoteBrowserGoalResult` (every 2.5s, up to 5 min) until terminal — each request short, so no transport timeout. Bounds are protected fields tests can shrink.

  Tests added: `RemoteBrowserGoalRegistry` lifecycle (7) and the channel start→poll→terminal flow incl. failure/no-start/still-running (5).

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [3080b58]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [ded7a20]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [6520bea]
- Updated dependencies [008f449]
- Updated dependencies [4b9361b]
- Updated dependencies [5ebf0e9]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [da5a3dd]
- Updated dependencies [34152e1]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/generic-database-provider@5.42.0
  - @memberjunction/scheduling-engine@5.42.0
  - @memberjunction/auth-providers@5.42.0
  - @memberjunction/livekit-room-server@5.42.0
  - @memberjunction/computer-use-engine@5.42.0
  - @memberjunction/computer-use@5.42.0
  - @memberjunction/remote-browser-cdp@5.42.0
  - @memberjunction/remote-browser-server@5.42.0
  - @memberjunction/remote-browser-base@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/communication-engine@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/templates@5.42.0
  - @memberjunction/core-actions@5.42.0
  - @memberjunction/ai-agent-manager@5.42.0
  - @memberjunction/ai-vector-sync@5.42.0
  - @memberjunction/aiengine@5.42.0
  - @memberjunction/ai-vectordb@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/codegen-lib@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/integration-schema-builder@5.42.0
  - @memberjunction/graphql-dataprovider@5.42.0
  - @memberjunction/ai-bridge-server@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/postgresql-dataprovider@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/testing-engine@5.42.0
  - @memberjunction/ai-agent-manager-actions@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/clustering-engine@5.42.0
  - @memberjunction/tag-engine@5.42.0
  - @memberjunction/skip-types@5.42.0
  - @memberjunction/tag-engine-base@5.42.0
  - @memberjunction/ai-mcp-client@5.42.0
  - @memberjunction/remote-browser-selfhost@5.42.0
  - @memberjunction/ai-vectors-pinecone@5.42.0
  - @memberjunction/api-keys@5.42.0
  - @memberjunction/actions-apollo@5.42.0
  - @memberjunction/actions-bizapps-accounting@5.42.0
  - @memberjunction/actions-bizapps-crm@5.42.0
  - @memberjunction/actions-bizapps-formbuilders@5.42.0
  - @memberjunction/actions-bizapps-lms@5.42.0
  - @memberjunction/actions-bizapps-social@5.42.0
  - @memberjunction/entity-communications-base@5.42.0
  - @memberjunction/entity-communications-server@5.42.0
  - @memberjunction/notifications@5.42.0
  - @memberjunction/communication-ms-graph@5.42.0
  - @memberjunction/communication-sendgrid@5.42.0
  - @memberjunction/component-registry-client-sdk@5.42.0
  - @memberjunction/doc-utils@5.42.0
  - @memberjunction/encryption@5.42.0
  - @memberjunction/external-change-detection@5.42.0
  - @memberjunction/interactive-component-types@5.42.0
  - @memberjunction/lists@5.42.0
  - @memberjunction/data-context@5.42.0
  - @memberjunction/data-context-server@5.42.0
  - @memberjunction/queue@5.42.0
  - @memberjunction/storage@5.42.0
  - @memberjunction/redis-provider@5.42.0
  - @memberjunction/scheduling-actions@5.42.0
  - @memberjunction/scheduling-engine-base@5.42.0
  - @memberjunction/schema-engine@5.42.0
  - @memberjunction/search-engine@5.42.0
  - @memberjunction/server-extensions-core@5.42.0
  - @memberjunction/testing-engine-base@5.42.0
  - @memberjunction/version-history@5.42.0
  - @memberjunction/esignature@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/integration-progress-artifacts@5.42.0
  - @memberjunction/scheduling-base-types@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0
  - @memberjunction/config@5.42.0
  - @memberjunction/lists-base@5.42.0
  - @memberjunction/sql-dialect@5.42.0

## 5.41.0

### Minor Changes

- 8fd6f59: Realtime Bridges (Phase 0+1): new media-transport layer that connects the one realtime agent engine to external endpoints — meetings (Zoom/Teams/Slack/Meet/Webex/Discord) and telephony (Twilio/Vonage/RingCentral/VOIP). Adds the v5.42 schema (5 entities: AIBridgeProvider with a strongly-typed SupportedFeatures JSON column, AIBridgeAgentIdentity, AIBridgeProviderChannel, AIAgentSessionBridge, AIAgentSessionBridgeParticipant — the bridge is an attachment to the existing AIAgentSession, not a new session). New packages @memberjunction/ai-bridge-base (BaseRealtimeBridge media driver with capability gating, AIBridgeEngineBase cache, pure passive/active/hybrid TurnTakingPolicy) and @memberjunction/ai-bridge-server (AIBridgeEngine completing the deferred server-bridged transport seam — bridge media ↔ IRealtimeSession.SendInput/OnOutput — plus a LoopbackBridge, host affinity and janitor). Five server-side EntityServer validation invariants. Nothing is audio-specific (typed directional audio/video/screen tracks).
- 6f227ab: Realtime voice co-agent: direct channel control, full observability, Grok client-direct, and channel onboarding.
  - **Direct channel control** — the voice co-agent now drives interactive channels (the `browser_` and `Whiteboard_` tools) DIRECTLY instead of delegating every request to the target agent. The framing was fixed in both the client-direct path (`realtime-client-session-service.ts`, the path actually used) and the server-bridged path (`base-agent.ts`). A one-line mint log now surfaces the exact tools + framing reaching the model.
  - **Auto/Default model resolution** — now walks candidate Realtime models by power and returns the first that fully resolves to a usable client-direct driver, instead of dead-ending on a keyless or non-client-direct top pick (e.g. a newly-seeded Grok/Inworld model outranking GPT Realtime).
  - **Co-agent observability** — the co-agent's long-lived `AIPromptRun` now captures the full conversation: transcript turns AND channel tool calls (recorded run-only as `🔧 <tool> … → <result>`), closing the gap where the run held only token totals. Observability parity with every other MJ agent run.
  - **Grok Voice client-direct** — implemented xAI's OpenAI-Realtime-compatible client-direct topology: server ephemeral-token mint (`CreateClientSession` + `SupportsClientDirect`) plus a new browser-side WebSocket-audio client driver in `@memberjunction/ai-realtime-client` (registered under `Provider: 'xai'`). Grok is now selectable for voice sessions.
  - **Channel onboarding** — a first-run intro/details panel generalized to any interactive channel (Whiteboard, Remote Browser, future ones) via an optional `GetOnboardingDetails()` on `BaseRealtimeChannelClient`; excluded for the base Voice channel and persisted per-user via `UserInfoEngine`.
  - **Fix** — NG0100 `ExpressionChangedAfterItHasBeenCheckedError` on channel reveal (agent-activity tab mutations now deferred to a microtask).

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).
- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

- cb1c102: Implement cascade delete on MJ: Entity Documents

### Patch Changes

- a69b0fa: Fix CodeGen SP generation for PK-only entities, fix mj sync push exit code on failure, and use GetSystemUser for API Key scope checks
- 34d17e2: Add entity permission checking resolver and GraphQL client method for verifying user read access on entities
- 8c8b658: Realtime UX wave 2 — the progressive-disclosure console (pure-audio-first overlay with the breathing hero orb, disclosure levels 0–4 ratcheted per-user via UserInfoEngine, gear density escape hatch, unified app-bar, fused composer dock; content never flips the console open — the one auto-reveal is a channel's first agent activity, finished artifacts arrive as glowing unfocused tabs, Activity tab pinned last); audio-reactive call visuals (BaseRealtimeClient GetAudioActivity capability — per-direction RMS + 9-bin spectrum metered on all four drivers via a shared RealtimePcmPlayback master-gain tap / WebRTC stream analysers — driving the hero + app-bar orbs and a true-spectrum EQ through a zero-CD rAF loop, with turn-state fallback). Whiteboard: OneNote-style PAGES (v2 JSON with tolerant v1 migration, AddPage/SwitchPage/RenamePage agent tools, page strip with inline rename + right-click Rename/Delete/New-page context menus, agent-authored page garnish), multi-select (marquee, shift-click, single-undo group drag/delete), hold-to-zoom, multi-page HTML/SVG export, shared active-page note on all item tools, UUIDsEqual compliance. ElevenLabs: tool-schema sanitizer (non-string enums + leaf descriptions, fingerprint-stable) and the absorbed-tool-result voice nudge. Conversations: shared auto-naming helper + race-free realtime naming lifecycle on SessionStarted$, slide-panel splitter rework, angular-split dependency removed. Plus integration-test script groundwork (server/client/runquery cache suites) and cache-layer fixes carried on this branch.
- 659ee5b: Realtime co-agent pairing & type configuration. New `MJ: AI Agent Paired Agents` junction (opt-in: a co-agent with zero rows stays universal — today's zero-config default unchanged; rows restrict + prebuild its target list with an IsDefault preselection), `AIAgent.TypeConfiguration` (agent-type-specific JSON: realtime model preference, per-provider voice, tone/speaking style, override policy, narration pacing), and `AIAgentType.ConfigSchema`/`DefaultConfiguration` (the type publishes a JSON Schema + type-level defaults; effective config = type defaults <- agent config <- runtime overrides, deep-merged per key, server-authoritative). Runtime overrides ride a new `configOverridesJson` session-start argument gated by the seeded `Realtime: Advanced Session Controls` authorization (Developer-mapped) — enforced server-side, disclosed client-side (unauthorized users silently get defaults). ValidateAsync server subclasses enforce ConfigSchema conformance, Realtime-type co-agents, and at-most-one-default-per-co-agent. Conversations UX: co-agent picker for everyone with more than one permitted co-agent (persisted via UserInfoEngine), pairing-constrained target selection, authorization-gated model/config override pickers.
- cc604aa: Agent in-flight memory writes: agents can commit durable cross-run memories mid-run via the memoryWrites loop-response field, gated by AIAgent.AllowMemoryWrite (ON by default — opt out per agent). Writes land as immediately-injectable Provisional agent notes (new Status value, with AuthorType provenance) under framework-enforced guards (descriptive types only, scope clamp, exact-restatement dedupe with same-run supersede, per-run cap, TTL), inject with recency-wins precedence and per-note recorded dates, and are hardened or pruned by a new Memory Manager pass each cycle. Cross-run dedupe requires exact normalized restatement so corrections are never silently absorbed into a stale note; the loop-agent prompt instructs agents not to claim a memory was saved before its result message arrives.
- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
- 1568bae: Realtime ledger completion + two field bugs. SERVER CHANNEL PLUGIN HALF: `ServerPluginClass` is now consumed — `BaseRealtimeChannelServer` lifecycle contract in @memberjunction/ai, `RealtimeChannelServerHost` (ClassFactory resolution mirroring the client half, per-session instances, failure-isolated hooks, post-close dispose linger) in ai-agents with a `WhiteboardChannelServer` reference impl that validates/canonicalizes landed board saves, wired through SessionManager create/close and the channel-state save path. TRANSCRIPT CORRECTIONS END-TO-END: `RealtimeClientTranscript.ReplacesPrevious` (stamped by the ElevenLabs driver on `agent_response_correction`) replaces the caption in place and `RelayRealtimeTranscript(replacesPrevious)` updates the persisted turn instead of appending. ASSEMBLYAI RESUME WINDOW: one-shot `session.resume` reattach on unexpected socket drop (mic/playout survive; failed/second drop falls through to the old fatal path). WHITEBOARD: widget srcdoc rebuilt per mount via a view-scoped pure pipe — SVG charts survive page switches/lazy remounts, and mounted widgets no longer reload on unrelated journal ops (the old journal-invalidated identity cache was both stale on remount and over-eager on 'replace'). CONVERSATIONS: surface-panel (re)creation lands on the marquee channel tab (the whiteboard) instead of the Activity rail, the agent's first stroke reveals synchronously, and session review now merges channel states across ALL chain legs (newest leg with a saved board wins) so resumed sessions never hide an earlier leg's drawing. Plus Per-Minute/Per-Hour AI model price unit types seeded via metadata.
- Updated dependencies [8fd6f59]
- Updated dependencies [a69b0fa]
- Updated dependencies [6f227ab]
- Updated dependencies [1e81848]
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
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/codegen-lib@5.41.0
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-vector-sync@5.41.0
  - @memberjunction/scheduling-engine@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/aiengine@5.41.0
  - @memberjunction/graphql-dataprovider@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/generic-database-provider@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/core-actions@5.41.0
  - @memberjunction/remote-browser-base@5.41.0
  - @memberjunction/remote-browser-server@5.41.0
  - @memberjunction/remote-browser-selfhost@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/ai-agent-manager-actions@5.41.0
  - @memberjunction/ai-agent-manager@5.41.0
  - @memberjunction/clustering-engine@5.41.0
  - @memberjunction/tag-engine@5.41.0
  - @memberjunction/tag-engine-base@5.41.0
  - @memberjunction/ai-mcp-client@5.41.0
  - @memberjunction/computer-use-engine@5.41.0
  - @memberjunction/ai-vectordb@5.41.0
  - @memberjunction/ai-vectors-pinecone@5.41.0
  - @memberjunction/api-keys@5.41.0
  - @memberjunction/actions-apollo@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions-bizapps-accounting@5.41.0
  - @memberjunction/actions-bizapps-crm@5.41.0
  - @memberjunction/actions-bizapps-formbuilders@5.41.0
  - @memberjunction/actions-bizapps-lms@5.41.0
  - @memberjunction/actions-bizapps-social@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/auth-providers@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/communication-engine@5.41.0
  - @memberjunction/entity-communications-base@5.41.0
  - @memberjunction/entity-communications-server@5.41.0
  - @memberjunction/notifications@5.41.0
  - @memberjunction/communication-ms-graph@5.41.0
  - @memberjunction/communication-sendgrid@5.41.0
  - @memberjunction/component-registry-client-sdk@5.41.0
  - @memberjunction/doc-utils@5.41.0
  - @memberjunction/encryption@5.41.0
  - @memberjunction/external-change-detection@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/integration-schema-builder@5.41.0
  - @memberjunction/interactive-component-types@5.41.0
  - @memberjunction/lists@5.41.0
  - @memberjunction/data-context@5.41.0
  - @memberjunction/data-context-server@5.41.0
  - @memberjunction/queue@5.41.0
  - @memberjunction/storage@5.41.0
  - @memberjunction/postgresql-dataprovider@5.41.0
  - @memberjunction/redis-provider@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/scheduling-actions@5.41.0
  - @memberjunction/scheduling-engine-base@5.41.0
  - @memberjunction/schema-engine@5.41.0
  - @memberjunction/search-engine@5.41.0
  - @memberjunction/server-extensions-core@5.41.0
  - @memberjunction/skip-types@5.41.0
  - @memberjunction/templates@5.41.0
  - @memberjunction/testing-engine@5.41.0
  - @memberjunction/testing-engine-base@5.41.0
  - @memberjunction/version-history@5.41.0
  - @memberjunction/esignature@5.41.0
  - @memberjunction/config@5.41.0
  - @memberjunction/integration-progress-artifacts@5.41.0
  - @memberjunction/lists-base@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0
  - @memberjunction/scheduling-base-types@5.41.0

## 5.40.2

### Patch Changes

- 3da89ef: Add configurable CORS origins and opt-in rate limiting to MJ Server, add client-side permission evaluation for component artifacts, and fix CI publish failures in light-command and db-auto-doc bootstrap
- 1131ff9: Fix type error in SignatureWebhookHandler where req.params.driverKey could be string | string[] per Express type definitions, causing build failures in downstream projects using moduleResolution: "node" with declarationMap: true.
- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/core-actions@5.40.2
  - @memberjunction/codegen-lib@5.40.2
  - @memberjunction/ai-agent-manager@5.40.2
  - @memberjunction/scheduling-engine@5.40.2
  - @memberjunction/testing-engine@5.40.2
  - @memberjunction/notifications@5.40.2
  - @memberjunction/communication-ms-graph@5.40.2
  - @memberjunction/external-change-detection@5.40.2
  - @memberjunction/ai-agent-manager-actions@5.40.2
  - @memberjunction/computer-use-engine@5.40.2
  - @memberjunction/clustering-engine@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/aiengine@5.40.2
  - @memberjunction/tag-engine@5.40.2
  - @memberjunction/tag-engine-base@5.40.2
  - @memberjunction/ai-mcp-client@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/ai-vectordb@5.40.2
  - @memberjunction/ai-vectors-pinecone@5.40.2
  - @memberjunction/ai-vector-sync@5.40.2
  - @memberjunction/api-keys@5.40.2
  - @memberjunction/actions-apollo@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions-bizapps-accounting@5.40.2
  - @memberjunction/actions-bizapps-crm@5.40.2
  - @memberjunction/actions-bizapps-formbuilders@5.40.2
  - @memberjunction/actions-bizapps-lms@5.40.2
  - @memberjunction/actions-bizapps-social@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/auth-providers@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/communication-engine@5.40.2
  - @memberjunction/entity-communications-base@5.40.2
  - @memberjunction/entity-communications-server@5.40.2
  - @memberjunction/communication-sendgrid@5.40.2
  - @memberjunction/component-registry-client-sdk@5.40.2
  - @memberjunction/config@5.40.2
  - @memberjunction/doc-utils@5.40.2
  - @memberjunction/encryption@5.40.2
  - @memberjunction/generic-database-provider@5.40.2
  - @memberjunction/graphql-dataprovider@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/integration-progress-artifacts@5.40.2
  - @memberjunction/integration-schema-builder@5.40.2
  - @memberjunction/interactive-component-types@5.40.2
  - @memberjunction/lists-base@5.40.2
  - @memberjunction/lists@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/data-context@5.40.2
  - @memberjunction/data-context-server@5.40.2
  - @memberjunction/global@5.40.2
  - @memberjunction/queue@5.40.2
  - @memberjunction/storage@5.40.2
  - @memberjunction/postgresql-dataprovider@5.40.2
  - @memberjunction/redis-provider@5.40.2
  - @memberjunction/sql-dialect@5.40.2
  - @memberjunction/scheduling-actions@5.40.2
  - @memberjunction/scheduling-engine-base@5.40.2
  - @memberjunction/scheduling-base-types@5.40.2
  - @memberjunction/schema-engine@5.40.2
  - @memberjunction/search-engine@5.40.2
  - @memberjunction/server-extensions-core@5.40.2
  - @memberjunction/skip-types@5.40.2
  - @memberjunction/templates@5.40.2
  - @memberjunction/testing-engine-base@5.40.2
  - @memberjunction/version-history@5.40.2
  - @memberjunction/esignature@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-manager-actions@5.40.1
  - @memberjunction/ai-agent-manager@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/clustering-engine@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/aiengine@5.40.1
  - @memberjunction/tag-engine@5.40.1
  - @memberjunction/tag-engine-base@5.40.1
  - @memberjunction/ai-mcp-client@5.40.1
  - @memberjunction/computer-use-engine@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/ai-vectordb@5.40.1
  - @memberjunction/ai-vectors-pinecone@5.40.1
  - @memberjunction/ai-vector-sync@5.40.1
  - @memberjunction/api-keys@5.40.1
  - @memberjunction/actions-apollo@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions-bizapps-accounting@5.40.1
  - @memberjunction/actions-bizapps-crm@5.40.1
  - @memberjunction/actions-bizapps-formbuilders@5.40.1
  - @memberjunction/actions-bizapps-lms@5.40.1
  - @memberjunction/actions-bizapps-social@5.40.1
  - @memberjunction/core-actions@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/auth-providers@5.40.1
  - @memberjunction/codegen-lib@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/communication-engine@5.40.1
  - @memberjunction/entity-communications-base@5.40.1
  - @memberjunction/entity-communications-server@5.40.1
  - @memberjunction/notifications@5.40.1
  - @memberjunction/communication-ms-graph@5.40.1
  - @memberjunction/communication-sendgrid@5.40.1
  - @memberjunction/component-registry-client-sdk@5.40.1
  - @memberjunction/doc-utils@5.40.1
  - @memberjunction/encryption@5.40.1
  - @memberjunction/external-change-detection@5.40.1
  - @memberjunction/generic-database-provider@5.40.1
  - @memberjunction/graphql-dataprovider@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/integration-schema-builder@5.40.1
  - @memberjunction/interactive-component-types@5.40.1
  - @memberjunction/lists@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/data-context@5.40.1
  - @memberjunction/data-context-server@5.40.1
  - @memberjunction/queue@5.40.1
  - @memberjunction/storage@5.40.1
  - @memberjunction/postgresql-dataprovider@5.40.1
  - @memberjunction/redis-provider@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/scheduling-actions@5.40.1
  - @memberjunction/scheduling-engine-base@5.40.1
  - @memberjunction/scheduling-engine@5.40.1
  - @memberjunction/schema-engine@5.40.1
  - @memberjunction/search-engine@5.40.1
  - @memberjunction/server-extensions-core@5.40.1
  - @memberjunction/skip-types@5.40.1
  - @memberjunction/templates@5.40.1
  - @memberjunction/testing-engine@5.40.1
  - @memberjunction/testing-engine-base@5.40.1
  - @memberjunction/version-history@5.40.1
  - @memberjunction/esignature@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/config@5.40.1
  - @memberjunction/integration-progress-artifacts@5.40.1
  - @memberjunction/lists-base@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1
  - @memberjunction/scheduling-base-types@5.40.1

## 5.40.0

### Minor Changes

- 43e6c0f: MJ-issued magic-link sessions for external, app-scoped users: passwordless, single-use (or multi-use) invite links that sign external users into MJExplorer confined to one application and a per-link role. MJ issues and validates its own RS256 session tokens (published via JWKS, accepted by the standard auth-provider path), so there's no external IdP dependency or per-user IdP cost. Invite scope (app, role, expiry, max uses) is configured per link, with support for per-invite app/role, resource-scoped RLS sharing, and anonymous sessions — a shared Anonymous principal whose scope rides per-session JWT claims rather than DB roles, so concurrent anonymous visitors can't accrete privileges.

  Also includes two framework changes made along the way:
  - **RunView server-cache RLS fix:** the cache fingerprint now incorporates the per-user Row-Level-Security where-clause, so an RLS-scoped read can no longer be served an unscoped cached result. No-op for users without an RLS filter (byte-identical fingerprint), so normal caching is untouched.
  - **BaseEngine degrades gracefully under restricted roles:** a config load that fails because the current user lacks Read permission is now treated as a permanent condition — the property loads empty and the engine is marked loaded — instead of looping on "not marking as loaded", which previously hung the MJExplorer shell for least-privilege users (e.g. magic-link guests). Only genuinely transient failures (network, server restart) keep retrying.

- 253a188: Knowledge Hub Classify redesign
  - **Clustering**: new `@memberjunction/clustering-engine` (framework-agnostic fetch → cluster → reduce → LLM-name pipeline), a "Run Cluster Analysis" action, a `RunClusterAnalysis` GraphQL resolver, a `GraphQLClusterClient` transport, and the Angular `ClusteringService` thinned to delegate to the server.
  - **View-type plug-in architecture (entity viewer)**: `ViewType` registry + `ViewTypeEngine` + `IViewTypeDescriptor`/`IViewRenderer`/`IViewPropSheet` contracts in `ng-entity-viewer`, with Grid/Cards/Timeline/Map descriptors. The host now **dynamic-mounts** any registered plug-in view type (via `ViewContainerRef`) with zero host changes, and the switcher shows the active type's icon + label, collapsing from an icon strip to a dropdown as the list grows. **Cluster view type** added in `@memberjunction/ng-clustering` (descriptor + `IViewRenderer` wrapper over the scatter + `IViewPropSheet` + an Entity-Document availability engine) — available on any entity with vectors, reusing the same `ClusteringService`. The active view type persists to `UserView.ViewTypeID` (new source of truth; backfilled from the legacy `DisplayState.defaultMode`) and per-view-type config to `UserView.DisplayState.viewTypeConfigs` (new typed `IViewTypeConfigEntry`). `ViewType.Icon` is now `ExtendedType='Icon'` for the admin icon picker. See `packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`.
  - **Classify UX**: per-tab scroll fix, Refresh buttons, meaningful content-item display names, loading states, `BaseEntityEvent` reactivity, and load-more pagination.
  - **Audit & analytics**: direct tag→prompt-run lineage (`AIPromptRunID` + `Reasoning` on Content Item Tags), `ClassifyAnalyticsEngine`, reusable item grid + drilldown, and an Overview analytics section.
  - **Setup & onboarding**: contextual prompt injection (org/content-type/source aggregation), `generateSeedTaxonomy` (clustering-backed) + resolver, source-form domain-context UI, org-context editor, inline Entity Document creation, seed-taxonomy review, and a guided setup wizard.
  - **Visualize surface**: Knowledge Hub "Clusters" tab generalized to a "Visualize" host with Clusters / Tag Cloud modes, a `TagCloudEngine`, and a shared record drilldown.
  - **Foundations**: `ApplicationSettingEngine` (global + app-scoped settings), and the `tag-engine` → `tag-engine-base` split so browser code no longer pulls server-only AI dependencies.
  - **Fix**: stop server-only packages (`templates` → `aiengine`/`ai-provider-bundle`, storage, vector-DB and LLM provider SDKs) from leaking into the browser class-registration manifest, which previously broke the MJExplorer cold build. Added CLAUDE.md guardrails to the Bootstrap and BootstrapLite packages.

- b2e1937: Adds Dropbox Sign and PandaDoc eSignature drivers and hardens the inbound webhook path with verify-if-configured HMAC verification, an artifact-reference send option, signed-document write-back to Artifacts, and an encrypted Message field

### Patch Changes

- 804f9f6: Security audit fixes: parameterize SQL queries in GraphQL resolvers to prevent injection, validate entity read permissions on query execution, centralize permission logic in UserCanRun with recursive dependency checks, and fix UUID/multi-provider compliance violations.
- 73bb233: Add KeyPrefix column to APIKey table for visual key identification. Stores the configured prefix plus 4 characters of the random body (e.g., "mj_sk_a1b2") at creation time so administrators can differentiate API keys without exposing the full key.
- 7bbfd62: Add PreShellGuard for request-scoped TenantContext and auth fixes in MJServer CurrentUserContextResolver
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [7bbfd62]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [9ddea03]
- Updated dependencies [6ea4de7]
- Updated dependencies [54c9526]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/codegen-lib@5.40.0
  - @memberjunction/generic-database-provider@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/api-keys@5.40.0
  - @memberjunction/graphql-dataprovider@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/auth-providers@5.40.0
  - @memberjunction/clustering-engine@5.40.0
  - @memberjunction/core-actions@5.40.0
  - @memberjunction/tag-engine@5.40.0
  - @memberjunction/tag-engine-base@5.40.0
  - @memberjunction/esignature@5.40.0
  - @memberjunction/scheduling-engine@5.40.0
  - @memberjunction/ai-agent-manager-actions@5.40.0
  - @memberjunction/ai-agent-manager@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/aiengine@5.40.0
  - @memberjunction/ai-mcp-client@5.40.0
  - @memberjunction/computer-use-engine@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/ai-vectordb@5.40.0
  - @memberjunction/ai-vectors-pinecone@5.40.0
  - @memberjunction/ai-vector-sync@5.40.0
  - @memberjunction/actions-apollo@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions-bizapps-accounting@5.40.0
  - @memberjunction/actions-bizapps-crm@5.40.0
  - @memberjunction/actions-bizapps-formbuilders@5.40.0
  - @memberjunction/actions-bizapps-lms@5.40.0
  - @memberjunction/actions-bizapps-social@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/communication-engine@5.40.0
  - @memberjunction/entity-communications-base@5.40.0
  - @memberjunction/entity-communications-server@5.40.0
  - @memberjunction/notifications@5.40.0
  - @memberjunction/communication-ms-graph@5.40.0
  - @memberjunction/communication-sendgrid@5.40.0
  - @memberjunction/component-registry-client-sdk@5.40.0
  - @memberjunction/doc-utils@5.40.0
  - @memberjunction/encryption@5.40.0
  - @memberjunction/external-change-detection@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/integration-schema-builder@5.40.0
  - @memberjunction/interactive-component-types@5.40.0
  - @memberjunction/lists@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/data-context@5.40.0
  - @memberjunction/data-context-server@5.40.0
  - @memberjunction/queue@5.40.0
  - @memberjunction/storage@5.40.0
  - @memberjunction/postgresql-dataprovider@5.40.0
  - @memberjunction/redis-provider@5.40.0
  - @memberjunction/scheduling-actions@5.40.0
  - @memberjunction/scheduling-engine-base@5.40.0
  - @memberjunction/schema-engine@5.40.0
  - @memberjunction/search-engine@5.40.0
  - @memberjunction/server-extensions-core@5.40.0
  - @memberjunction/skip-types@5.40.0
  - @memberjunction/templates@5.40.0
  - @memberjunction/testing-engine@5.40.0
  - @memberjunction/testing-engine-base@5.40.0
  - @memberjunction/version-history@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/config@5.40.0
  - @memberjunction/integration-progress-artifacts@5.40.0
  - @memberjunction/lists-base@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/scheduling-base-types@5.40.0

## 5.39.0

### Minor Changes

- 3d4510c: Add an agent-run watchdog that prevents `AIAgentRun` records from being left in `Status='Running'` after a process restart, crash/OOM, or a failed terminal-state write. While a run is in flight the owning process stamps a new `LastHeartbeatAt` column; a staleness-based sweep (once on boot and on a timer) force-fails any `Running` run whose heartbeat has gone stale, and a graceful-shutdown handler cancels the in-flight runs the process owns. All timing is anchored to the database clock and the sweep only ever touches `Status='Running'` rows, so it is safe across multiple MJAPI instances behind a load balancer. Also adds an optional, opt-in `Agent Run Sweep` scheduled-job type (`AgentRunSweepScheduledJobDriver`) that runs the same idempotent sweep through MJ's scheduler for audit/observability.
- 0bef51b: decouple poll loop from job execution to prevent single hung job from stalling the scheduler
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

- 0f9acba: feat(knowledge-hub): Classify sub-app decomposition + new classification features

  Decompose the Classify (content autotagging) dashboard from a single ~5,150-line component into a thin host shell plus 6 self-contained tab sub-page components and 4 dialog components, with a shared pure helper layer. Cacheable metadata reuses the existing `KnowledgeHubMetadataEngine` / `TagEngineBase` / `AIEngineBase`; high-volume rows stay on `RunView`.

  Surfaces backend capabilities that previously had no UI:
  - **Suggestions Inbox** — human-in-the-loop review queue over `MJ: Tag Suggestions` (approve / merge / reject).
  - **Tag Health** — real merge-candidate / low-usage / wide-node signals, replacing the prior heuristic.
  - **Governance / Synonyms / Scope** editors on the Taxonomy tag panel (typed `MJTag` flags, synonym approval workflow, tag scope).
  - **Config parity** — full `IContentSourceConfiguration` (taxonomy mode, thresholds, tag root, budgets, toggles, effective-values) inline in the source form, which is now sectioned and a resizable, width-remembering slide-in.
  - **Dry-run preview** — in-memory disposition preview of a source's tags under its current mode + thresholds (no LLM call, nothing persisted).

  Adds `TagSynonym.Status` (`Active`/`Pending`/`Rejected`, default `Active`) for the synonym approval workflow — additive and backward-compatible — with the regenerated entity, server, and form code. `ng-bootstrap`'s class manifest + allow-list pick up `TagEngineBase`.

- 1b0f355: Loop agent prompt improvements for cache optimization. Capture cache-read and cache-write token counts from every LLM provider that reports them (Anthropic, OpenAI, Gemini, Groq, Cerebras, Fireworks, Azure, Bedrock) and surface them on AI Prompt Runs and Agent Runs. Adds `CacheReadTokens`/`CacheWriteTokens` columns to `AIPromptRun` (migration included — run CodeGen after applying), normalizes cache-token accounting in `baseModel` so usage totals are consistent across providers, and enables Gemini implicit/explicit cache reporting. The Prompt Run form and Agent Run analytics now display cache hit/write token breakdown
- 34fe6d1: Capture and surface AI prompt-cache cost across providers — OpenRouter provider-reported cost passthrough; per-model cache read/write pricing on AI Model Costs with cache-aware cost calculation; cache-token rollups on AI Prompt Runs and Agent Runs; and cache hit-rate + dollar-savings analytics across the AI dashboards (Cost & Budget, Model Performance, Prompt Runs, Usage Patterns, Executive Summary) and the prompt-run / agent-run detail views. Includes a migration adding cache columns — run CodeGen after applying.

### Patch Changes

- f60e340: Replace the fire-and-forget absolute timeout with a liveness pulse, an idle timeout that resets on activity, and run-record reconciliation. Long-running agent runs no longer report spurious timeouts, and completion events lost to a transient socket drop are recovered by reconciling against the persisted run record.
- 984f74e: Redact GraphQL variables logging to prevent secret leaks (#2638). Strips the
  `variables` field from the always-on request log so credentials submitted via
  GraphQL mutations (HubSpot tokens, API keys, etc.) no longer reach stdout in
  default config. Adds an opt-in verbose-echo path behind
  `loggingSettings.graphql.logVariables` (env override `MJ_LOG_GRAPHQL_VARIABLES`,
  default off) that emits a separate redacted variables block per root resolver
  call via a new type-graphql middleware. Redaction is metadata-driven via
  `EntityFieldInfo.Encrypt`; custom resolvers get a new `@NoLog` decorator
  (parameter + property forms) for non-metadata-bound args. Also tightens
  `GetDataResolver` and `MCPResolver` log sites to stop emitting user-supplied
  payloads.
- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [7dfacc7]
- Updated dependencies [0bef51b]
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
- Updated dependencies [f1e52fa]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/scheduling-engine@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/graphql-dataprovider@5.39.0
  - @memberjunction/ai-vectordb@5.39.0
  - @memberjunction/ai-vector-sync@5.39.0
  - @memberjunction/postgresql-dataprovider@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/search-engine@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/generic-database-provider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/codegen-lib@5.39.0
  - @memberjunction/core-actions@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/computer-use-engine@5.39.0
  - @memberjunction/ai-agent-manager-actions@5.39.0
  - @memberjunction/actions-apollo@5.39.0
  - @memberjunction/actions-bizapps-accounting@5.39.0
  - @memberjunction/actions-bizapps-crm@5.39.0
  - @memberjunction/actions-bizapps-formbuilders@5.39.0
  - @memberjunction/actions-bizapps-lms@5.39.0
  - @memberjunction/actions-bizapps-social@5.39.0
  - @memberjunction/scheduling-actions@5.39.0
  - @memberjunction/ai-agent-manager@5.39.0
  - @memberjunction/testing-engine@5.39.0
  - @memberjunction/aiengine@5.39.0
  - @memberjunction/tag-engine@5.39.0
  - @memberjunction/tag-engine-base@5.39.0
  - @memberjunction/ai-mcp-client@5.39.0
  - @memberjunction/ai-vectors-pinecone@5.39.0
  - @memberjunction/api-keys@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/auth-providers@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/entity-communications-base@5.39.0
  - @memberjunction/entity-communications-server@5.39.0
  - @memberjunction/notifications@5.39.0
  - @memberjunction/communication-ms-graph@5.39.0
  - @memberjunction/communication-sendgrid@5.39.0
  - @memberjunction/component-registry-client-sdk@5.39.0
  - @memberjunction/doc-utils@5.39.0
  - @memberjunction/encryption@5.39.0
  - @memberjunction/external-change-detection@5.39.0
  - @memberjunction/integration-schema-builder@5.39.0
  - @memberjunction/interactive-component-types@5.39.0
  - @memberjunction/lists@5.39.0
  - @memberjunction/data-context@5.39.0
  - @memberjunction/data-context-server@5.39.0
  - @memberjunction/queue@5.39.0
  - @memberjunction/storage@5.39.0
  - @memberjunction/redis-provider@5.39.0
  - @memberjunction/scheduling-engine-base@5.39.0
  - @memberjunction/schema-engine@5.39.0
  - @memberjunction/server-extensions-core@5.39.0
  - @memberjunction/skip-types@5.39.0
  - @memberjunction/templates@5.39.0
  - @memberjunction/testing-engine-base@5.39.0
  - @memberjunction/version-history@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/integration-progress-artifacts@5.39.0
  - @memberjunction/scheduling-base-types@5.39.0
  - @memberjunction/config@5.39.0
  - @memberjunction/lists-base@5.39.0
  - @memberjunction/sql-dialect@5.39.0

## 5.38.0

### Minor Changes

- 30f598d: Two intertwined deliverables in one PR: the autotag-website overhaul, plus a new dynamic forms-extension architecture (`BaseFormPanel` slot system) that lets consumers extend generated entity forms without the heavyweight custom-form override pattern.

  ## Autotag website crawler overhaul

  Fixes the long-standing "only crawls the seed page" symptom and adds first-class run budgets, a streaming pipeline, and per-source UI knobs.

  **Fixes**
  - `AutotagWebsite` now respects `MaxDepth` out of the box — the recursive crawler was previously gated on a flag that defaulted to falsy, so most sources only ever scraped the start URL. Class-level defaults are now `MaxDepth=2`, `CrawlSitesInLowerLevelDomain=true`, `CrawlOtherSitesInTopLevelDomain=false`.
  - Change-detection (the "is this page changed?" short-circuit) was rewritten to fetch each URL once instead of two or three times, hash the **extracted body text** (not raw HTML — eliminates spurious "changed" verdicts from CSRF tokens / build hashes / server timestamps), and scope the dedup query to the current `ContentSourceID` (a 404 boilerplate from one site no longer masks real pages on another).
  - `visitedURLs` state is now reset per content source — was leaking across sources and silently deduping legitimate URLs.
  - Conservative URL normalization (strip fragment, collapse trailing slash, sort query params; path case preserved per RFC 3986) so common variants dedupe correctly.
  - Several smaller bugs: `URLPattern` regex now applied in the shallow path too, `Number.isFinite` guard prevents NaN-cascade in the depth check.

  **Features**
  - **Streaming pipeline.** `ExtractTextAndProcessWithLLM` now accepts `AsyncIterable<MJContentItemEntity>` in addition to arrays. The website crawler streams items into the LLM batcher as they pass change-detection — total wall-clock is `~max(crawl, classify)` instead of `crawl + classify`. Backwards-compatible: existing array callers (AutotagEntity, tests) are unchanged.
  - **`MaxItemsPerRun` run budget.** Most intuitive "do at most N this run, do the rest next time" cap. Wired into `AutotagWebsite` (which had no budget integration before) and `AutotagEntity` (which already had the other RunBudget knobs). Pause is graceful via the existing CancellationRequested machinery; next run picks up where it left off (change-detection skips already-tagged items).
  - **Per-source Website crawler UI.** New "Website Crawler Settings" section on the Content Source form (conditional on Website source type) with structured inputs for MaxDepth, RootURL, URLPattern (live regex validation), and toggles for the recursion + sibling-fan-out flags. The Tag Pipeline section gets a promoted "Max items / run" primary row.

  **Storage**
  - `IContentSourceConfiguration` extended with a typed `MaxItemsPerRun?: number` and `Website?: IContentSourceWebsiteConfiguration` sub-object. The new `MJContentSourceEntity_IContentSourceWebsiteConfiguration` interface is now exported from `@memberjunction/core-entities`.
  - `AutotagWebsite` reads website knobs from the typed `Configuration.Website` first, then overlays `ContentSourceParam` rows as a sharper-per-instance override (legacy sources configured the old way keep working).
  - Per-key coercion at the param-overlay boundary fixes a latent bug where DB-stored strings were silently stuffed into number/boolean-typed instance fields.

  **Tests**

  162 tests pass (up from 119). New coverage spans URL normalization, fetch-once / extracted-text hashing, the streaming engine path (AsyncIterable batching, partial-batch flush, resume), `MaxItemsPerRun` budget enforcement, and the `Configuration.Website` overlay.

  **Docs**

  `packages/ContentAutotagging/README.md` documents the new streaming diagram, the Website Crawl Settings table, the Run Budgets table with priority order, and the resume semantics.

  **Known follow-ups** (not in this PR)
  - True crawl-side resume that persists discovered URLs so re-runs skip the HTTP re-discovery — today's resume is "functional via change-detection dedup."
  - `ETag` / `If-Modified-Since` conditional GETs on re-crawls (needs new columns on `MJContentItem`).

  ## `BaseFormPanel` slot system (`@memberjunction/ng-base-forms`)

  Generated entity forms can now be extended **without** replacing them via a `*Extended` custom-form override. Author a standalone Angular component extending `BaseFormPanel`, decorate with `@RegisterClassEx(BaseFormPanel, { metadata: { entity, slot, sortKey } })`, declare in any module. `<mj-form-panel-slot>` hosts in the generated form discover matching panels at runtime and dynamically mount them.

  **Slot positions** (top → bottom): `top-area`, `before-fields`, `after-fields`, `after-related`, `after-everything`.

  **Fallback chain** via `FormSlotCoordinator`: if the registered slot is missing because CodeGen hasn't been rerun against the new template emitter, the panel walks forward in the chain until it finds an existing slot. `MjRecordFormContainer` ALWAYS emits `after-everything` in its template, so panels never dead-end — pre-CodeGen-regen forms display every panel (at the bottom); post-regen forms display them in the preferred position.

  New public exports from `@memberjunction/ng-base-forms`:
  - `BaseFormPanel<TRecord>` abstract directive
  - `FormPanelSlot` type union
  - `FormPanelRegistrationMetadata` interface
  - `<mj-form-panel-slot>` component
  - `FormSlotCoordinator` service
  - `FORM_SLOT_CHAIN` constant

  Custom `*Extended` forms (e.g. `AIAgentFormComponentExtended`) remain a first-class pattern for truly bespoke layouts where the generated form is the wrong starting point entirely.

  Full authoring guide in `packages/Angular/Generic/base-forms/PANELS.md`.

  ## `@RegisterClassEx` + ClassFactory metadata (`@memberjunction/global`)

  Existing `@RegisterClass` keeps its exact positional signature (zero breaking changes) but also accepts an optional 6th `metadata` arg for parity. New `@RegisterClassEx(baseClass, options)` is the modern form when you have anything beyond `(baseClass, key, priority)` to specify — options-bag avoids positional-boolean noise and is the right place to attach `metadata`.

  New public exports from `@memberjunction/global`:
  - `RegisterClassEx` decorator
  - `RegisterClassOptions` interface
  - `ClassRegistration.Metadata` field (optional, additive)
  - `ClassFactory.GetAllRegistrationsByKeyPrefix(base, prefix)` — common structured-key case (case-insensitive, trimmed)
  - `ClassFactory.GetAllRegistrationsByKeyPattern(base, regex)` — nuanced key matching
  - `ClassFactory.GetAllRegistrationsByMetadata(base, predicate)` — recommended for structured discriminators

  The `Ex` suffix follows MJ's existing `Foo`/`FooAsync`/`FooEx` convention. Not a true TS overload — JS overloads are hacky compared to true OOP, and sibling decorators give cleaner IntelliSense + a clean deprecation path if we ever consolidate.

  MJGlobal README adds a "Structured registration" section documenting both decorators + all three lookup helpers.

  ## Knowledge Hub dashboard quick-edit (`@memberjunction/ng-dashboards`)

  The AI > Autotagging Pipeline dashboard's "Edit Content Source" slide-in is intentionally a **quick-edit surface**, not a full form. Added the most-useful subset of the new knobs:
  - `MaxItemsPerRun` (always shown — most-asked-for budget cap)
  - `MaxDepth` + 2 crawl toggles (Website-source-conditional)
  - **"Open advanced settings →"** link that calls `NavigationService.OpenEntityRecord('MJ: Content Sources', id)` to land in the full entity form, where every panel is available via the slot system.

  ## Documentation
  - `packages/Angular/Generic/base-forms/PANELS.md` (NEW) — comprehensive BaseFormPanel authoring guide.
  - `packages/Angular/CLAUDE.md` — restructured "Extending Entity Forms" section. Both patterns first-class.
  - `packages/Angular/Explorer/core-entity-forms/README.md` — new "Two Patterns" section above the existing custom-form guide.
  - `guides/CONTENT_AUTOTAGGING_GUIDE.md` — extended config table (all budget caps + `Website` sub-object) + UI section pointing at PANELS.md.
  - `packages/MJGlobal/README.md` — new "Structured registration: `@RegisterClassEx` + metadata" section.
  - Root `CLAUDE.md` — new "Nested CLAUDE.md Index" pointing at every sub-directory CLAUDE.md.

  ## Follow-ups (not in this PR)
  - Promote source-type-specific form sections to a registered class extension point when the count grows past 2-3 (e.g., RSS, Cloud Storage). Today's `IsWebsiteSourceType` template gate works fine for 1-2 source types.

- 8bd97f3: fix: image display + artifact/attachment unification cleanup
  - Add ImageArtifactViewerPlugin for raster image artifacts
  - Remove persist gate so agent-generated media always persists as artifacts
  - AgentRunner writes media artifacts directly (bypass deprecated ConversationDetailAttachment)
  - Remove deprecated SuggestedResponses feature (superseded by ResponseForm)
  - Backfill migration for legacy ConversationDetailAttachment rows
  - Remove all back-compat reads from deprecated ConversationDetailAttachment

### Patch Changes

- 6a3ac36: Fix AllowUpdateAPI clearing when EntityField transitions to virtual, use subqueries for organic key INSERTs for portable SQL, prevent permanent engine failure when MJAPI is temporarily unavailable, and centralize RLS exemption check in GetUserRowLevelSecurityWhereClause
- b26d0ee: Fix WebSocket token expiry log spam on Azure by validating JWT once at connection time (RAII), proactively closing the socket at expiry with retriable close code 4403, and eagerly refreshing the token on close so retries succeed immediately
- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [67d6562]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [b26d0ee]
- Updated dependencies [3d739a3]
- Updated dependencies [48dc77a]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/aiengine@5.38.0
  - @memberjunction/computer-use-engine@5.38.0
  - @memberjunction/testing-engine@5.38.0
  - @memberjunction/testing-engine-base@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/interactive-component-types@5.38.0
  - @memberjunction/codegen-lib@5.38.0
  - @memberjunction/generic-database-provider@5.38.0
  - @memberjunction/search-engine@5.38.0
  - @memberjunction/core-actions@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/graphql-dataprovider@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/data-context@5.38.0
  - @memberjunction/skip-types@5.38.0
  - @memberjunction/ai-agent-manager@5.38.0
  - @memberjunction/scheduling-engine@5.38.0
  - @memberjunction/ai-agent-manager-actions@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/ai-vector-sync@5.38.0
  - @memberjunction/templates@5.38.0
  - @memberjunction/tag-engine@5.38.0
  - @memberjunction/ai-vectors-pinecone@5.38.0
  - @memberjunction/communication-ms-graph@5.38.0
  - @memberjunction/queue@5.38.0
  - @memberjunction/tag-engine-base@5.38.0
  - @memberjunction/ai-mcp-client@5.38.0
  - @memberjunction/ai-vectordb@5.38.0
  - @memberjunction/api-keys@5.38.0
  - @memberjunction/actions-apollo@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions-bizapps-accounting@5.38.0
  - @memberjunction/actions-bizapps-crm@5.38.0
  - @memberjunction/actions-bizapps-formbuilders@5.38.0
  - @memberjunction/actions-bizapps-lms@5.38.0
  - @memberjunction/actions-bizapps-social@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/auth-providers@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/entity-communications-base@5.38.0
  - @memberjunction/entity-communications-server@5.38.0
  - @memberjunction/notifications@5.38.0
  - @memberjunction/communication-sendgrid@5.38.0
  - @memberjunction/component-registry-client-sdk@5.38.0
  - @memberjunction/doc-utils@5.38.0
  - @memberjunction/encryption@5.38.0
  - @memberjunction/external-change-detection@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/integration-schema-builder@5.38.0
  - @memberjunction/lists@5.38.0
  - @memberjunction/data-context-server@5.38.0
  - @memberjunction/storage@5.38.0
  - @memberjunction/postgresql-dataprovider@5.38.0
  - @memberjunction/redis-provider@5.38.0
  - @memberjunction/scheduling-actions@5.38.0
  - @memberjunction/scheduling-engine-base@5.38.0
  - @memberjunction/schema-engine@5.38.0
  - @memberjunction/server-extensions-core@5.38.0
  - @memberjunction/version-history@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/scheduling-base-types@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0
  - @memberjunction/config@5.38.0
  - @memberjunction/lists-base@5.38.0

## 5.37.0

### Patch Changes

- 22b775f: Add `client:capture-data-snapshot` actionable command so agents can request the user's live view of an artifact (including client-side filter/sort/selection state) before answering. Wires the command through SkipProxyAgent and adds a chat-UI handler that captures the snapshot, attaches it as a Data Snapshot artifact, and auto-sends the followup question.
- f5531e0: Refactor the SQL render pipeline's row-cap path to be AST-based. Add `SQLParser.StripComments`, a token-aware comment stripper that preserves string literals and quoted identifiers (including SQL Server brackets) and handles nested block comments. Replace the regex-based `applyMaxRows` in `RenderPipeline` with `QueryPagingEngine.WrapWithMaxRows`, which injects `TOP`/`LIMIT` via the AST and falls back to OFFSET/FETCH for parser-unsupported CTE shapes. Throw on `MaxRows + Paging` conflicts instead of silently overriding. Route `AdhocQueryResolver` through `RenderPipeline.Run` so composition macros, templates, and row capping run consistently with saved queries.
- Updated dependencies [e32f21f]
- Updated dependencies [dadbde9]
- Updated dependencies [baf3032]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/core-actions@5.37.0
  - @memberjunction/graphql-dataprovider@5.37.0
  - @memberjunction/codegen-lib@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/generic-database-provider@5.37.0
  - @memberjunction/ai-agent-manager-actions@5.37.0
  - @memberjunction/ai-agent-manager@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/aiengine@5.37.0
  - @memberjunction/computer-use-engine@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/ai-vector-sync@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/scheduling-engine@5.37.0
  - @memberjunction/skip-types@5.37.0
  - @memberjunction/templates@5.37.0
  - @memberjunction/testing-engine@5.37.0
  - @memberjunction/actions-apollo@5.37.0
  - @memberjunction/actions-bizapps-accounting@5.37.0
  - @memberjunction/actions-bizapps-crm@5.37.0
  - @memberjunction/actions-bizapps-formbuilders@5.37.0
  - @memberjunction/actions-bizapps-lms@5.37.0
  - @memberjunction/actions-bizapps-social@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/scheduling-actions@5.37.0
  - @memberjunction/tag-engine@5.37.0
  - @memberjunction/tag-engine-base@5.37.0
  - @memberjunction/ai-mcp-client@5.37.0
  - @memberjunction/ai-vectordb@5.37.0
  - @memberjunction/ai-vectors-pinecone@5.37.0
  - @memberjunction/api-keys@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/auth-providers@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/entity-communications-base@5.37.0
  - @memberjunction/entity-communications-server@5.37.0
  - @memberjunction/notifications@5.37.0
  - @memberjunction/communication-ms-graph@5.37.0
  - @memberjunction/communication-sendgrid@5.37.0
  - @memberjunction/component-registry-client-sdk@5.37.0
  - @memberjunction/doc-utils@5.37.0
  - @memberjunction/encryption@5.37.0
  - @memberjunction/external-change-detection@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/integration-schema-builder@5.37.0
  - @memberjunction/interactive-component-types@5.37.0
  - @memberjunction/lists@5.37.0
  - @memberjunction/data-context@5.37.0
  - @memberjunction/data-context-server@5.37.0
  - @memberjunction/queue@5.37.0
  - @memberjunction/storage@5.37.0
  - @memberjunction/postgresql-dataprovider@5.37.0
  - @memberjunction/redis-provider@5.37.0
  - @memberjunction/scheduling-engine-base@5.37.0
  - @memberjunction/schema-engine@5.37.0
  - @memberjunction/search-engine@5.37.0
  - @memberjunction/server-extensions-core@5.37.0
  - @memberjunction/testing-engine-base@5.37.0
  - @memberjunction/version-history@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/config@5.37.0
  - @memberjunction/lists-base@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0
  - @memberjunction/scheduling-base-types@5.37.0

## 5.36.0

### Patch Changes

- f29b7c0: Fix `ExecuteAdhocQuery` to honor `MaxRows` and `StartRow` end-to-end. Previously the client's `RunAdhocQuery` accepted `maxRows` as a function argument but silently dropped it from the GraphQL request payload, and the server's `AdhocQueryInput` schema didn't declare the field — so callers (including the data artifact viewer's live re-execution) had no way to cap the recordset and every ad-hoc query returned the full underlying result set. `AdhocQueryInput` now exposes `MaxRows` and `StartRow`. When provided and the SQL doesn't begin with a `WITH` clause, the resolver wraps the query as `SELECT TOP (startRow + maxRows) * FROM (<sql>) AS _adhoc_capped` so the SQL engine can short-circuit at the source instead of scanning the full result. In-memory pagination still applies as a fallback (CTE-headed SQL, page > 1 carve-out) and ensures `RowCount` / `TotalRowCount` reflect the returned page correctly.
- 91036ee: Refreshable, shareable, taggable Lists with an agent-callable Actions surface.
  - New `@memberjunction/lists` core: ListOperations (delta + drop-guard + materialize/refresh/set-op), ListSharing, AudienceResolver.
  - `MJ: Lists` lineage fields (SourceViewID, SourceFilterSnapshot, LastRefreshedAt, RefreshMode, UseSnapshot) wired into Refresh-from-source.
  - GraphQL: ListOperationsResolver + GraphQLListsClient. New `SendToAudience` in communication-engine.
  - 12 new Actions covering materialize / refresh / share / invite / move / compose / resolve-audience / send-to-audience.
  - UI: Save-as-List, mixed list+view operands, compose-into-target, Shared With Me tab, invitations + audit-log dialogs, viewer-perspective gating, bulk Move/Copy with delta-confirm, tag chips + filter, list-stats sidebar, audience picker, Communications New Message page, Excel/CSV/JSON column-picker export.

- Updated dependencies [f29b7c0]
- Updated dependencies [e215af2]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/graphql-dataprovider@5.36.0
  - @memberjunction/codegen-lib@5.36.0
  - @memberjunction/lists@5.36.0
  - @memberjunction/lists-base@5.36.0
  - @memberjunction/core-actions@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/entity-communications-server@5.36.0
  - @memberjunction/notifications@5.36.0
  - @memberjunction/ai-agent-manager-actions@5.36.0
  - @memberjunction/ai-agent-manager@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/aiengine@5.36.0
  - @memberjunction/tag-engine@5.36.0
  - @memberjunction/tag-engine-base@5.36.0
  - @memberjunction/ai-mcp-client@5.36.0
  - @memberjunction/computer-use-engine@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/ai-vector-sync@5.36.0
  - @memberjunction/api-keys@5.36.0
  - @memberjunction/actions-apollo@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions-bizapps-accounting@5.36.0
  - @memberjunction/actions-bizapps-crm@5.36.0
  - @memberjunction/actions-bizapps-formbuilders@5.36.0
  - @memberjunction/actions-bizapps-lms@5.36.0
  - @memberjunction/actions-bizapps-social@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/entity-communications-base@5.36.0
  - @memberjunction/communication-ms-graph@5.36.0
  - @memberjunction/communication-sendgrid@5.36.0
  - @memberjunction/doc-utils@5.36.0
  - @memberjunction/encryption@5.36.0
  - @memberjunction/external-change-detection@5.36.0
  - @memberjunction/generic-database-provider@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/data-context@5.36.0
  - @memberjunction/queue@5.36.0
  - @memberjunction/storage@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/scheduling-actions@5.36.0
  - @memberjunction/scheduling-engine-base@5.36.0
  - @memberjunction/scheduling-engine@5.36.0
  - @memberjunction/search-engine@5.36.0
  - @memberjunction/templates@5.36.0
  - @memberjunction/testing-engine@5.36.0
  - @memberjunction/testing-engine-base@5.36.0
  - @memberjunction/version-history@5.36.0
  - @memberjunction/ai-vectordb@5.36.0
  - @memberjunction/ai-vectors-pinecone@5.36.0
  - @memberjunction/auth-providers@5.36.0
  - @memberjunction/component-registry-client-sdk@5.36.0
  - @memberjunction/integration-schema-builder@5.36.0
  - @memberjunction/interactive-component-types@5.36.0
  - @memberjunction/data-context-server@5.36.0
  - @memberjunction/postgresql-dataprovider@5.36.0
  - @memberjunction/redis-provider@5.36.0
  - @memberjunction/schema-engine@5.36.0
  - @memberjunction/server-extensions-core@5.36.0
  - @memberjunction/skip-types@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/config@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0
  - @memberjunction/scheduling-base-types@5.36.0

## 5.35.0

### Patch Changes

- c1f1cad: Add pluggable geocoding provider abstraction with Google, Geocod.io, and HERE implementations (expands GeoCodeSource enum and adds provider registry). Polish the Home dashboard pin empty state with a dismissible "Don't show this again" preference persisted via UserInfoEngine, and speed up the Add Pin panel by reading from cached DashboardEngine, UserViewEngine, QueryEngine, and ActionEngineBase singletons instead of firing fresh RunViews on every open, with background pre-warm on home load.
- 77e4782: Expose RunViewParams.BypassCache through GraphQL surface
- 32c4a02: Unify artifact and attachment delivery paths for AI agents. Seperate artifact storage from rendering. Every attachement now creates paired Artifact + ArtifactVersion and routing functions exist to replace hardcoded MIME allowlist. Unregistered file types are rejected at upload time unless the agent opts into AcceptUnregisteredFiles. Adds wildecard MIME resolver. `mj artifacts reclassify` for legacy rows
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
- Updated dependencies [77e4782]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/core-actions@5.35.0
  - @memberjunction/generic-database-provider@5.35.0
  - @memberjunction/graphql-dataprovider@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/ai-vector-sync@5.35.0
  - @memberjunction/codegen-lib@5.35.0
  - @memberjunction/postgresql-dataprovider@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ai-agent-manager-actions@5.35.0
  - @memberjunction/ai-agent-manager@5.35.0
  - @memberjunction/aiengine@5.35.0
  - @memberjunction/tag-engine@5.35.0
  - @memberjunction/tag-engine-base@5.35.0
  - @memberjunction/ai-mcp-client@5.35.0
  - @memberjunction/computer-use-engine@5.35.0
  - @memberjunction/ai-vectordb@5.35.0
  - @memberjunction/ai-vectors-pinecone@5.35.0
  - @memberjunction/api-keys@5.35.0
  - @memberjunction/actions-apollo@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions-bizapps-accounting@5.35.0
  - @memberjunction/actions-bizapps-crm@5.35.0
  - @memberjunction/actions-bizapps-formbuilders@5.35.0
  - @memberjunction/actions-bizapps-lms@5.35.0
  - @memberjunction/actions-bizapps-social@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/auth-providers@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/entity-communications-base@5.35.0
  - @memberjunction/entity-communications-server@5.35.0
  - @memberjunction/notifications@5.35.0
  - @memberjunction/communication-ms-graph@5.35.0
  - @memberjunction/communication-sendgrid@5.35.0
  - @memberjunction/component-registry-client-sdk@5.35.0
  - @memberjunction/doc-utils@5.35.0
  - @memberjunction/encryption@5.35.0
  - @memberjunction/external-change-detection@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/integration-schema-builder@5.35.0
  - @memberjunction/interactive-component-types@5.35.0
  - @memberjunction/data-context@5.35.0
  - @memberjunction/data-context-server@5.35.0
  - @memberjunction/queue@5.35.0
  - @memberjunction/storage@5.35.0
  - @memberjunction/redis-provider@5.35.0
  - @memberjunction/scheduling-actions@5.35.0
  - @memberjunction/scheduling-engine-base@5.35.0
  - @memberjunction/scheduling-engine@5.35.0
  - @memberjunction/schema-engine@5.35.0
  - @memberjunction/search-engine@5.35.0
  - @memberjunction/server-extensions-core@5.35.0
  - @memberjunction/skip-types@5.35.0
  - @memberjunction/templates@5.35.0
  - @memberjunction/testing-engine@5.35.0
  - @memberjunction/testing-engine-base@5.35.0
  - @memberjunction/version-history@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/scheduling-base-types@5.35.0
  - @memberjunction/config@5.35.0
  - @memberjunction/sql-dialect@5.35.0

## 5.34.1

### Patch Changes

- 8695f65: Add server-side query name collision resolution and extract resolveDependencies helper in React ComponentManager
- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
- Updated dependencies [5abf790]
- Updated dependencies [16e799c]
  - @memberjunction/core@5.34.1
  - @memberjunction/generic-database-provider@5.34.1
  - @memberjunction/graphql-dataprovider@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/codegen-lib@5.34.1
  - @memberjunction/ai-agent-manager-actions@5.34.1
  - @memberjunction/ai-agent-manager@5.34.1
  - @memberjunction/aiengine@5.34.1
  - @memberjunction/tag-engine@5.34.1
  - @memberjunction/tag-engine-base@5.34.1
  - @memberjunction/ai-mcp-client@5.34.1
  - @memberjunction/computer-use-engine@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/ai-vectordb@5.34.1
  - @memberjunction/ai-vectors-pinecone@5.34.1
  - @memberjunction/ai-vector-sync@5.34.1
  - @memberjunction/api-keys@5.34.1
  - @memberjunction/actions-apollo@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions-bizapps-accounting@5.34.1
  - @memberjunction/actions-bizapps-crm@5.34.1
  - @memberjunction/actions-bizapps-formbuilders@5.34.1
  - @memberjunction/actions-bizapps-lms@5.34.1
  - @memberjunction/actions-bizapps-social@5.34.1
  - @memberjunction/core-actions@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/auth-providers@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/entity-communications-base@5.34.1
  - @memberjunction/entity-communications-server@5.34.1
  - @memberjunction/notifications@5.34.1
  - @memberjunction/communication-ms-graph@5.34.1
  - @memberjunction/communication-sendgrid@5.34.1
  - @memberjunction/component-registry-client-sdk@5.34.1
  - @memberjunction/doc-utils@5.34.1
  - @memberjunction/encryption@5.34.1
  - @memberjunction/external-change-detection@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/integration-schema-builder@5.34.1
  - @memberjunction/interactive-component-types@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/data-context@5.34.1
  - @memberjunction/data-context-server@5.34.1
  - @memberjunction/queue@5.34.1
  - @memberjunction/storage@5.34.1
  - @memberjunction/postgresql-dataprovider@5.34.1
  - @memberjunction/redis-provider@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/scheduling-actions@5.34.1
  - @memberjunction/scheduling-engine-base@5.34.1
  - @memberjunction/scheduling-engine@5.34.1
  - @memberjunction/schema-engine@5.34.1
  - @memberjunction/search-engine@5.34.1
  - @memberjunction/server-extensions-core@5.34.1
  - @memberjunction/skip-types@5.34.1
  - @memberjunction/templates@5.34.1
  - @memberjunction/testing-engine@5.34.1
  - @memberjunction/testing-engine-base@5.34.1
  - @memberjunction/version-history@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/config@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1
  - @memberjunction/scheduling-base-types@5.34.1

## 5.34.0

### Minor Changes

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

- 9081314: Fix SkipProxyAgent to accept analysis-only responses from Skip's Analysis Agent path, returning the analysis markdown as the success message when no componentOptions are present.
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

- e999e0d: Add cross-server cache invalidation via shared storage provider, fix "No Applications Available" after browser refresh, use cacheSettings.verboseLogging for Redis provider, add ParameterHints to override LLM-generated sampleValues, and thread forceRefresh as BypassCache through BaseEngine config loading
- 72cb92e: Optimize component loading pipeline: remove 163 MB MJ: Components bulk load from ComponentMetadataEngine, add ComponentMetadataEngineServer for server-only use, add generic cache API to LocalCacheManager with server-side registry caching (page refresh component load reduced from 12-20s to ~70ms), add hash-based 304 support for registry fetches, remove proprietary spec caching to client database, and optimize Component Studio to load lightweight summaries on demand.
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [5d6110f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [1b258e6]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [7ccaf70]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agent-manager-actions@5.34.0
  - @memberjunction/ai-agent-manager@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/aiengine@5.34.0
  - @memberjunction/tag-engine@5.34.0
  - @memberjunction/tag-engine-base@5.34.0
  - @memberjunction/ai-mcp-client@5.34.0
  - @memberjunction/computer-use-engine@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/ai-vectordb@5.34.0
  - @memberjunction/ai-vectors-pinecone@5.34.0
  - @memberjunction/ai-vector-sync@5.34.0
  - @memberjunction/api-keys@5.34.0
  - @memberjunction/actions-apollo@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions-bizapps-accounting@5.34.0
  - @memberjunction/actions-bizapps-crm@5.34.0
  - @memberjunction/actions-bizapps-formbuilders@5.34.0
  - @memberjunction/actions-bizapps-lms@5.34.0
  - @memberjunction/actions-bizapps-social@5.34.0
  - @memberjunction/core-actions@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/codegen-lib@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/entity-communications-base@5.34.0
  - @memberjunction/entity-communications-server@5.34.0
  - @memberjunction/notifications@5.34.0
  - @memberjunction/communication-sendgrid@5.34.0
  - @memberjunction/component-registry-client-sdk@5.34.0
  - @memberjunction/config@5.34.0
  - @memberjunction/doc-utils@5.34.0
  - @memberjunction/encryption@5.34.0
  - @memberjunction/external-change-detection@5.34.0
  - @memberjunction/generic-database-provider@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/integration-schema-builder@5.34.0
  - @memberjunction/interactive-component-types@5.34.0
  - @memberjunction/data-context@5.34.0
  - @memberjunction/data-context-server@5.34.0
  - @memberjunction/storage@5.34.0
  - @memberjunction/postgresql-dataprovider@5.34.0
  - @memberjunction/redis-provider@5.34.0
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/scheduling-actions@5.34.0
  - @memberjunction/scheduling-engine-base@5.34.0
  - @memberjunction/scheduling-base-types@5.34.0
  - @memberjunction/scheduling-engine@5.34.0
  - @memberjunction/schema-engine@5.34.0
  - @memberjunction/search-engine@5.34.0
  - @memberjunction/server-extensions-core@5.34.0
  - @memberjunction/skip-types@5.34.0
  - @memberjunction/templates@5.34.0
  - @memberjunction/testing-engine@5.34.0
  - @memberjunction/testing-engine-base@5.34.0
  - @memberjunction/version-history@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/graphql-dataprovider@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/communication-ms-graph@5.34.0
  - @memberjunction/queue@5.34.0
  - @memberjunction/auth-providers@5.34.0
  - @memberjunction/ai@5.34.0

## 5.33.0

### Patch Changes

- 74b0be0: Tolerate non-ISO `maxUpdatedAt` values in the smart cache check so a malformed timestamp degrades to a cache miss instead of throwing `Invalid time value`. Also expand the MJAPI GraphQL operation log so nested variables render as truncated JSON instead of Node's `[Object]` placeholders.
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

- Updated dependencies [97ed790]
- Updated dependencies [95eb27e]
- Updated dependencies [8836d2d]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [af7180f]
- Updated dependencies [7e4957d]
- Updated dependencies [f94ebd6]
- Updated dependencies [7add405]
- Updated dependencies [3e84676]
- Updated dependencies [c8039b3]
- Updated dependencies [b0329f6]
- Updated dependencies [7716c98]
- Updated dependencies [fad046c]
  - @memberjunction/graphql-dataprovider@5.33.0
  - @memberjunction/core@5.33.0
  - @memberjunction/codegen-lib@5.33.0
  - @memberjunction/generic-database-provider@5.33.0
  - @memberjunction/postgresql-dataprovider@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/core-actions@5.33.0
  - @memberjunction/search-engine@5.33.0
  - @memberjunction/interactive-component-types@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-agent-manager-actions@5.33.0
  - @memberjunction/ai-agent-manager@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/aiengine@5.33.0
  - @memberjunction/tag-engine@5.33.0
  - @memberjunction/tag-engine-base@5.33.0
  - @memberjunction/ai-mcp-client@5.33.0
  - @memberjunction/computer-use-engine@5.33.0
  - @memberjunction/ai-vectordb@5.33.0
  - @memberjunction/ai-vectors-pinecone@5.33.0
  - @memberjunction/ai-vector-sync@5.33.0
  - @memberjunction/api-keys@5.33.0
  - @memberjunction/actions-apollo@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions-bizapps-accounting@5.33.0
  - @memberjunction/actions-bizapps-crm@5.33.0
  - @memberjunction/actions-bizapps-formbuilders@5.33.0
  - @memberjunction/actions-bizapps-lms@5.33.0
  - @memberjunction/actions-bizapps-social@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/auth-providers@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/entity-communications-base@5.33.0
  - @memberjunction/entity-communications-server@5.33.0
  - @memberjunction/notifications@5.33.0
  - @memberjunction/communication-ms-graph@5.33.0
  - @memberjunction/communication-sendgrid@5.33.0
  - @memberjunction/component-registry-client-sdk@5.33.0
  - @memberjunction/doc-utils@5.33.0
  - @memberjunction/encryption@5.33.0
  - @memberjunction/external-change-detection@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/integration-schema-builder@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/data-context@5.33.0
  - @memberjunction/data-context-server@5.33.0
  - @memberjunction/queue@5.33.0
  - @memberjunction/storage@5.33.0
  - @memberjunction/redis-provider@5.33.0
  - @memberjunction/scheduling-actions@5.33.0
  - @memberjunction/scheduling-engine-base@5.33.0
  - @memberjunction/scheduling-engine@5.33.0
  - @memberjunction/schema-engine@5.33.0
  - @memberjunction/server-extensions-core@5.33.0
  - @memberjunction/skip-types@5.33.0
  - @memberjunction/templates@5.33.0
  - @memberjunction/testing-engine@5.33.0
  - @memberjunction/testing-engine-base@5.33.0
  - @memberjunction/version-history@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/scheduling-base-types@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0
  - @memberjunction/config@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [26ee07c]
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
- Updated dependencies [ef8f900]
  - @memberjunction/scheduling-engine@5.32.0
  - @memberjunction/core@5.32.0
  - @memberjunction/core-actions@5.32.0
  - @memberjunction/codegen-lib@5.32.0
  - @memberjunction/ai-agent-manager-actions@5.32.0
  - @memberjunction/ai-agent-manager@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/aiengine@5.32.0
  - @memberjunction/tag-engine@5.32.0
  - @memberjunction/tag-engine-base@5.32.0
  - @memberjunction/ai-mcp-client@5.32.0
  - @memberjunction/computer-use-engine@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/ai-vectordb@5.32.0
  - @memberjunction/ai-vectors-pinecone@5.32.0
  - @memberjunction/ai-vector-sync@5.32.0
  - @memberjunction/api-keys@5.32.0
  - @memberjunction/actions-apollo@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions-bizapps-accounting@5.32.0
  - @memberjunction/actions-bizapps-crm@5.32.0
  - @memberjunction/actions-bizapps-formbuilders@5.32.0
  - @memberjunction/actions-bizapps-lms@5.32.0
  - @memberjunction/actions-bizapps-social@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/auth-providers@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/entity-communications-base@5.32.0
  - @memberjunction/entity-communications-server@5.32.0
  - @memberjunction/notifications@5.32.0
  - @memberjunction/communication-ms-graph@5.32.0
  - @memberjunction/communication-sendgrid@5.32.0
  - @memberjunction/component-registry-client-sdk@5.32.0
  - @memberjunction/doc-utils@5.32.0
  - @memberjunction/encryption@5.32.0
  - @memberjunction/external-change-detection@5.32.0
  - @memberjunction/generic-database-provider@5.32.0
  - @memberjunction/graphql-dataprovider@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/integration-schema-builder@5.32.0
  - @memberjunction/interactive-component-types@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/data-context@5.32.0
  - @memberjunction/data-context-server@5.32.0
  - @memberjunction/queue@5.32.0
  - @memberjunction/storage@5.32.0
  - @memberjunction/postgresql-dataprovider@5.32.0
  - @memberjunction/redis-provider@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/scheduling-actions@5.32.0
  - @memberjunction/scheduling-engine-base@5.32.0
  - @memberjunction/schema-engine@5.32.0
  - @memberjunction/search-engine@5.32.0
  - @memberjunction/server-extensions-core@5.32.0
  - @memberjunction/skip-types@5.32.0
  - @memberjunction/templates@5.32.0
  - @memberjunction/testing-engine@5.32.0
  - @memberjunction/testing-engine-base@5.32.0
  - @memberjunction/version-history@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/config@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-dialect@5.32.0
  - @memberjunction/scheduling-base-types@5.32.0

## 5.31.0

### Minor Changes

- fc8b9b8: Autotagger scope & governance — per-tenant tag scoping, per-tag governance, persisted embeddings, suggestion queue, Tag Health, and a unified Tag Governance dashboard with full UI.

  **Schema (one additive migration `V202605010846`)** — 9 new columns on `__mj.Tag` (governance + persisted embedding cache), three new tables (`__mj.TagScope` polymorphic M2M, `__mj.TagSynonym`, `__mj.TagSuggestion` review queue). Existing rows default to `IsGlobal=1` so behavior is unchanged out of the box. `IContentSourceConfiguration` JSON type extended with five net-new optional knobs (`SuggestThreshold`, `MaxNewTagsPerRun`, `MaxNewTagsPerItem`, `MaxTokensPerRun`, `MaxCostPerRun`) — CodeGen emits the typed accessor.

  **Engine (`tag-engine` / `tag-engine-base` / `core-entities-server`)** — `MJTagEntityServer` + new `MJTagScopeEntityServer` enforce the `IsGlobal ⊕ TagScope` invariant via `ValidateAsync` (no DB triggers); persisted-embedding `Save()` hook + cold-start hydrate path replace the every-startup recompute. `TagEngineBase` eagerly loads scope + synonyms in `Config()` and exposes `GetVisibleTags / GetTagBySynonym / GetTagByName(name, ctx) / GetTaxonomyTree(rootID, ctx)`. New `TagScopeFilterBuilder` (`BaseSingleton`) produces SQL fragments + in-memory predicates + child-scope subset validator. `TagEngine.ResolveTag` widened with a `'hybrid'` mode and a `ResolveTagOptions` parameter — new 4+1-tier pipeline (synonym → exact → fuzzy → semantic with tiered confidence routing → governance-gated `handleNoMatch`). `SuggestThreshold` band routes to the suggestion queue; `createAndEmbedTag` snapshots parent scope onto new children when parent is non-global. `TagGovernanceEngine` adds `ValidateAutoGrow / EnqueueSuggestion / PromoteSuggestion / RejectSuggestion`; `MergeTags` carries source synonyms (`Source='Merged'`). New `TagHealthJob` with three idempotent emitters (merge / low-usage / wide-node), gated by `MJ_AUTOTAG_RUN_TAG_HEALTH=1` env or invokable on demand. New `TagEngine.RebuildTagEmbeddings(contextUser)` utility for post-model-change rebuilds.

  **Autotag pipeline (`content-autotagging`)** — `ScopeContextResolver` derives per-source scope from `TagRootID`, `RunBudget` enforces per-run + per-item caps, new `OnAfterBatch` hook on `AutotagBaseEngine` gracefully pauses runs via the existing `CancellationRequested` machinery. `BridgeContentItemTagToTaxonomy` threads `scopeContext`, `SuggestThreshold`, source traceability, and an `onTagCreated` callback into `ResolveTag`. Per-item budget exhaustion collapses the effective mode to `hybrid` so further new tags route to suggestions instead of being auto-created.

  **Server (`server` / `graphql-dataprovider`)** — new `TagGovernanceResolver` exposes `PromoteTagSuggestion` / `RejectTagSuggestion` / `RebuildTagEmbeddings` / `RunTagHealth` mutations so suggestion dispositions run transactionally on the server. Matching `GraphQLAIClient` methods + result interfaces.

  **UI (`ng-dashboards` / `ng-core-entity-forms`)** — new `TagGovernanceResourceComponent` (registered as `'TagGovernance'`) — single dashboard with **left-nav** (top nav stays with the MJExplorer shell). Three sections built to the picked mockup options: Taxonomy (Option A — tree + governance/scope/synonyms detail-form, scope dialog with parent-subset validation), Suggestions (Option C — table + drawer with bulk actions and "if approved" preview), Tag Health (Option A — three summary cards + threshold tuning + run history + Rebuild stale embeddings). `MJContentSourceFormComponentExtended` gains a "Tag Pipeline Configuration" panel (Option B dense form) with mode picker cards, threshold sliders that auto-keep `SuggestThreshold < MatchThreshold`, scope+root, and budget fields — the existing JSON code editor stays available collapsed below as the advanced override. Multi-provider safe + UUID-compliant throughout.

  **Tests** — 271 tests across the impacted packages, all green. New: 12 `TagScopeFilterBuilder`, 8 `ValidateAutoGrow`, 4 `TagHealthJob`, 7 `RunBudget`, 8 `ScopeContextResolver`, 18 `TagGovernanceResolver`, 18 `TagGovernance` dashboard, 23 `ContentSource` form (vitest newly enabled in `ng-core-entity-forms`).

  **Documentation** — `guides/TAXONOMY_TAGGING_GUIDE.md` (~730 lines, 7 Mermaid diagrams) covers the entity model, autotag pipeline, 4+1-tier resolver, taxonomy modes, governance gates, scope inheritance, suggestion lifecycle, worked implementation guides, seeding patterns, and ops guidance. `guides/BASE_ENTITY_SERVER_PATTERNS.md` captures the persisted-embedding + `ValidateAsync` invariant + FK-cleanup-before-delete patterns this PR introduces so future agents lift the recipe rather than re-discover it. `mockups/knowledge-hub-classify-redesign/` ships 12 polished HTML mockups (3 options each across the 3 high-priority surfaces) that drove the UX direction.

  Migration ordering: apply the SQL migration → run CodeGen → `mj sync push` for the JSON-type interface → build. The migration is additive and idempotent against `IsGlobal=1` defaults; existing customers see no behavior change until they opt in by setting per-tag governance flags or moving sources off the default `auto-grow` mode.

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [84494bb]
- Updated dependencies [dfab537]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [28beaa4]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [e545a51]
- Updated dependencies [132ce24]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/tag-engine@5.31.0
  - @memberjunction/tag-engine-base@5.31.0
  - @memberjunction/graphql-dataprovider@5.31.0
  - @memberjunction/ai-agent-manager-actions@5.31.0
  - @memberjunction/ai-agent-manager@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/aiengine@5.31.0
  - @memberjunction/ai-mcp-client@5.31.0
  - @memberjunction/computer-use-engine@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/ai-vectordb@5.31.0
  - @memberjunction/ai-vectors-pinecone@5.31.0
  - @memberjunction/ai-vector-sync@5.31.0
  - @memberjunction/api-keys@5.31.0
  - @memberjunction/actions-apollo@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions-bizapps-accounting@5.31.0
  - @memberjunction/actions-bizapps-crm@5.31.0
  - @memberjunction/actions-bizapps-formbuilders@5.31.0
  - @memberjunction/actions-bizapps-lms@5.31.0
  - @memberjunction/actions-bizapps-social@5.31.0
  - @memberjunction/core-actions@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/auth-providers@5.31.0
  - @memberjunction/codegen-lib@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/entity-communications-base@5.31.0
  - @memberjunction/entity-communications-server@5.31.0
  - @memberjunction/notifications@5.31.0
  - @memberjunction/communication-ms-graph@5.31.0
  - @memberjunction/communication-sendgrid@5.31.0
  - @memberjunction/component-registry-client-sdk@5.31.0
  - @memberjunction/config@5.31.0
  - @memberjunction/doc-utils@5.31.0
  - @memberjunction/encryption@5.31.0
  - @memberjunction/external-change-detection@5.31.0
  - @memberjunction/generic-database-provider@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/integration-schema-builder@5.31.0
  - @memberjunction/interactive-component-types@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/data-context@5.31.0
  - @memberjunction/data-context-server@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/queue@5.31.0
  - @memberjunction/storage@5.31.0
  - @memberjunction/postgresql-dataprovider@5.31.0
  - @memberjunction/redis-provider@5.31.0
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/scheduling-actions@5.31.0
  - @memberjunction/scheduling-engine-base@5.31.0
  - @memberjunction/scheduling-base-types@5.31.0
  - @memberjunction/scheduling-engine@5.31.0
  - @memberjunction/schema-engine@5.31.0
  - @memberjunction/search-engine@5.31.0
  - @memberjunction/server-extensions-core@5.31.0
  - @memberjunction/skip-types@5.31.0
  - @memberjunction/templates@5.31.0
  - @memberjunction/testing-engine@5.31.0
  - @memberjunction/testing-engine-base@5.31.0
  - @memberjunction/version-history@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@5.30.1
- @memberjunction/ai-agent-manager@5.30.1
- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/aiengine@5.30.1
- @memberjunction/ai-mcp-client@5.30.1
- @memberjunction/computer-use-engine@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/ai-vectordb@5.30.1
- @memberjunction/ai-vectors-pinecone@5.30.1
- @memberjunction/ai-vector-sync@5.30.1
- @memberjunction/api-keys@5.30.1
- @memberjunction/actions-apollo@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions-bizapps-accounting@5.30.1
- @memberjunction/actions-bizapps-crm@5.30.1
- @memberjunction/actions-bizapps-formbuilders@5.30.1
- @memberjunction/actions-bizapps-lms@5.30.1
- @memberjunction/actions-bizapps-social@5.30.1
- @memberjunction/core-actions@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/auth-providers@5.30.1
- @memberjunction/codegen-lib@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/entity-communications-base@5.30.1
- @memberjunction/entity-communications-server@5.30.1
- @memberjunction/notifications@5.30.1
- @memberjunction/communication-ms-graph@5.30.1
- @memberjunction/communication-sendgrid@5.30.1
- @memberjunction/component-registry-client-sdk@5.30.1
- @memberjunction/config@5.30.1
- @memberjunction/doc-utils@5.30.1
- @memberjunction/encryption@5.30.1
- @memberjunction/external-change-detection@5.30.1
- @memberjunction/generic-database-provider@5.30.1
- @memberjunction/graphql-dataprovider@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/integration-schema-builder@5.30.1
- @memberjunction/interactive-component-types@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/data-context@5.30.1
- @memberjunction/data-context-server@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/queue@5.30.1
- @memberjunction/storage@5.30.1
- @memberjunction/postgresql-dataprovider@5.30.1
- @memberjunction/redis-provider@5.30.1
- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/scheduling-actions@5.30.1
- @memberjunction/scheduling-engine-base@5.30.1
- @memberjunction/scheduling-base-types@5.30.1
- @memberjunction/scheduling-engine@5.30.1
- @memberjunction/schema-engine@5.30.1
- @memberjunction/search-engine@5.30.1
- @memberjunction/server-extensions-core@5.30.1
- @memberjunction/skip-types@5.30.1
- @memberjunction/templates@5.30.1
- @memberjunction/testing-engine@5.30.1
- @memberjunction/testing-engine-base@5.30.1
- @memberjunction/version-history@5.30.1

## 5.30.0

### Minor Changes

- c2c5892: Activate Memory Manager consolidation pipeline with drift prevention, entity-attribute contradiction detection, Ebbinghaus decay-based archival, protection tiers, and composite importance scoring. Adds the `AIAgentNote` consolidation schema (`ConsolidatedIntoNoteID`, `ConsolidationCount`, `DerivedFromNoteIDs`, `ProtectionTier`, `ImportanceScore`) and enforces the vector-store Status invariant write-side in `MJAIAgentNoteEntityServer.Save()` / `.Delete()` so revoked notes are removed from retrieval without an MJAPI restart. Expands Memory Manager observability with per-phase run-step payloads: `scoreDistribution`, `entityTriplesExtracted`, `decayScoreDistribution`, `protectedPreserved`, `ephemeralAccelerated`, consolidation `triggerType` (forced/time/event/count), a new `Verify Consolidation Output` phase-level run step, and per-cluster `Process Consolidation Cluster` child steps. Adds 95th-percentile uniqueness outlier auto-protection in importance scoring. Deprecates the Memory Cleanup Agent in favor of the unified Memory Manager pipeline.
- 4729398: Runtime Actions — Phase 1 complete. Introduces `Action.Type='Runtime'`, a new action type where agents dynamically generate, test, and persist JavaScript actions that execute in MJ's isolated-vm sandbox with a permissioned bridge to metadata, views, queries, entity CRUD, other actions, agents, and AI prompts. Ships the v5.29.x migration (new `RuntimeActionConfiguration`, universal `MaxExecutionTimeMS`, and `CreatedByAgentID` columns on `Action`), the JSONType-authored config interface, the Zod validator with drift detection, the bidirectional IPC bridge in WorkerPool, the full `utilities.*` handler surface, the ActionSmith meta-agent with `Create Runtime Action` / `Test Runtime Action` helpers, Agent Manager wiring, the generic `Execute Agent` action, and Runtime-aware approval UI enhancements. Minor bumps across all touched packages because the schema migration + metadata records are coupled surface changes.

### Patch Changes

- 68bf87f: Archive entity CodeGen migration with updated views/SPs, field display name corrections, and RuntimeActionConfiguration type fix
- 9154ac7: feat(integration): Salesforce + Sage Intacct pipeline hardening

  **This is in-progress work — not ready to merge.** PR is open for incremental review and discussion.

  ### Sage Intacct connector
  - Range-chunked walk over `RECORDNO` for numeric-PK objects, replacing the previous PK-cursor strategy that silently dropped records when SI's natural scan order wasn't PK-ascending.
  - Upper-bound discovery via exponential probe so termination is exact (not heuristic).
  - Sub-range verification on every completed chunk (independent count of two halves must sum to the parent's count) to catch SI inconsistencies that would otherwise silently undercount.
  - Discovery-probe retry with backoff for transport-only errors; immediate fail-stop on SI API errors (permissions, schema, syntax).
  - `WHENMODIFIED` filter values normalized to SI's `MM/DD/YYYY HH:mm:ss` format — the engine sometimes passes ISO 8601 which SI rejects with `DL02000001`.
  - Bumped `DEFAULT_PAGE_SIZE` from 100 to 1000 (proven safe via probing); legacy single-pull path now hard-fails on full-page-no-resultId instead of silently dropping records via PK-cursor.

  ### Salesforce connector
  - Removed dead `queryLocator` member field. `if (this.queryLocator && ctx.CurrentCursor)` was always false (member never assigned), so every "next batch" call re-executed the original SOQL and returned the same first page until the engine's duplicate-batch guard aborted the entity. Continuation now uses `ctx.CurrentCursor` directly via `FetchNextPage`.
  - Per-batch dedup by `Id` for system metadata sObjects (TabDefinition, FormulaFunctionAllowedType) where SF returns multiple records sharing the placeholder Id `000000000000000AAA`. Drops are logged once per object instead of producing N per-record `UQ_<table>_PK` constraint violations.
  - Removed the over-aggressive `!obj.createable` filter on `isUserRelevantSObject`. Many SF objects are flagged non-createable but carry real customer data (rollups, attachment-link junctions, history-style records).
  - `BuildSOQLQuery` no longer emits `LIMIT batchSize` — that was silently capping every full result set at the page size. Pagination is via SF's native `done` / `nextRecordsUrl`.
  - Watermark comparison uses `>=` instead of `>` so records modified at exactly the watermark instant aren't dropped on the next sync.

  ### IntegrationEngine
  - New typed `SchemaNotGeneratedError` (and `detectSchemaNotGenerated` helper) — `CreateRecord`/`UpdateRecord` now detect the SQL Server `Could not find stored procedure` pattern, throw the typed error, and `ProcessPullSync` fail-stops the entire EntityMap with one `[CONFIGURATION_ERROR]` log line + remaining records marked skipped. Previously every record produced an identical per-record error, drowning sync reports in O(records) duplicates.

  ### Picker → ApplyAll resolver fixes (`IntegrationDiscoveryResolver`)
  - New `resolveSourceObjectsToNames` per-item ID/Name fallback resolver. The old `resolveSourceObjectNames` only honored the IDs path and silently discarded any selection that arrived with `SourceObjectName` only (typical for newly-discovered objects with no IntegrationObject row yet). Real-world impact: 1,156 picker selections were collapsing to 420 IntegrationObjects to 181 generated tables. `LogError` now fires on truly unresolvable selections.
  - `buildTargetConfigs` collects every silent skip into three buckets (`notInSchema`, `noFields`, `noPK`) and emits a single summary line per call: `[buildTargetConfigs summary] requested=X, accepted=Y, dropped=Z (...)`. Lossy stages in the pipeline are now greppable.

  ### SchemaEngine RSU pipeline
  - `executeMigration` chunks oversized migration SQL (>32KB) into batches of 25 statements per `ExecuteSQL` call. Salesforce-class schemas (1100+ tables) produce migrations with 17K+ ALTER TABLE statements as a single batch, which exceeded mssql's client request timeout (30s). Each chunk now resets the timeout clock.

  ### Other
  - `IntegrationSchemaSync` and `IntegrationApplyAllBatch` plumbing for filtered IntrospectSchema flow (Salesforce-only path that describes selected objects rather than a full-org probe).
  - Integration dashboard UI tweaks (connections page rendering for high-FK supertype entities).

- c199f3b: Phase 2 of the unified permissions architecture: introduces the `IPermissionProvider` interface with 9 domain providers (Entity, Application Role, Dashboard, Resource, Artifact, AI Agent, Collection, Query, Access Control Rule) aggregated by a new `PermissionEngine` singleton, adds explicit Allow/Deny support to `EntityPermission`, and ships the Permissions admin dashboard. Includes migrations for the Permission Domain catalog, EntityPermission.Type column, Dashboard FK cascade delete, ResourcePermission.SharedByUserID, and UI role permission fixes.
- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [8980b38]
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [00b5c26]
- Updated dependencies [fe35537]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/codegen-lib@5.30.0
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/aiengine@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/core-actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/integration-schema-builder@5.30.0
  - @memberjunction/schema-engine@5.30.0
  - @memberjunction/graphql-dataprovider@5.30.0
  - @memberjunction/interactive-component-types@5.30.0
  - @memberjunction/notifications@5.30.0
  - @memberjunction/communication-sendgrid@5.30.0
  - @memberjunction/encryption@5.30.0
  - @memberjunction/ai-agent-manager@5.30.0
  - @memberjunction/scheduling-engine@5.30.0
  - @memberjunction/testing-engine@5.30.0
  - @memberjunction/computer-use-engine@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/ai-vectors-pinecone@5.30.0
  - @memberjunction/ai-vector-sync@5.30.0
  - @memberjunction/communication-ms-graph@5.30.0
  - @memberjunction/generic-database-provider@5.30.0
  - @memberjunction/queue@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/search-engine@5.30.0
  - @memberjunction/templates@5.30.0
  - @memberjunction/ai-agent-manager-actions@5.30.0
  - @memberjunction/ai-mcp-client@5.30.0
  - @memberjunction/api-keys@5.30.0
  - @memberjunction/actions-apollo@5.30.0
  - @memberjunction/actions-bizapps-accounting@5.30.0
  - @memberjunction/actions-bizapps-crm@5.30.0
  - @memberjunction/actions-bizapps-formbuilders@5.30.0
  - @memberjunction/actions-bizapps-lms@5.30.0
  - @memberjunction/actions-bizapps-social@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/entity-communications-base@5.30.0
  - @memberjunction/entity-communications-server@5.30.0
  - @memberjunction/doc-utils@5.30.0
  - @memberjunction/external-change-detection@5.30.0
  - @memberjunction/data-context@5.30.0
  - @memberjunction/storage@5.30.0
  - @memberjunction/scheduling-actions@5.30.0
  - @memberjunction/scheduling-engine-base@5.30.0
  - @memberjunction/testing-engine-base@5.30.0
  - @memberjunction/version-history@5.30.0
  - @memberjunction/ai-vectordb@5.30.0
  - @memberjunction/auth-providers@5.30.0
  - @memberjunction/component-registry-client-sdk@5.30.0
  - @memberjunction/data-context-server@5.30.0
  - @memberjunction/postgresql-dataprovider@5.30.0
  - @memberjunction/redis-provider@5.30.0
  - @memberjunction/server-extensions-core@5.30.0
  - @memberjunction/skip-types@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/config@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-dialect@5.30.0
  - @memberjunction/scheduling-base-types@5.30.0

## 5.29.0

### Minor Changes

- 90a0fec: MCP Dashboard: add tool favorites (per-user pinning), bidirectional Zapier
  integration polish, and a self-contained `v5.28` migration for the new
  `MCPToolFavorite` entity (table DDL + extended properties + appended CodeGen
  output so reset-and-rebuild stays a single step).

### Patch Changes

- 5c7a57f: Add in-app feedback system with mj-dialog UI, GitHub App authentication for issue creation, and shell header integration. Feedback submissions create formatted GitHub issues with labels, severity, environment info, and browser details.
- 5585961: restore CreateFile mutation name and fix silent save failure in file upload
- Updated dependencies [e02e24e]
- Updated dependencies [bc0b6b3]
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/generic-database-provider@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/schema-engine@5.29.0
  - @memberjunction/codegen-lib@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agent-manager-actions@5.29.0
  - @memberjunction/ai-agent-manager@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/aiengine@5.29.0
  - @memberjunction/ai-mcp-client@5.29.0
  - @memberjunction/computer-use-engine@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/ai-vectordb@5.29.0
  - @memberjunction/ai-vectors-pinecone@5.29.0
  - @memberjunction/ai-vector-sync@5.29.0
  - @memberjunction/api-keys@5.29.0
  - @memberjunction/actions-apollo@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions-bizapps-accounting@5.29.0
  - @memberjunction/actions-bizapps-crm@5.29.0
  - @memberjunction/actions-bizapps-formbuilders@5.29.0
  - @memberjunction/actions-bizapps-lms@5.29.0
  - @memberjunction/actions-bizapps-social@5.29.0
  - @memberjunction/core-actions@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/auth-providers@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/entity-communications-base@5.29.0
  - @memberjunction/entity-communications-server@5.29.0
  - @memberjunction/notifications@5.29.0
  - @memberjunction/communication-ms-graph@5.29.0
  - @memberjunction/communication-sendgrid@5.29.0
  - @memberjunction/component-registry-client-sdk@5.29.0
  - @memberjunction/doc-utils@5.29.0
  - @memberjunction/encryption@5.29.0
  - @memberjunction/external-change-detection@5.29.0
  - @memberjunction/graphql-dataprovider@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/integration-schema-builder@5.29.0
  - @memberjunction/interactive-component-types@5.29.0
  - @memberjunction/data-context@5.29.0
  - @memberjunction/data-context-server@5.29.0
  - @memberjunction/queue@5.29.0
  - @memberjunction/storage@5.29.0
  - @memberjunction/postgresql-dataprovider@5.29.0
  - @memberjunction/redis-provider@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/scheduling-actions@5.29.0
  - @memberjunction/scheduling-engine-base@5.29.0
  - @memberjunction/scheduling-engine@5.29.0
  - @memberjunction/search-engine@5.29.0
  - @memberjunction/server-extensions-core@5.29.0
  - @memberjunction/skip-types@5.29.0
  - @memberjunction/templates@5.29.0
  - @memberjunction/testing-engine@5.29.0
  - @memberjunction/testing-engine-base@5.29.0
  - @memberjunction/version-history@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/config@5.29.0
  - @memberjunction/global@5.29.0
  - @memberjunction/scheduling-base-types@5.29.0

## 5.28.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [0779734]
- Updated dependencies [1d62875]
- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/codegen-lib@5.28.0
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/integration-schema-builder@5.28.0
  - @memberjunction/schema-engine@5.28.0
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/core-actions@5.28.0
  - @memberjunction/scheduling-engine@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/computer-use-engine@5.28.0
  - @memberjunction/ai-vector-sync@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/testing-engine@5.28.0
  - @memberjunction/ai-agent-manager-actions@5.28.0
  - @memberjunction/ai-agent-manager@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/aiengine@5.28.0
  - @memberjunction/ai-mcp-client@5.28.0
  - @memberjunction/ai-vectordb@5.28.0
  - @memberjunction/ai-vectors-pinecone@5.28.0
  - @memberjunction/api-keys@5.28.0
  - @memberjunction/actions-apollo@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/actions-bizapps-accounting@5.28.0
  - @memberjunction/actions-bizapps-crm@5.28.0
  - @memberjunction/actions-bizapps-formbuilders@5.28.0
  - @memberjunction/actions-bizapps-lms@5.28.0
  - @memberjunction/actions-bizapps-social@5.28.0
  - @memberjunction/auth-providers@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/entity-communications-base@5.28.0
  - @memberjunction/entity-communications-server@5.28.0
  - @memberjunction/notifications@5.28.0
  - @memberjunction/communication-ms-graph@5.28.0
  - @memberjunction/communication-sendgrid@5.28.0
  - @memberjunction/component-registry-client-sdk@5.28.0
  - @memberjunction/doc-utils@5.28.0
  - @memberjunction/encryption@5.28.0
  - @memberjunction/external-change-detection@5.28.0
  - @memberjunction/generic-database-provider@5.28.0
  - @memberjunction/graphql-dataprovider@5.28.0
  - @memberjunction/interactive-component-types@5.28.0
  - @memberjunction/data-context@5.28.0
  - @memberjunction/data-context-server@5.28.0
  - @memberjunction/queue@5.28.0
  - @memberjunction/storage@5.28.0
  - @memberjunction/postgresql-dataprovider@5.28.0
  - @memberjunction/redis-provider@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/scheduling-actions@5.28.0
  - @memberjunction/scheduling-engine-base@5.28.0
  - @memberjunction/search-engine@5.28.0
  - @memberjunction/server-extensions-core@5.28.0
  - @memberjunction/skip-types@5.28.0
  - @memberjunction/templates@5.28.0
  - @memberjunction/testing-engine-base@5.28.0
  - @memberjunction/version-history@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/config@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-dialect@5.28.0
  - @memberjunction/scheduling-base-types@5.28.0

## 5.27.1

### Patch Changes

- 6c39ff0: Replace 30s polling heartbeat with socket-primary server connectivity, using /healthcheck only as a fallback when the GraphQL socket is disconnected. Fix CORS on the /healthcheck route and derive the health URL via `new URL('/healthcheck', base)` so it resolves correctly regardless of the GRAPHQL_URI suffix.
- Updated dependencies [d18aa6c]
- Updated dependencies [6c39ff0]
  - @memberjunction/global@5.27.1
  - @memberjunction/graphql-dataprovider@5.27.1
  - @memberjunction/ai-agent-manager-actions@5.27.1
  - @memberjunction/ai-agent-manager@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/aiengine@5.27.1
  - @memberjunction/ai-mcp-client@5.27.1
  - @memberjunction/computer-use-engine@5.27.1
  - @memberjunction/ai-prompts@5.27.1
  - @memberjunction/ai-vectordb@5.27.1
  - @memberjunction/ai-vectors-pinecone@5.27.1
  - @memberjunction/ai-vector-sync@5.27.1
  - @memberjunction/api-keys@5.27.1
  - @memberjunction/actions-apollo@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions-bizapps-accounting@5.27.1
  - @memberjunction/actions-bizapps-crm@5.27.1
  - @memberjunction/actions-bizapps-formbuilders@5.27.1
  - @memberjunction/actions-bizapps-lms@5.27.1
  - @memberjunction/actions-bizapps-social@5.27.1
  - @memberjunction/core-actions@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/auth-providers@5.27.1
  - @memberjunction/codegen-lib@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/entity-communications-base@5.27.1
  - @memberjunction/entity-communications-server@5.27.1
  - @memberjunction/notifications@5.27.1
  - @memberjunction/communication-ms-graph@5.27.1
  - @memberjunction/communication-sendgrid@5.27.1
  - @memberjunction/component-registry-client-sdk@5.27.1
  - @memberjunction/doc-utils@5.27.1
  - @memberjunction/encryption@5.27.1
  - @memberjunction/external-change-detection@5.27.1
  - @memberjunction/generic-database-provider@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/integration-schema-builder@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/data-context@5.27.1
  - @memberjunction/data-context-server@5.27.1
  - @memberjunction/queue@5.27.1
  - @memberjunction/storage@5.27.1
  - @memberjunction/postgresql-dataprovider@5.27.1
  - @memberjunction/redis-provider@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/scheduling-actions@5.27.1
  - @memberjunction/scheduling-engine-base@5.27.1
  - @memberjunction/scheduling-base-types@5.27.1
  - @memberjunction/scheduling-engine@5.27.1
  - @memberjunction/schema-engine@5.27.1
  - @memberjunction/search-engine@5.27.1
  - @memberjunction/server-extensions-core@5.27.1
  - @memberjunction/skip-types@5.27.1
  - @memberjunction/templates@5.27.1
  - @memberjunction/testing-engine@5.27.1
  - @memberjunction/testing-engine-base@5.27.1
  - @memberjunction/version-history@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1
  - @memberjunction/interactive-component-types@5.27.1
  - @memberjunction/config@5.27.1
  - @memberjunction/sql-dialect@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
- Updated dependencies [1d9aa53]
  - @memberjunction/generic-database-provider@5.27.0
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/external-change-detection@5.27.0
  - @memberjunction/core-actions@5.27.0
  - @memberjunction/postgresql-dataprovider@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/codegen-lib@5.27.0
  - @memberjunction/notifications@5.27.0
  - @memberjunction/communication-ms-graph@5.27.0
  - @memberjunction/scheduling-engine@5.27.0
  - @memberjunction/ai-agent-manager-actions@5.27.0
  - @memberjunction/ai-agent-manager@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/aiengine@5.27.0
  - @memberjunction/ai-mcp-client@5.27.0
  - @memberjunction/computer-use-engine@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/ai-vectordb@5.27.0
  - @memberjunction/ai-vectors-pinecone@5.27.0
  - @memberjunction/ai-vector-sync@5.27.0
  - @memberjunction/api-keys@5.27.0
  - @memberjunction/actions-apollo@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions-bizapps-accounting@5.27.0
  - @memberjunction/actions-bizapps-crm@5.27.0
  - @memberjunction/actions-bizapps-formbuilders@5.27.0
  - @memberjunction/actions-bizapps-lms@5.27.0
  - @memberjunction/actions-bizapps-social@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/auth-providers@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/entity-communications-base@5.27.0
  - @memberjunction/entity-communications-server@5.27.0
  - @memberjunction/communication-sendgrid@5.27.0
  - @memberjunction/component-registry-client-sdk@5.27.0
  - @memberjunction/config@5.27.0
  - @memberjunction/doc-utils@5.27.0
  - @memberjunction/encryption@5.27.0
  - @memberjunction/graphql-dataprovider@5.27.0
  - @memberjunction/integration-engine@5.27.0
  - @memberjunction/integration-schema-builder@5.27.0
  - @memberjunction/interactive-component-types@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/data-context@5.27.0
  - @memberjunction/data-context-server@5.27.0
  - @memberjunction/global@5.27.0
  - @memberjunction/queue@5.27.0
  - @memberjunction/storage@5.27.0
  - @memberjunction/redis-provider@5.27.0
  - @memberjunction/sql-dialect@5.27.0
  - @memberjunction/scheduling-actions@5.27.0
  - @memberjunction/scheduling-engine-base@5.27.0
  - @memberjunction/scheduling-base-types@5.27.0
  - @memberjunction/schema-engine@5.27.0
  - @memberjunction/search-engine@5.27.0
  - @memberjunction/server-extensions-core@5.27.0
  - @memberjunction/skip-types@5.27.0
  - @memberjunction/templates@5.27.0
  - @memberjunction/testing-engine@5.27.0
  - @memberjunction/testing-engine-base@5.27.0
  - @memberjunction/version-history@5.27.0

## 5.26.0

### Minor Changes

- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-actions@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/skip-types@5.26.0
  - @memberjunction/codegen-lib@5.26.0
  - @memberjunction/external-change-detection@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-agent-manager@5.26.0
  - @memberjunction/scheduling-engine@5.26.0
  - @memberjunction/testing-engine@5.26.0
  - @memberjunction/ai-agent-manager-actions@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/aiengine@5.26.0
  - @memberjunction/ai-mcp-client@5.26.0
  - @memberjunction/computer-use-engine@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/ai-vector-sync@5.26.0
  - @memberjunction/api-keys@5.26.0
  - @memberjunction/actions-apollo@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions-bizapps-accounting@5.26.0
  - @memberjunction/actions-bizapps-crm@5.26.0
  - @memberjunction/actions-bizapps-formbuilders@5.26.0
  - @memberjunction/actions-bizapps-lms@5.26.0
  - @memberjunction/actions-bizapps-social@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/entity-communications-base@5.26.0
  - @memberjunction/entity-communications-server@5.26.0
  - @memberjunction/notifications@5.26.0
  - @memberjunction/communication-ms-graph@5.26.0
  - @memberjunction/communication-sendgrid@5.26.0
  - @memberjunction/doc-utils@5.26.0
  - @memberjunction/encryption@5.26.0
  - @memberjunction/generic-database-provider@5.26.0
  - @memberjunction/graphql-dataprovider@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/data-context@5.26.0
  - @memberjunction/queue@5.26.0
  - @memberjunction/storage@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/scheduling-actions@5.26.0
  - @memberjunction/scheduling-engine-base@5.26.0
  - @memberjunction/search-engine@5.26.0
  - @memberjunction/templates@5.26.0
  - @memberjunction/testing-engine-base@5.26.0
  - @memberjunction/version-history@5.26.0
  - @memberjunction/ai-vectordb@5.26.0
  - @memberjunction/ai-vectors-pinecone@5.26.0
  - @memberjunction/auth-providers@5.26.0
  - @memberjunction/component-registry-client-sdk@5.26.0
  - @memberjunction/interactive-component-types@5.26.0
  - @memberjunction/data-context-server@5.26.0
  - @memberjunction/postgresql-dataprovider@5.26.0
  - @memberjunction/redis-provider@5.26.0
  - @memberjunction/schema-engine@5.26.0
  - @memberjunction/server-extensions-core@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/integration-schema-builder@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/config@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-dialect@5.26.0
  - @memberjunction/scheduling-base-types@5.26.0

## 5.25.0

### Minor Changes

- 4f8e980: migration

### Patch Changes

- fc8cd52: Autotagging pipeline with run tracking, retry, and tag merge/delete; taxonomy server-side SQL aggregates; vector sync credential engine integration; search resolver and organic key support; unit test fixes across geo-core, ai-vector-sync, MJServer, and UUID compliance.
- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
- Updated dependencies [33802a7]
  - @memberjunction/core@5.25.0
  - @memberjunction/ai-vector-sync@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/external-change-detection@5.25.0
  - @memberjunction/generic-database-provider@5.25.0
  - @memberjunction/graphql-dataprovider@5.25.0
  - @memberjunction/interactive-component-types@5.25.0
  - @memberjunction/skip-types@5.25.0
  - @memberjunction/codegen-lib@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/actions-bizapps-social@5.25.0
  - @memberjunction/ai-agent-manager-actions@5.25.0
  - @memberjunction/ai-agent-manager@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/aiengine@5.25.0
  - @memberjunction/ai-mcp-client@5.25.0
  - @memberjunction/computer-use-engine@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/ai-vectors-pinecone@5.25.0
  - @memberjunction/api-keys@5.25.0
  - @memberjunction/actions-apollo@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/actions-bizapps-accounting@5.25.0
  - @memberjunction/actions-bizapps-crm@5.25.0
  - @memberjunction/actions-bizapps-formbuilders@5.25.0
  - @memberjunction/actions-bizapps-lms@5.25.0
  - @memberjunction/core-actions@5.25.0
  - @memberjunction/auth-providers@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/entity-communications-base@5.25.0
  - @memberjunction/entity-communications-server@5.25.0
  - @memberjunction/notifications@5.25.0
  - @memberjunction/communication-ms-graph@5.25.0
  - @memberjunction/communication-sendgrid@5.25.0
  - @memberjunction/component-registry-client-sdk@5.25.0
  - @memberjunction/doc-utils@5.25.0
  - @memberjunction/encryption@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/data-context@5.25.0
  - @memberjunction/data-context-server@5.25.0
  - @memberjunction/queue@5.25.0
  - @memberjunction/storage@5.25.0
  - @memberjunction/postgresql-dataprovider@5.25.0
  - @memberjunction/redis-provider@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/scheduling-actions@5.25.0
  - @memberjunction/scheduling-engine-base@5.25.0
  - @memberjunction/scheduling-engine@5.25.0
  - @memberjunction/server-extensions-core@5.25.0
  - @memberjunction/templates@5.25.0
  - @memberjunction/testing-engine@5.25.0
  - @memberjunction/testing-engine-base@5.25.0
  - @memberjunction/version-history@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/integration-schema-builder@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/config@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-dialect@5.25.0
  - @memberjunction/scheduling-base-types@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- 3a35955: Add support for AWS Cognito auth
- Updated dependencies [c318a0c]
- Updated dependencies [c8caf2c]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/ai-vectors-pinecone@5.24.0
  - @memberjunction/ai-vector-sync@5.24.0
  - @memberjunction/codegen-lib@5.24.0
  - @memberjunction/graphql-dataprovider@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/actions-bizapps-lms@5.24.0
  - @memberjunction/ai-agent-manager@5.24.0
  - @memberjunction/core-actions@5.24.0
  - @memberjunction/scheduling-engine@5.24.0
  - @memberjunction/testing-engine@5.24.0
  - @memberjunction/ai-agent-manager-actions@5.24.0
  - @memberjunction/aiengine@5.24.0
  - @memberjunction/computer-use-engine@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/skip-types@5.24.0
  - @memberjunction/templates@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/interactive-component-types@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/ai-mcp-client@5.24.0
  - @memberjunction/api-keys@5.24.0
  - @memberjunction/actions-apollo@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/actions-bizapps-accounting@5.24.0
  - @memberjunction/actions-bizapps-crm@5.24.0
  - @memberjunction/actions-bizapps-formbuilders@5.24.0
  - @memberjunction/actions-bizapps-social@5.24.0
  - @memberjunction/auth-providers@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/entity-communications-base@5.24.0
  - @memberjunction/entity-communications-server@5.24.0
  - @memberjunction/notifications@5.24.0
  - @memberjunction/communication-ms-graph@5.24.0
  - @memberjunction/communication-sendgrid@5.24.0
  - @memberjunction/component-registry-client-sdk@5.24.0
  - @memberjunction/doc-utils@5.24.0
  - @memberjunction/encryption@5.24.0
  - @memberjunction/external-change-detection@5.24.0
  - @memberjunction/generic-database-provider@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/data-context@5.24.0
  - @memberjunction/data-context-server@5.24.0
  - @memberjunction/queue@5.24.0
  - @memberjunction/storage@5.24.0
  - @memberjunction/postgresql-dataprovider@5.24.0
  - @memberjunction/redis-provider@5.24.0
  - @memberjunction/scheduling-actions@5.24.0
  - @memberjunction/scheduling-engine-base@5.24.0
  - @memberjunction/server-extensions-core@5.24.0
  - @memberjunction/testing-engine-base@5.24.0
  - @memberjunction/version-history@5.24.0
  - @memberjunction/integration-schema-builder@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/config@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-dialect@5.24.0
  - @memberjunction/scheduling-base-types@5.24.0

## 5.23.0

### Minor Changes

- 513b20c: migration/metadata

### Patch Changes

- 1d1e02e: Knowledge Hub Phase 2: autotagging pipeline, duplicate detection dashboards, and client tool invocation system.

  Autotagging: Run Pipeline button with real-time progress, direct vectorization of content items (bypasses entity documents), pipeline stage visualization, Gemini 3 Flash tagging.

  Duplicate Detection: Run Detection button with entity document picker, progress via PubSub, Kanban approve/reject with persistence.

  Client Tools: New 'ClientTools' step type in BaseAgent enabling browser-side tool invocation (navigation, UI display, tab switching) during agent execution. Includes ClientToolRequestManager server singleton, GraphQL subscription transport, runtime tool decoration, three-level timeout, loop agent integration, and 646-line documentation guide.

- Updated dependencies [247df16]
- Updated dependencies [37dc301]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
- Updated dependencies [c17be20]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/generic-database-provider@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/codegen-lib@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/ai-vectors-pinecone@5.23.0
  - @memberjunction/ai-vector-sync@5.23.0
  - @memberjunction/graphql-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/computer-use-engine@5.23.0
  - @memberjunction/ai-agent-manager-actions@5.23.0
  - @memberjunction/ai-agent-manager@5.23.0
  - @memberjunction/aiengine@5.23.0
  - @memberjunction/ai-mcp-client@5.23.0
  - @memberjunction/api-keys@5.23.0
  - @memberjunction/actions-apollo@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions-bizapps-accounting@5.23.0
  - @memberjunction/actions-bizapps-crm@5.23.0
  - @memberjunction/actions-bizapps-formbuilders@5.23.0
  - @memberjunction/actions-bizapps-lms@5.23.0
  - @memberjunction/actions-bizapps-social@5.23.0
  - @memberjunction/core-actions@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/auth-providers@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/entity-communications-base@5.23.0
  - @memberjunction/entity-communications-server@5.23.0
  - @memberjunction/notifications@5.23.0
  - @memberjunction/communication-ms-graph@5.23.0
  - @memberjunction/communication-sendgrid@5.23.0
  - @memberjunction/component-registry-client-sdk@5.23.0
  - @memberjunction/doc-utils@5.23.0
  - @memberjunction/encryption@5.23.0
  - @memberjunction/external-change-detection@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/interactive-component-types@5.23.0
  - @memberjunction/data-context@5.23.0
  - @memberjunction/data-context-server@5.23.0
  - @memberjunction/queue@5.23.0
  - @memberjunction/storage@5.23.0
  - @memberjunction/postgresql-dataprovider@5.23.0
  - @memberjunction/redis-provider@5.23.0
  - @memberjunction/scheduling-actions@5.23.0
  - @memberjunction/scheduling-engine-base@5.23.0
  - @memberjunction/scheduling-engine@5.23.0
  - @memberjunction/server-extensions-core@5.23.0
  - @memberjunction/skip-types@5.23.0
  - @memberjunction/templates@5.23.0
  - @memberjunction/testing-engine@5.23.0
  - @memberjunction/testing-engine-base@5.23.0
  - @memberjunction/version-history@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/integration-schema-builder@5.23.0
  - @memberjunction/scheduling-base-types@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0
  - @memberjunction/config@5.23.0
  - @memberjunction/sql-dialect@5.23.0

## 5.22.0

### Patch Changes

- 0b23772: Ensure agents use an isolated per-request database provider instead of the shared global singleton.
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
  - @memberjunction/ai-vectors-pinecone@5.22.0
  - @memberjunction/ai-vector-sync@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/codegen-lib@5.22.0
  - @memberjunction/ai-agent-manager-actions@5.22.0
  - @memberjunction/ai-agent-manager@5.22.0
  - @memberjunction/aiengine@5.22.0
  - @memberjunction/computer-use-engine@5.22.0
  - @memberjunction/core-actions@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/graphql-dataprovider@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/scheduling-engine@5.22.0
  - @memberjunction/skip-types@5.22.0
  - @memberjunction/templates@5.22.0
  - @memberjunction/testing-engine@5.22.0
  - @memberjunction/generic-database-provider@5.22.0
  - @memberjunction/ai-mcp-client@5.22.0
  - @memberjunction/api-keys@5.22.0
  - @memberjunction/actions-apollo@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/actions-bizapps-accounting@5.22.0
  - @memberjunction/actions-bizapps-crm@5.22.0
  - @memberjunction/actions-bizapps-formbuilders@5.22.0
  - @memberjunction/actions-bizapps-lms@5.22.0
  - @memberjunction/actions-bizapps-social@5.22.0
  - @memberjunction/auth-providers@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/entity-communications-base@5.22.0
  - @memberjunction/entity-communications-server@5.22.0
  - @memberjunction/notifications@5.22.0
  - @memberjunction/communication-ms-graph@5.22.0
  - @memberjunction/communication-sendgrid@5.22.0
  - @memberjunction/component-registry-client-sdk@5.22.0
  - @memberjunction/doc-utils@5.22.0
  - @memberjunction/encryption@5.22.0
  - @memberjunction/external-change-detection@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/interactive-component-types@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/data-context@5.22.0
  - @memberjunction/data-context-server@5.22.0
  - @memberjunction/queue@5.22.0
  - @memberjunction/storage@5.22.0
  - @memberjunction/postgresql-dataprovider@5.22.0
  - @memberjunction/redis-provider@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/scheduling-actions@5.22.0
  - @memberjunction/scheduling-engine-base@5.22.0
  - @memberjunction/server-extensions-core@5.22.0
  - @memberjunction/testing-engine-base@5.22.0
  - @memberjunction/version-history@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/integration-schema-builder@5.22.0
  - @memberjunction/scheduling-base-types@5.22.0
  - @memberjunction/config@5.22.0
  - @memberjunction/sql-dialect@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/ai-vectors-pinecone@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/aiengine@5.21.0
  - @memberjunction/interactive-component-types@5.21.0
  - @memberjunction/core-actions@5.21.0
  - @memberjunction/ai-agent-manager-actions@5.21.0
  - @memberjunction/ai-agent-manager@5.21.0
  - @memberjunction/ai-mcp-client@5.21.0
  - @memberjunction/computer-use-engine@5.21.0
  - @memberjunction/api-keys@5.21.0
  - @memberjunction/actions-apollo@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions-bizapps-accounting@5.21.0
  - @memberjunction/actions-bizapps-crm@5.21.0
  - @memberjunction/actions-bizapps-formbuilders@5.21.0
  - @memberjunction/actions-bizapps-lms@5.21.0
  - @memberjunction/actions-bizapps-social@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/auth-providers@5.21.0
  - @memberjunction/codegen-lib@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/entity-communications-base@5.21.0
  - @memberjunction/entity-communications-server@5.21.0
  - @memberjunction/notifications@5.21.0
  - @memberjunction/communication-ms-graph@5.21.0
  - @memberjunction/communication-sendgrid@5.21.0
  - @memberjunction/component-registry-client-sdk@5.21.0
  - @memberjunction/doc-utils@5.21.0
  - @memberjunction/encryption@5.21.0
  - @memberjunction/external-change-detection@5.21.0
  - @memberjunction/generic-database-provider@5.21.0
  - @memberjunction/graphql-dataprovider@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/data-context@5.21.0
  - @memberjunction/data-context-server@5.21.0
  - @memberjunction/queue@5.21.0
  - @memberjunction/storage@5.21.0
  - @memberjunction/postgresql-dataprovider@5.21.0
  - @memberjunction/redis-provider@5.21.0
  - @memberjunction/scheduling-actions@5.21.0
  - @memberjunction/scheduling-engine-base@5.21.0
  - @memberjunction/scheduling-engine@5.21.0
  - @memberjunction/server-extensions-core@5.21.0
  - @memberjunction/skip-types@5.21.0
  - @memberjunction/templates@5.21.0
  - @memberjunction/testing-engine@5.21.0
  - @memberjunction/testing-engine-base@5.21.0
  - @memberjunction/version-history@5.21.0
  - @memberjunction/integration-schema-builder@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/config@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-dialect@5.21.0
  - @memberjunction/scheduling-base-types@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [cc954e1]
- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/generic-database-provider@5.20.0
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-actions@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/postgresql-dataprovider@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-agent-manager@5.20.0
  - @memberjunction/scheduling-engine@5.20.0
  - @memberjunction/testing-engine@5.20.0
  - @memberjunction/ai-agent-manager-actions@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/aiengine@5.20.0
  - @memberjunction/ai-mcp-client@5.20.0
  - @memberjunction/computer-use-engine@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/ai-vectors-pinecone@5.20.0
  - @memberjunction/api-keys@5.20.0
  - @memberjunction/actions-apollo@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions-bizapps-accounting@5.20.0
  - @memberjunction/actions-bizapps-crm@5.20.0
  - @memberjunction/actions-bizapps-formbuilders@5.20.0
  - @memberjunction/actions-bizapps-lms@5.20.0
  - @memberjunction/actions-bizapps-social@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/auth-providers@5.20.0
  - @memberjunction/codegen-lib@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/entity-communications-base@5.20.0
  - @memberjunction/entity-communications-server@5.20.0
  - @memberjunction/notifications@5.20.0
  - @memberjunction/communication-ms-graph@5.20.0
  - @memberjunction/communication-sendgrid@5.20.0
  - @memberjunction/component-registry-client-sdk@5.20.0
  - @memberjunction/doc-utils@5.20.0
  - @memberjunction/encryption@5.20.0
  - @memberjunction/external-change-detection@5.20.0
  - @memberjunction/graphql-dataprovider@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/interactive-component-types@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/data-context@5.20.0
  - @memberjunction/data-context-server@5.20.0
  - @memberjunction/queue@5.20.0
  - @memberjunction/storage@5.20.0
  - @memberjunction/redis-provider@5.20.0
  - @memberjunction/scheduling-actions@5.20.0
  - @memberjunction/scheduling-engine-base@5.20.0
  - @memberjunction/server-extensions-core@5.20.0
  - @memberjunction/skip-types@5.20.0
  - @memberjunction/templates@5.20.0
  - @memberjunction/testing-engine-base@5.20.0
  - @memberjunction/version-history@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/integration-schema-builder@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/config@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-dialect@5.20.0
  - @memberjunction/scheduling-base-types@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-agent-manager@5.19.0
  - @memberjunction/core-actions@5.19.0
  - @memberjunction/scheduling-engine@5.19.0
  - @memberjunction/testing-engine@5.19.0
  - @memberjunction/ai-agent-manager-actions@5.19.0
  - @memberjunction/codegen-lib@5.19.0
  - @memberjunction/computer-use-engine@5.19.0
  - @memberjunction/ai@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/aiengine@5.19.0
  - @memberjunction/ai-mcp-client@5.19.0
  - @memberjunction/ai-prompts@5.19.0
  - @memberjunction/ai-provider-bundle@5.19.0
  - @memberjunction/ai-vectors-pinecone@5.19.0
  - @memberjunction/api-keys@5.19.0
  - @memberjunction/actions-apollo@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/actions-bizapps-accounting@5.19.0
  - @memberjunction/actions-bizapps-crm@5.19.0
  - @memberjunction/actions-bizapps-formbuilders@5.19.0
  - @memberjunction/actions-bizapps-lms@5.19.0
  - @memberjunction/actions-bizapps-social@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/auth-providers@5.19.0
  - @memberjunction/communication-types@5.19.0
  - @memberjunction/entity-communications-base@5.19.0
  - @memberjunction/entity-communications-server@5.19.0
  - @memberjunction/notifications@5.19.0
  - @memberjunction/communication-ms-graph@5.19.0
  - @memberjunction/communication-sendgrid@5.19.0
  - @memberjunction/component-registry-client-sdk@5.19.0
  - @memberjunction/config@5.19.0
  - @memberjunction/doc-utils@5.19.0
  - @memberjunction/encryption@5.19.0
  - @memberjunction/external-change-detection@5.19.0
  - @memberjunction/generic-database-provider@5.19.0
  - @memberjunction/graphql-dataprovider@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/integration-schema-builder@5.19.0
  - @memberjunction/interactive-component-types@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/data-context@5.19.0
  - @memberjunction/data-context-server@5.19.0
  - @memberjunction/global@5.19.0
  - @memberjunction/queue@5.19.0
  - @memberjunction/storage@5.19.0
  - @memberjunction/postgresql-dataprovider@5.19.0
  - @memberjunction/redis-provider@5.19.0
  - @memberjunction/sql-dialect@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0
  - @memberjunction/scheduling-actions@5.19.0
  - @memberjunction/scheduling-engine-base@5.19.0
  - @memberjunction/scheduling-base-types@5.19.0
  - @memberjunction/server-extensions-core@5.19.0
  - @memberjunction/skip-types@5.19.0
  - @memberjunction/templates@5.19.0
  - @memberjunction/testing-engine-base@5.19.0
  - @memberjunction/version-history@5.19.0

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
  - @memberjunction/core-actions@5.18.0
  - @memberjunction/scheduling-engine@5.18.0
  - @memberjunction/testing-engine@5.18.0
  - @memberjunction/ai-agent-manager-actions@5.18.0
  - @memberjunction/aiengine@5.18.0
  - @memberjunction/computer-use-engine@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/codegen-lib@5.18.0
  - @memberjunction/graphql-dataprovider@5.18.0
  - @memberjunction/skip-types@5.18.0
  - @memberjunction/templates@5.18.0
  - @memberjunction/generic-database-provider@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/ai-vectors-pinecone@5.18.0
  - @memberjunction/communication-ms-graph@5.18.0
  - @memberjunction/queue@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/actions-apollo@5.18.0
  - @memberjunction/actions-bizapps-accounting@5.18.0
  - @memberjunction/actions-bizapps-crm@5.18.0
  - @memberjunction/actions-bizapps-formbuilders@5.18.0
  - @memberjunction/actions-bizapps-lms@5.18.0
  - @memberjunction/actions-bizapps-social@5.18.0
  - @memberjunction/scheduling-actions@5.18.0
  - @memberjunction/notifications@5.18.0
  - @memberjunction/postgresql-dataprovider@5.18.0
  - @memberjunction/integration-schema-builder@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/external-change-detection@5.18.0
  - @memberjunction/entity-communications-server@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/ai-mcp-client@5.18.0
  - @memberjunction/api-keys@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/auth-providers@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/entity-communications-base@5.18.0
  - @memberjunction/communication-sendgrid@5.18.0
  - @memberjunction/component-registry-client-sdk@5.18.0
  - @memberjunction/config@5.18.0
  - @memberjunction/doc-utils@5.18.0
  - @memberjunction/encryption@5.18.0
  - @memberjunction/interactive-component-types@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/data-context@5.18.0
  - @memberjunction/data-context-server@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/storage@5.18.0
  - @memberjunction/redis-provider@5.18.0
  - @memberjunction/sql-dialect@5.18.0
  - @memberjunction/scheduling-engine-base@5.18.0
  - @memberjunction/scheduling-base-types@5.18.0
  - @memberjunction/server-extensions-core@5.18.0
  - @memberjunction/testing-engine-base@5.18.0
  - @memberjunction/version-history@5.18.0

## 5.17.0

### Minor Changes

- bbfbf5e: Runtime Schema Update (RSU) system with 32 integration lifecycle API endpoints, schema evolution, sync cancellation, watermark filtering, progress polling, and cascade delete fixes.

### Patch Changes

- 001fd3e: no migration
- ecf8b77: Add Slack and Teams messaging adapters for MJ AI agents with server extension framework
- Updated dependencies [4b6fd2a]
- Updated dependencies [bbfbf5e]
- Updated dependencies [001fd3e]
- Updated dependencies [ecf8b77]
- Updated dependencies [9881045]
  - @memberjunction/generic-database-provider@5.17.0
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/integration-schema-builder@5.17.0
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/graphql-dataprovider@5.17.0
  - @memberjunction/codegen-lib@5.17.0
  - @memberjunction/server-extensions-core@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/core-actions@5.17.0
  - @memberjunction/postgresql-dataprovider@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/scheduling-engine@5.17.0
  - @memberjunction/ai-agent-manager-actions@5.17.0
  - @memberjunction/ai-agent-manager@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/aiengine@5.17.0
  - @memberjunction/ai-mcp-client@5.17.0
  - @memberjunction/computer-use-engine@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/ai-vectors-pinecone@5.17.0
  - @memberjunction/api-keys@5.17.0
  - @memberjunction/actions-apollo@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions-bizapps-accounting@5.17.0
  - @memberjunction/actions-bizapps-crm@5.17.0
  - @memberjunction/actions-bizapps-formbuilders@5.17.0
  - @memberjunction/actions-bizapps-lms@5.17.0
  - @memberjunction/actions-bizapps-social@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/auth-providers@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/entity-communications-base@5.17.0
  - @memberjunction/entity-communications-server@5.17.0
  - @memberjunction/notifications@5.17.0
  - @memberjunction/communication-ms-graph@5.17.0
  - @memberjunction/communication-sendgrid@5.17.0
  - @memberjunction/component-registry-client-sdk@5.17.0
  - @memberjunction/doc-utils@5.17.0
  - @memberjunction/encryption@5.17.0
  - @memberjunction/external-change-detection@5.17.0
  - @memberjunction/interactive-component-types@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/data-context@5.17.0
  - @memberjunction/data-context-server@5.17.0
  - @memberjunction/queue@5.17.0
  - @memberjunction/storage@5.17.0
  - @memberjunction/redis-provider@5.17.0
  - @memberjunction/scheduling-actions@5.17.0
  - @memberjunction/scheduling-engine-base@5.17.0
  - @memberjunction/skip-types@5.17.0
  - @memberjunction/templates@5.17.0
  - @memberjunction/testing-engine@5.17.0
  - @memberjunction/testing-engine-base@5.17.0
  - @memberjunction/version-history@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/config@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-dialect@5.17.0
  - @memberjunction/scheduling-base-types@5.17.0

## 5.16.0

### Minor Changes

- 526cfb8: Update Create and Update stored procs for CompanyIntegration and CompanyIntegrationRun.

### Patch Changes

- 11dba07: no migration
- Updated dependencies [2387400]
- Updated dependencies [179a4ce]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/graphql-dataprovider@5.16.0
  - @memberjunction/ai-agent-manager-actions@5.16.0
  - @memberjunction/ai-agent-manager@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/aiengine@5.16.0
  - @memberjunction/ai-mcp-client@5.16.0
  - @memberjunction/computer-use-engine@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/ai-vectors-pinecone@5.16.0
  - @memberjunction/api-keys@5.16.0
  - @memberjunction/actions-apollo@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions-bizapps-accounting@5.16.0
  - @memberjunction/actions-bizapps-crm@5.16.0
  - @memberjunction/actions-bizapps-formbuilders@5.16.0
  - @memberjunction/actions-bizapps-lms@5.16.0
  - @memberjunction/actions-bizapps-social@5.16.0
  - @memberjunction/core-actions@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/auth-providers@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/entity-communications-base@5.16.0
  - @memberjunction/entity-communications-server@5.16.0
  - @memberjunction/notifications@5.16.0
  - @memberjunction/communication-ms-graph@5.16.0
  - @memberjunction/communication-sendgrid@5.16.0
  - @memberjunction/component-registry-client-sdk@5.16.0
  - @memberjunction/doc-utils@5.16.0
  - @memberjunction/encryption@5.16.0
  - @memberjunction/external-change-detection@5.16.0
  - @memberjunction/generic-database-provider@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/interactive-component-types@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/data-context@5.16.0
  - @memberjunction/data-context-server@5.16.0
  - @memberjunction/queue@5.16.0
  - @memberjunction/storage@5.16.0
  - @memberjunction/postgresql-dataprovider@5.16.0
  - @memberjunction/redis-provider@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/scheduling-actions@5.16.0
  - @memberjunction/scheduling-engine-base@5.16.0
  - @memberjunction/scheduling-engine@5.16.0
  - @memberjunction/skip-types@5.16.0
  - @memberjunction/templates@5.16.0
  - @memberjunction/testing-engine@5.16.0
  - @memberjunction/testing-engine-base@5.16.0
  - @memberjunction/version-history@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/integration-schema-builder@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/config@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/sql-dialect@5.16.0
  - @memberjunction/scheduling-base-types@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [5e85b29]
- Updated dependencies [d01f697]
- Updated dependencies [95a7b8e]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/generic-database-provider@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/core-actions@5.15.0
  - @memberjunction/actions-bizapps-crm@5.15.0
  - @memberjunction/external-change-detection@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/ai-vectors-pinecone@5.15.0
  - @memberjunction/ai-agent-manager-actions@5.15.0
  - @memberjunction/ai-agent-manager@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/aiengine@5.15.0
  - @memberjunction/ai-mcp-client@5.15.0
  - @memberjunction/computer-use-engine@5.15.0
  - @memberjunction/api-keys@5.15.0
  - @memberjunction/actions-apollo@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions-bizapps-accounting@5.15.0
  - @memberjunction/actions-bizapps-formbuilders@5.15.0
  - @memberjunction/actions-bizapps-lms@5.15.0
  - @memberjunction/actions-bizapps-social@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/entity-communications-base@5.15.0
  - @memberjunction/entity-communications-server@5.15.0
  - @memberjunction/notifications@5.15.0
  - @memberjunction/communication-ms-graph@5.15.0
  - @memberjunction/communication-sendgrid@5.15.0
  - @memberjunction/component-registry-client-sdk@5.15.0
  - @memberjunction/doc-utils@5.15.0
  - @memberjunction/encryption@5.15.0
  - @memberjunction/graphql-dataprovider@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/interactive-component-types@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/data-context@5.15.0
  - @memberjunction/data-context-server@5.15.0
  - @memberjunction/queue@5.15.0
  - @memberjunction/storage@5.15.0
  - @memberjunction/postgresql-dataprovider@5.15.0
  - @memberjunction/redis-provider@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/scheduling-actions@5.15.0
  - @memberjunction/scheduling-engine-base@5.15.0
  - @memberjunction/scheduling-engine@5.15.0
  - @memberjunction/skip-types@5.15.0
  - @memberjunction/templates@5.15.0
  - @memberjunction/testing-engine@5.15.0
  - @memberjunction/testing-engine-base@5.15.0
  - @memberjunction/version-history@5.15.0
  - @memberjunction/integration-schema-builder@5.15.0
  - @memberjunction/config@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/sql-dialect@5.15.0
  - @memberjunction/scheduling-base-types@5.15.0

## 5.14.0

### Patch Changes

- 69b5af4: Add TestQuerySQL resolver and client method for query execution testing, refactor CreateQueryResolver into QuerySystemUserResolver composing CodeGen-generated MJQuery\_ types, add lightweight query catalog for collision detection, unit tests for transitive template composition and ORDER BY stripping, and updated class registration manifests
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/generic-database-provider@5.14.0
  - @memberjunction/graphql-dataprovider@5.14.0
  - @memberjunction/skip-types@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/core-actions@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agent-manager-actions@5.14.0
  - @memberjunction/ai-agent-manager@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/aiengine@5.14.0
  - @memberjunction/ai-mcp-client@5.14.0
  - @memberjunction/computer-use-engine@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/ai-vectors-pinecone@5.14.0
  - @memberjunction/api-keys@5.14.0
  - @memberjunction/actions-apollo@5.14.0
  - @memberjunction/actions-bizapps-accounting@5.14.0
  - @memberjunction/actions-bizapps-crm@5.14.0
  - @memberjunction/actions-bizapps-formbuilders@5.14.0
  - @memberjunction/actions-bizapps-lms@5.14.0
  - @memberjunction/actions-bizapps-social@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/entity-communications-base@5.14.0
  - @memberjunction/entity-communications-server@5.14.0
  - @memberjunction/notifications@5.14.0
  - @memberjunction/communication-ms-graph@5.14.0
  - @memberjunction/communication-sendgrid@5.14.0
  - @memberjunction/component-registry-client-sdk@5.14.0
  - @memberjunction/doc-utils@5.14.0
  - @memberjunction/encryption@5.14.0
  - @memberjunction/external-change-detection@5.14.0
  - @memberjunction/interactive-component-types@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/data-context@5.14.0
  - @memberjunction/data-context-server@5.14.0
  - @memberjunction/queue@5.14.0
  - @memberjunction/storage@5.14.0
  - @memberjunction/postgresql-dataprovider@5.14.0
  - @memberjunction/redis-provider@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/scheduling-actions@5.14.0
  - @memberjunction/scheduling-engine-base@5.14.0
  - @memberjunction/scheduling-engine@5.14.0
  - @memberjunction/templates@5.14.0
  - @memberjunction/testing-engine@5.14.0
  - @memberjunction/testing-engine-base@5.14.0
  - @memberjunction/version-history@5.14.0
  - @memberjunction/integration-schema-builder@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/config@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/sql-dialect@5.14.0
  - @memberjunction/scheduling-base-types@5.14.0

## 5.13.0

### Patch Changes

- f72b538: Replace HookRegistry and DynamicPackageLoader with @RegisterClass + ClassFactory middleware pattern, and add GetResolverPaths() to BaseServerMiddleware for auto-discovery of middleware-contributed GraphQL resolvers
- Updated dependencies [9474e4a]
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/external-change-detection@5.13.0
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/core-actions@5.13.0
  - @memberjunction/ai-agent-manager-actions@5.13.0
  - @memberjunction/ai-agent-manager@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/aiengine@5.13.0
  - @memberjunction/ai-mcp-client@5.13.0
  - @memberjunction/computer-use-engine@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/ai-vectors-pinecone@5.13.0
  - @memberjunction/api-keys@5.13.0
  - @memberjunction/actions-apollo@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions-bizapps-accounting@5.13.0
  - @memberjunction/actions-bizapps-crm@5.13.0
  - @memberjunction/actions-bizapps-formbuilders@5.13.0
  - @memberjunction/actions-bizapps-lms@5.13.0
  - @memberjunction/actions-bizapps-social@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/entity-communications-base@5.13.0
  - @memberjunction/entity-communications-server@5.13.0
  - @memberjunction/notifications@5.13.0
  - @memberjunction/communication-ms-graph@5.13.0
  - @memberjunction/communication-sendgrid@5.13.0
  - @memberjunction/component-registry-client-sdk@5.13.0
  - @memberjunction/doc-utils@5.13.0
  - @memberjunction/encryption@5.13.0
  - @memberjunction/generic-database-provider@5.13.0
  - @memberjunction/graphql-dataprovider@5.13.0
  - @memberjunction/integration-engine@5.13.0
  - @memberjunction/interactive-component-types@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/data-context@5.13.0
  - @memberjunction/data-context-server@5.13.0
  - @memberjunction/queue@5.13.0
  - @memberjunction/storage@5.13.0
  - @memberjunction/postgresql-dataprovider@5.13.0
  - @memberjunction/redis-provider@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/scheduling-actions@5.13.0
  - @memberjunction/scheduling-engine-base@5.13.0
  - @memberjunction/scheduling-engine@5.13.0
  - @memberjunction/skip-types@5.13.0
  - @memberjunction/templates@5.13.0
  - @memberjunction/testing-engine@5.13.0
  - @memberjunction/testing-engine-base@5.13.0
  - @memberjunction/version-history@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/integration-schema-builder@5.13.0
  - @memberjunction/scheduling-base-types@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0
  - @memberjunction/config@5.13.0
  - @memberjunction/sql-dialect@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.
- 1567293: migration

### Patch Changes

- 7def002: Fix ExternalChangeDetection unquoted string IDs and log spam, add /healthcheck endpoint before auth middleware, return TechnicalDescription in CreateQuery/UpdateQuery mutations, and improve MJCLI config validation errors with env var hints
- Updated dependencies [6f9350c]
- Updated dependencies [05f19ff]
- Updated dependencies [257512b]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [8ca8698]
- Updated dependencies [1e5d181]
  - @memberjunction/integration-engine@5.12.0
  - @memberjunction/integration-schema-builder@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/core-actions@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/aiengine@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/skip-types@5.12.0
  - @memberjunction/generic-database-provider@5.12.0
  - @memberjunction/external-change-detection@5.12.0
  - @memberjunction/graphql-dataprovider@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/postgresql-dataprovider@5.12.0
  - @memberjunction/scheduling-engine@5.12.0
  - @memberjunction/ai-agent-manager-actions@5.12.0
  - @memberjunction/ai-agent-manager@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-mcp-client@5.12.0
  - @memberjunction/computer-use-engine@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/ai-vectors-pinecone@5.12.0
  - @memberjunction/api-keys@5.12.0
  - @memberjunction/actions-apollo@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions-bizapps-accounting@5.12.0
  - @memberjunction/actions-bizapps-crm@5.12.0
  - @memberjunction/actions-bizapps-formbuilders@5.12.0
  - @memberjunction/actions-bizapps-lms@5.12.0
  - @memberjunction/actions-bizapps-social@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/entity-communications-base@5.12.0
  - @memberjunction/entity-communications-server@5.12.0
  - @memberjunction/notifications@5.12.0
  - @memberjunction/communication-ms-graph@5.12.0
  - @memberjunction/communication-sendgrid@5.12.0
  - @memberjunction/component-registry-client-sdk@5.12.0
  - @memberjunction/doc-utils@5.12.0
  - @memberjunction/encryption@5.12.0
  - @memberjunction/interactive-component-types@5.12.0
  - @memberjunction/data-context@5.12.0
  - @memberjunction/data-context-server@5.12.0
  - @memberjunction/queue@5.12.0
  - @memberjunction/storage@5.12.0
  - @memberjunction/redis-provider@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/scheduling-actions@5.12.0
  - @memberjunction/scheduling-engine-base@5.12.0
  - @memberjunction/templates@5.12.0
  - @memberjunction/testing-engine@5.12.0
  - @memberjunction/testing-engine-base@5.12.0
  - @memberjunction/version-history@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/config@5.12.0
  - @memberjunction/global@5.12.0
  - @memberjunction/sql-dialect@5.12.0
  - @memberjunction/scheduling-base-types@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/generic-database-provider@5.11.0
  - @memberjunction/graphql-dataprovider@5.11.0
  - @memberjunction/core@5.11.0
  - @memberjunction/postgresql-dataprovider@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/ai-agent-manager-actions@5.11.0
  - @memberjunction/ai-agent-manager@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/aiengine@5.11.0
  - @memberjunction/ai-mcp-client@5.11.0
  - @memberjunction/computer-use-engine@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/ai-vectors-pinecone@5.11.0
  - @memberjunction/api-keys@5.11.0
  - @memberjunction/actions-apollo@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions-bizapps-accounting@5.11.0
  - @memberjunction/actions-bizapps-crm@5.11.0
  - @memberjunction/actions-bizapps-formbuilders@5.11.0
  - @memberjunction/actions-bizapps-lms@5.11.0
  - @memberjunction/actions-bizapps-social@5.11.0
  - @memberjunction/core-actions@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/entity-communications-base@5.11.0
  - @memberjunction/entity-communications-server@5.11.0
  - @memberjunction/notifications@5.11.0
  - @memberjunction/communication-ms-graph@5.11.0
  - @memberjunction/communication-sendgrid@5.11.0
  - @memberjunction/component-registry-client-sdk@5.11.0
  - @memberjunction/doc-utils@5.11.0
  - @memberjunction/encryption@5.11.0
  - @memberjunction/external-change-detection@5.11.0
  - @memberjunction/integration-engine@5.11.0
  - @memberjunction/interactive-component-types@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/data-context@5.11.0
  - @memberjunction/data-context-server@5.11.0
  - @memberjunction/queue@5.11.0
  - @memberjunction/storage@5.11.0
  - @memberjunction/redis-provider@5.11.0
  - @memberjunction/scheduling-actions@5.11.0
  - @memberjunction/scheduling-engine-base@5.11.0
  - @memberjunction/scheduling-engine@5.11.0
  - @memberjunction/skip-types@5.11.0
  - @memberjunction/templates@5.11.0
  - @memberjunction/testing-engine@5.11.0
  - @memberjunction/testing-engine-base@5.11.0
  - @memberjunction/version-history@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/integration-schema-builder@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/config@5.11.0
  - @memberjunction/global@5.11.0
  - @memberjunction/sql-dialect@5.11.0
  - @memberjunction/scheduling-base-types@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@5.10.1
- @memberjunction/ai-agent-manager@5.10.1
- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/aiengine@5.10.1
- @memberjunction/ai-mcp-client@5.10.1
- @memberjunction/computer-use-engine@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/ai-vectors-pinecone@5.10.1
- @memberjunction/api-keys@5.10.1
- @memberjunction/actions-apollo@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/actions-bizapps-accounting@5.10.1
- @memberjunction/actions-bizapps-crm@5.10.1
- @memberjunction/actions-bizapps-formbuilders@5.10.1
- @memberjunction/actions-bizapps-lms@5.10.1
- @memberjunction/actions-bizapps-social@5.10.1
- @memberjunction/core-actions@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/entity-communications-base@5.10.1
- @memberjunction/entity-communications-server@5.10.1
- @memberjunction/notifications@5.10.1
- @memberjunction/communication-ms-graph@5.10.1
- @memberjunction/communication-sendgrid@5.10.1
- @memberjunction/component-registry-client-sdk@5.10.1
- @memberjunction/config@5.10.1
- @memberjunction/doc-utils@5.10.1
- @memberjunction/encryption@5.10.1
- @memberjunction/external-change-detection@5.10.1
- @memberjunction/generic-database-provider@5.10.1
- @memberjunction/graphql-dataprovider@5.10.1
- @memberjunction/integration-engine@5.10.1
- @memberjunction/integration-schema-builder@5.10.1
- @memberjunction/interactive-component-types@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/data-context@5.10.1
- @memberjunction/data-context-server@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/queue@5.10.1
- @memberjunction/storage@5.10.1
- @memberjunction/postgresql-dataprovider@5.10.1
- @memberjunction/redis-provider@5.10.1
- @memberjunction/sql-dialect@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1
- @memberjunction/scheduling-actions@5.10.1
- @memberjunction/scheduling-engine-base@5.10.1
- @memberjunction/scheduling-base-types@5.10.1
- @memberjunction/scheduling-engine@5.10.1
- @memberjunction/skip-types@5.10.1
- @memberjunction/templates@5.10.1
- @memberjunction/testing-engine@5.10.1
- @memberjunction/testing-engine-base@5.10.1
- @memberjunction/version-history@5.10.1

## 5.10.0

### Patch Changes

- f2df653: Add ExternalReferenceID column to AIAgentRun for cross-system run correlation and wire it through Skip proxy. Fix CodeGen validator duplicate generation and cleanup existing duplicates.
- 4e298b7: Add TenantContext auto-sync from server to client via CurrentUserTenantContext resolver and dynamic headers API
- 5ce18ff: no migration
- Updated dependencies [f2df653]
- Updated dependencies [4e298b7]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/skip-types@5.10.0
  - @memberjunction/graphql-dataprovider@5.10.0
  - @memberjunction/ai-agent-manager-actions@5.10.0
  - @memberjunction/ai-agent-manager@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/aiengine@5.10.0
  - @memberjunction/ai-mcp-client@5.10.0
  - @memberjunction/computer-use-engine@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/ai-vectors-pinecone@5.10.0
  - @memberjunction/api-keys@5.10.0
  - @memberjunction/actions-apollo@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions-bizapps-accounting@5.10.0
  - @memberjunction/actions-bizapps-crm@5.10.0
  - @memberjunction/actions-bizapps-formbuilders@5.10.0
  - @memberjunction/actions-bizapps-lms@5.10.0
  - @memberjunction/actions-bizapps-social@5.10.0
  - @memberjunction/core-actions@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/entity-communications-base@5.10.0
  - @memberjunction/entity-communications-server@5.10.0
  - @memberjunction/notifications@5.10.0
  - @memberjunction/communication-ms-graph@5.10.0
  - @memberjunction/communication-sendgrid@5.10.0
  - @memberjunction/component-registry-client-sdk@5.10.0
  - @memberjunction/doc-utils@5.10.0
  - @memberjunction/encryption@5.10.0
  - @memberjunction/external-change-detection@5.10.0
  - @memberjunction/generic-database-provider@5.10.0
  - @memberjunction/integration-engine@5.10.0
  - @memberjunction/interactive-component-types@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/data-context@5.10.0
  - @memberjunction/data-context-server@5.10.0
  - @memberjunction/queue@5.10.0
  - @memberjunction/storage@5.10.0
  - @memberjunction/postgresql-dataprovider@5.10.0
  - @memberjunction/redis-provider@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/scheduling-actions@5.10.0
  - @memberjunction/scheduling-engine-base@5.10.0
  - @memberjunction/scheduling-engine@5.10.0
  - @memberjunction/templates@5.10.0
  - @memberjunction/testing-engine@5.10.0
  - @memberjunction/testing-engine-base@5.10.0
  - @memberjunction/version-history@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/integration-schema-builder@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/config@5.10.0
  - @memberjunction/global@5.10.0
  - @memberjunction/sql-dialect@5.10.0
  - @memberjunction/scheduling-base-types@5.10.0

## 5.9.0

### Minor Changes

- 194ddf2: Add Redis-backed ILocalStorageProvider with cross-server cache invalidation via pub/sub

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [89b6abe]
- Updated dependencies [194ddf2]
  - @memberjunction/core-actions@5.9.0
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/integration-engine@5.9.0
  - @memberjunction/integration-schema-builder@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/generic-database-provider@5.9.0
  - @memberjunction/redis-provider@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/postgresql-dataprovider@5.9.0
  - @memberjunction/ai-agent-manager-actions@5.9.0
  - @memberjunction/ai-agent-manager@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/aiengine@5.9.0
  - @memberjunction/ai-mcp-client@5.9.0
  - @memberjunction/computer-use-engine@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/api-keys@5.9.0
  - @memberjunction/actions-apollo@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions-bizapps-accounting@5.9.0
  - @memberjunction/actions-bizapps-crm@5.9.0
  - @memberjunction/actions-bizapps-formbuilders@5.9.0
  - @memberjunction/actions-bizapps-lms@5.9.0
  - @memberjunction/actions-bizapps-social@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/entity-communications-base@5.9.0
  - @memberjunction/entity-communications-server@5.9.0
  - @memberjunction/notifications@5.9.0
  - @memberjunction/communication-ms-graph@5.9.0
  - @memberjunction/communication-sendgrid@5.9.0
  - @memberjunction/doc-utils@5.9.0
  - @memberjunction/encryption@5.9.0
  - @memberjunction/external-change-detection@5.9.0
  - @memberjunction/graphql-dataprovider@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/data-context@5.9.0
  - @memberjunction/queue@5.9.0
  - @memberjunction/storage@5.9.0
  - @memberjunction/scheduling-actions@5.9.0
  - @memberjunction/scheduling-engine-base@5.9.0
  - @memberjunction/scheduling-engine@5.9.0
  - @memberjunction/templates@5.9.0
  - @memberjunction/testing-engine@5.9.0
  - @memberjunction/testing-engine-base@5.9.0
  - @memberjunction/version-history@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-vectors-pinecone@5.9.0
  - @memberjunction/component-registry-client-sdk@5.9.0
  - @memberjunction/data-context-server@5.9.0
  - @memberjunction/scheduling-base-types@5.9.0
  - @memberjunction/interactive-component-types@5.9.0
  - @memberjunction/skip-types@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0
  - @memberjunction/config@5.9.0
  - @memberjunction/sql-dialect@5.9.0

## 5.8.0

### Patch Changes

- 064cf3a: Make API key generation configurable via mj.config.cjs, fix codegen TVF sync and EntityRelationship deduplication, fix SQL logger post-processing, preserve version range prefixes in CLI bump command, and fix SkipProxyAgent crash on error responses
- Updated dependencies [064cf3a]
- Updated dependencies [de9f2c0]
- Updated dependencies [4b26456]
- Updated dependencies [0753249]
  - @memberjunction/api-keys@5.8.0
  - @memberjunction/generic-database-provider@5.8.0
  - @memberjunction/graphql-dataprovider@5.8.0
  - @memberjunction/actions-bizapps-lms@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/postgresql-dataprovider@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-agent-manager-actions@5.8.0
  - @memberjunction/ai-agent-manager@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/aiengine@5.8.0
  - @memberjunction/ai-mcp-client@5.8.0
  - @memberjunction/computer-use-engine@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/ai-vectors-pinecone@5.8.0
  - @memberjunction/actions-apollo@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions-bizapps-accounting@5.8.0
  - @memberjunction/actions-bizapps-crm@5.8.0
  - @memberjunction/actions-bizapps-formbuilders@5.8.0
  - @memberjunction/actions-bizapps-social@5.8.0
  - @memberjunction/core-actions@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/entity-communications-base@5.8.0
  - @memberjunction/entity-communications-server@5.8.0
  - @memberjunction/notifications@5.8.0
  - @memberjunction/communication-ms-graph@5.8.0
  - @memberjunction/communication-sendgrid@5.8.0
  - @memberjunction/component-registry-client-sdk@5.8.0
  - @memberjunction/doc-utils@5.8.0
  - @memberjunction/encryption@5.8.0
  - @memberjunction/external-change-detection@5.8.0
  - @memberjunction/interactive-component-types@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/data-context@5.8.0
  - @memberjunction/data-context-server@5.8.0
  - @memberjunction/queue@5.8.0
  - @memberjunction/storage@5.8.0
  - @memberjunction/scheduling-actions@5.8.0
  - @memberjunction/scheduling-engine-base@5.8.0
  - @memberjunction/scheduling-engine@5.8.0
  - @memberjunction/skip-types@5.8.0
  - @memberjunction/templates@5.8.0
  - @memberjunction/testing-engine@5.8.0
  - @memberjunction/testing-engine-base@5.8.0
  - @memberjunction/version-history@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/config@5.8.0
  - @memberjunction/global@5.8.0
  - @memberjunction/sql-dialect@5.8.0
  - @memberjunction/scheduling-base-types@5.8.0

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
  - @memberjunction/computer-use-engine@5.7.0
  - @memberjunction/core-actions@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/communication-ms-graph@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/queue@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/templates@5.7.0
  - @memberjunction/testing-engine@5.7.0
  - @memberjunction/ai-agent-manager@5.7.0
  - @memberjunction/scheduling-engine@5.7.0
  - @memberjunction/ai-agent-manager-actions@5.7.0
  - @memberjunction/ai-mcp-client@5.7.0
  - @memberjunction/ai-vectors-pinecone@5.7.0
  - @memberjunction/api-keys@5.7.0
  - @memberjunction/actions-apollo@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/actions-bizapps-accounting@5.7.0
  - @memberjunction/actions-bizapps-crm@5.7.0
  - @memberjunction/actions-bizapps-formbuilders@5.7.0
  - @memberjunction/actions-bizapps-lms@5.7.0
  - @memberjunction/actions-bizapps-social@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/entity-communications-base@5.7.0
  - @memberjunction/entity-communications-server@5.7.0
  - @memberjunction/notifications@5.7.0
  - @memberjunction/communication-sendgrid@5.7.0
  - @memberjunction/component-registry-client-sdk@5.7.0
  - @memberjunction/doc-utils@5.7.0
  - @memberjunction/encryption@5.7.0
  - @memberjunction/external-change-detection@5.7.0
  - @memberjunction/generic-database-provider@5.7.0
  - @memberjunction/graphql-dataprovider@5.7.0
  - @memberjunction/interactive-component-types@5.7.0
  - @memberjunction/data-context@5.7.0
  - @memberjunction/data-context-server@5.7.0
  - @memberjunction/storage@5.7.0
  - @memberjunction/postgresql-dataprovider@5.7.0
  - @memberjunction/scheduling-actions@5.7.0
  - @memberjunction/scheduling-engine-base@5.7.0
  - @memberjunction/skip-types@5.7.0
  - @memberjunction/testing-engine-base@5.7.0
  - @memberjunction/version-history@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0
  - @memberjunction/config@5.7.0
  - @memberjunction/global@5.7.0
  - @memberjunction/sql-dialect@5.7.0
  - @memberjunction/scheduling-base-types@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [cf9ac82]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/core-actions@5.6.0
  - @memberjunction/graphql-dataprovider@5.6.0
  - @memberjunction/ai-agent-manager-actions@5.6.0
  - @memberjunction/ai-agent-manager@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/aiengine@5.6.0
  - @memberjunction/ai-mcp-client@5.6.0
  - @memberjunction/computer-use-engine@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/ai-vectors-pinecone@5.6.0
  - @memberjunction/api-keys@5.6.0
  - @memberjunction/actions-apollo@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions-bizapps-accounting@5.6.0
  - @memberjunction/actions-bizapps-crm@5.6.0
  - @memberjunction/actions-bizapps-formbuilders@5.6.0
  - @memberjunction/actions-bizapps-lms@5.6.0
  - @memberjunction/actions-bizapps-social@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/entity-communications-base@5.6.0
  - @memberjunction/entity-communications-server@5.6.0
  - @memberjunction/notifications@5.6.0
  - @memberjunction/communication-ms-graph@5.6.0
  - @memberjunction/communication-sendgrid@5.6.0
  - @memberjunction/component-registry-client-sdk@5.6.0
  - @memberjunction/doc-utils@5.6.0
  - @memberjunction/encryption@5.6.0
  - @memberjunction/external-change-detection@5.6.0
  - @memberjunction/generic-database-provider@5.6.0
  - @memberjunction/interactive-component-types@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/data-context@5.6.0
  - @memberjunction/data-context-server@5.6.0
  - @memberjunction/queue@5.6.0
  - @memberjunction/storage@5.6.0
  - @memberjunction/postgresql-dataprovider@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/scheduling-actions@5.6.0
  - @memberjunction/scheduling-engine-base@5.6.0
  - @memberjunction/scheduling-engine@5.6.0
  - @memberjunction/skip-types@5.6.0
  - @memberjunction/templates@5.6.0
  - @memberjunction/testing-engine@5.6.0
  - @memberjunction/testing-engine-base@5.6.0
  - @memberjunction/version-history@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/config@5.6.0
  - @memberjunction/global@5.6.0
  - @memberjunction/sql-dialect@5.6.0
  - @memberjunction/scheduling-base-types@5.6.0

## 5.5.0

### Minor Changes

- ee9f788: migrations - postgres sql support!

### Patch Changes

- 7ca2459: Viewing System fixes, CodeGen cleanup, startup performance
- 0bbefcd: Fix multi-audience support for same-issuer auth providers. When multiple Auth0 apps share the same domain but have different audiences (client IDs), token validation now considers all matching providers instead of only the first one.
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/graphql-dataprovider@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/ai-agent-manager-actions@5.5.0
  - @memberjunction/ai-agent-manager@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/postgresql-dataprovider@5.5.0
  - @memberjunction/sql-dialect@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/aiengine@5.5.0
  - @memberjunction/ai-mcp-client@5.5.0
  - @memberjunction/computer-use-engine@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/ai-vectors-pinecone@5.5.0
  - @memberjunction/api-keys@5.5.0
  - @memberjunction/actions-apollo@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions-bizapps-accounting@5.5.0
  - @memberjunction/actions-bizapps-crm@5.5.0
  - @memberjunction/actions-bizapps-formbuilders@5.5.0
  - @memberjunction/actions-bizapps-lms@5.5.0
  - @memberjunction/actions-bizapps-social@5.5.0
  - @memberjunction/core-actions@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/entity-communications-base@5.5.0
  - @memberjunction/entity-communications-server@5.5.0
  - @memberjunction/notifications@5.5.0
  - @memberjunction/communication-ms-graph@5.5.0
  - @memberjunction/communication-sendgrid@5.5.0
  - @memberjunction/component-registry-client-sdk@5.5.0
  - @memberjunction/config@5.5.0
  - @memberjunction/doc-utils@5.5.0
  - @memberjunction/encryption@5.5.0
  - @memberjunction/external-change-detection@5.5.0
  - @memberjunction/generic-database-provider@5.5.0
  - @memberjunction/interactive-component-types@5.5.0
  - @memberjunction/data-context@5.5.0
  - @memberjunction/data-context-server@5.5.0
  - @memberjunction/queue@5.5.0
  - @memberjunction/storage@5.5.0
  - @memberjunction/scheduling-actions@5.5.0
  - @memberjunction/scheduling-engine-base@5.5.0
  - @memberjunction/scheduling-base-types@5.5.0
  - @memberjunction/scheduling-engine@5.5.0
  - @memberjunction/skip-types@5.5.0
  - @memberjunction/templates@5.5.0
  - @memberjunction/testing-engine@5.5.0
  - @memberjunction/testing-engine-base@5.5.0
  - @memberjunction/version-history@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@5.4.1
- @memberjunction/ai-agent-manager@5.4.1
- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/aiengine@5.4.1
- @memberjunction/ai-mcp-client@5.4.1
- @memberjunction/computer-use-engine@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/ai-vectors-pinecone@5.4.1
- @memberjunction/api-keys@5.4.1
- @memberjunction/actions-apollo@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions-bizapps-accounting@5.4.1
- @memberjunction/actions-bizapps-crm@5.4.1
- @memberjunction/actions-bizapps-formbuilders@5.4.1
- @memberjunction/actions-bizapps-lms@5.4.1
- @memberjunction/actions-bizapps-social@5.4.1
- @memberjunction/core-actions@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/communication-types@5.4.1
- @memberjunction/entity-communications-base@5.4.1
- @memberjunction/entity-communications-server@5.4.1
- @memberjunction/notifications@5.4.1
- @memberjunction/communication-ms-graph@5.4.1
- @memberjunction/communication-sendgrid@5.4.1
- @memberjunction/component-registry-client-sdk@5.4.1
- @memberjunction/config@5.4.1
- @memberjunction/doc-utils@5.4.1
- @memberjunction/encryption@5.4.1
- @memberjunction/external-change-detection@5.4.1
- @memberjunction/graphql-dataprovider@5.4.1
- @memberjunction/interactive-component-types@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/data-context@5.4.1
- @memberjunction/data-context-server@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/queue@5.4.1
- @memberjunction/storage@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/scheduling-actions@5.4.1
- @memberjunction/scheduling-engine-base@5.4.1
- @memberjunction/scheduling-base-types@5.4.1
- @memberjunction/scheduling-engine@5.4.1
- @memberjunction/skip-types@5.4.1
- @memberjunction/templates@5.4.1
- @memberjunction/testing-engine@5.4.1
- @memberjunction/testing-engine-base@5.4.1
- @memberjunction/version-history@5.4.1

## 5.4.0

### Patch Changes

- 8a11457: Add centralized fire-and-forget pattern for all long-running GraphQL mutations (RunTest, RunTestSuite, RunAIAgent, RunAIAgentFromConversationDetail) to avoid Azure's ~230s HTTP proxy timeout. Use fire-and-forget mutation to avoid Azure proxy timeouts on agent execution, allow \_\_ prefixed schema names in Open App manifest validation, add inlineSources to Angular tsconfig for vendor sourcemap support, and add .env.\* to gitignore
- c9a760c: no migration
- Updated dependencies [8a11457]
- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
- Updated dependencies [cde53a9]
- Updated dependencies [9604926]
  - @memberjunction/graphql-dataprovider@5.4.0
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/actions-bizapps-lms@5.4.0
  - @memberjunction/ai-agent-manager-actions@5.4.0
  - @memberjunction/ai-agent-manager@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/aiengine@5.4.0
  - @memberjunction/ai-mcp-client@5.4.0
  - @memberjunction/computer-use-engine@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/api-keys@5.4.0
  - @memberjunction/actions-apollo@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions-bizapps-accounting@5.4.0
  - @memberjunction/actions-bizapps-crm@5.4.0
  - @memberjunction/actions-bizapps-formbuilders@5.4.0
  - @memberjunction/actions-bizapps-social@5.4.0
  - @memberjunction/core-actions@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/entity-communications-base@5.4.0
  - @memberjunction/entity-communications-server@5.4.0
  - @memberjunction/notifications@5.4.0
  - @memberjunction/communication-ms-graph@5.4.0
  - @memberjunction/communication-sendgrid@5.4.0
  - @memberjunction/doc-utils@5.4.0
  - @memberjunction/encryption@5.4.0
  - @memberjunction/external-change-detection@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/data-context@5.4.0
  - @memberjunction/queue@5.4.0
  - @memberjunction/storage@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/scheduling-actions@5.4.0
  - @memberjunction/scheduling-engine-base@5.4.0
  - @memberjunction/scheduling-engine@5.4.0
  - @memberjunction/templates@5.4.0
  - @memberjunction/testing-engine@5.4.0
  - @memberjunction/testing-engine-base@5.4.0
  - @memberjunction/version-history@5.4.0
  - @memberjunction/skip-types@5.4.0
  - @memberjunction/ai-vectors-pinecone@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/data-context-server@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/component-registry-client-sdk@5.4.0
  - @memberjunction/config@5.4.0
  - @memberjunction/interactive-component-types@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0
  - @memberjunction/scheduling-base-types@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/computer-use-engine@5.3.1
- @memberjunction/ai-agent-manager-actions@5.3.1
- @memberjunction/ai-agent-manager@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/aiengine@5.3.1
- @memberjunction/ai-mcp-client@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/ai-vectors-pinecone@5.3.1
- @memberjunction/api-keys@5.3.1
- @memberjunction/actions-apollo@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions-bizapps-accounting@5.3.1
- @memberjunction/actions-bizapps-crm@5.3.1
- @memberjunction/actions-bizapps-formbuilders@5.3.1
- @memberjunction/actions-bizapps-lms@5.3.1
- @memberjunction/actions-bizapps-social@5.3.1
- @memberjunction/core-actions@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/entity-communications-base@5.3.1
- @memberjunction/entity-communications-server@5.3.1
- @memberjunction/notifications@5.3.1
- @memberjunction/communication-ms-graph@5.3.1
- @memberjunction/communication-sendgrid@5.3.1
- @memberjunction/component-registry-client-sdk@5.3.1
- @memberjunction/config@5.3.1
- @memberjunction/doc-utils@5.3.1
- @memberjunction/encryption@5.3.1
- @memberjunction/external-change-detection@5.3.1
- @memberjunction/graphql-dataprovider@5.3.1
- @memberjunction/interactive-component-types@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/data-context@5.3.1
- @memberjunction/data-context-server@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/queue@5.3.1
- @memberjunction/storage@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/scheduling-actions@5.3.1
- @memberjunction/scheduling-engine-base@5.3.1
- @memberjunction/scheduling-base-types@5.3.1
- @memberjunction/scheduling-engine@5.3.1
- @memberjunction/skip-types@5.3.1
- @memberjunction/templates@5.3.1
- @memberjunction/testing-engine@5.3.1
- @memberjunction/testing-engine-base@5.3.1
- @memberjunction/version-history@5.3.1

## 5.3.0

### Patch Changes

- a6aea29: Fix artifact auto-open for delegated sub-agent completions, add SSE-aware request method and fire-and-forget GraphQL mutation to prevent Azure proxy timeouts, fix WebSocket reconnection catch-up check, and remove crossOrigin CORS enforcement with fallback CDN support in React runtime
- Updated dependencies [a6aea29]
- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/graphql-dataprovider@5.3.0
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-agent-manager@5.3.0
  - @memberjunction/core-actions@5.3.0
  - @memberjunction/scheduling-engine@5.3.0
  - @memberjunction/testing-engine@5.3.0
  - @memberjunction/ai-agent-manager-actions@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/aiengine@5.3.0
  - @memberjunction/ai-mcp-client@5.3.0
  - @memberjunction/computer-use-engine@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/api-keys@5.3.0
  - @memberjunction/actions-apollo@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions-bizapps-accounting@5.3.0
  - @memberjunction/actions-bizapps-crm@5.3.0
  - @memberjunction/actions-bizapps-formbuilders@5.3.0
  - @memberjunction/actions-bizapps-lms@5.3.0
  - @memberjunction/actions-bizapps-social@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/entity-communications-base@5.3.0
  - @memberjunction/entity-communications-server@5.3.0
  - @memberjunction/notifications@5.3.0
  - @memberjunction/communication-ms-graph@5.3.0
  - @memberjunction/communication-sendgrid@5.3.0
  - @memberjunction/doc-utils@5.3.0
  - @memberjunction/encryption@5.3.0
  - @memberjunction/external-change-detection@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/data-context@5.3.0
  - @memberjunction/queue@5.3.0
  - @memberjunction/storage@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/scheduling-actions@5.3.0
  - @memberjunction/scheduling-engine-base@5.3.0
  - @memberjunction/templates@5.3.0
  - @memberjunction/testing-engine-base@5.3.0
  - @memberjunction/version-history@5.3.0
  - @memberjunction/skip-types@5.3.0
  - @memberjunction/ai-vectors-pinecone@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/data-context-server@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/component-registry-client-sdk@5.3.0
  - @memberjunction/config@5.3.0
  - @memberjunction/interactive-component-types@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0
  - @memberjunction/scheduling-base-types@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/graphql-dataprovider@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/data-context@5.2.0
  - @memberjunction/doc-utils@5.2.0
  - @memberjunction/ai-agent-manager-actions@5.2.0
  - @memberjunction/ai-agent-manager@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/aiengine@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/core-actions@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/entity-communications-base@5.2.0
  - @memberjunction/entity-communications-server@5.2.0
  - @memberjunction/scheduling-engine-base@5.2.0
  - @memberjunction/scheduling-base-types@5.2.0
  - @memberjunction/scheduling-engine@5.2.0
  - @memberjunction/templates@5.2.0
  - @memberjunction/ai-mcp-client@5.2.0
  - @memberjunction/api-keys@5.2.0
  - @memberjunction/actions-apollo@5.2.0
  - @memberjunction/actions-bizapps-accounting@5.2.0
  - @memberjunction/actions-bizapps-crm@5.2.0
  - @memberjunction/actions-bizapps-formbuilders@5.2.0
  - @memberjunction/actions-bizapps-lms@5.2.0
  - @memberjunction/actions-bizapps-social@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/notifications@5.2.0
  - @memberjunction/communication-ms-graph@5.2.0
  - @memberjunction/communication-sendgrid@5.2.0
  - @memberjunction/encryption@5.2.0
  - @memberjunction/external-change-detection@5.2.0
  - @memberjunction/queue@5.2.0
  - @memberjunction/storage@5.2.0
  - @memberjunction/scheduling-actions@5.2.0
  - @memberjunction/testing-engine@5.2.0
  - @memberjunction/testing-engine-base@5.2.0
  - @memberjunction/version-history@5.2.0
  - @memberjunction/ai-vectors-pinecone@5.2.0
  - @memberjunction/component-registry-client-sdk@5.2.0
  - @memberjunction/interactive-component-types@5.2.0
  - @memberjunction/data-context-server@5.2.0
  - @memberjunction/skip-types@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/config@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-agent-manager-actions@5.1.0
  - @memberjunction/ai-agent-manager@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/aiengine@5.1.0
  - @memberjunction/ai-mcp-client@5.1.0
  - @memberjunction/ai-prompts@5.1.0
  - @memberjunction/ai-vectors-pinecone@5.1.0
  - @memberjunction/api-keys@5.1.0
  - @memberjunction/actions-apollo@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions-bizapps-accounting@5.1.0
  - @memberjunction/actions-bizapps-crm@5.1.0
  - @memberjunction/actions-bizapps-formbuilders@5.1.0
  - @memberjunction/actions-bizapps-lms@5.1.0
  - @memberjunction/actions-bizapps-social@5.1.0
  - @memberjunction/core-actions@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/entity-communications-base@5.1.0
  - @memberjunction/entity-communications-server@5.1.0
  - @memberjunction/notifications@5.1.0
  - @memberjunction/communication-ms-graph@5.1.0
  - @memberjunction/communication-sendgrid@5.1.0
  - @memberjunction/component-registry-client-sdk@5.1.0
  - @memberjunction/doc-utils@5.1.0
  - @memberjunction/encryption@5.1.0
  - @memberjunction/external-change-detection@5.1.0
  - @memberjunction/graphql-dataprovider@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/data-context@5.1.0
  - @memberjunction/data-context-server@5.1.0
  - @memberjunction/queue@5.1.0
  - @memberjunction/storage@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/scheduling-actions@5.1.0
  - @memberjunction/scheduling-engine-base@5.1.0
  - @memberjunction/scheduling-base-types@5.1.0
  - @memberjunction/scheduling-engine@5.1.0
  - @memberjunction/templates@5.1.0
  - @memberjunction/testing-engine@5.1.0
  - @memberjunction/testing-engine-base@5.1.0
  - @memberjunction/version-history@5.1.0
  - @memberjunction/skip-types@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0
  - @memberjunction/interactive-component-types@5.1.0
  - @memberjunction/config@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 737b56b: Add SimpleQueryFieldInfo for query field lineage tracking in InteractiveComponents, sync DeleteOptionsInput fields with server schema in GraphQLDataProvider, and flatten tsconfig files in distribution for cleaner package builds
- Updated dependencies [786a390]
- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/graphql-dataprovider@5.0.0
  - @memberjunction/interactive-component-types@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agent-manager-actions@5.0.0
  - @memberjunction/ai-agent-manager@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/aiengine@5.0.0
  - @memberjunction/ai-mcp-client@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/ai-vectors-pinecone@5.0.0
  - @memberjunction/api-keys@5.0.0
  - @memberjunction/actions-apollo@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions-bizapps-accounting@5.0.0
  - @memberjunction/actions-bizapps-crm@5.0.0
  - @memberjunction/actions-bizapps-formbuilders@5.0.0
  - @memberjunction/actions-bizapps-lms@5.0.0
  - @memberjunction/actions-bizapps-social@5.0.0
  - @memberjunction/core-actions@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/entity-communications-base@5.0.0
  - @memberjunction/entity-communications-server@5.0.0
  - @memberjunction/notifications@5.0.0
  - @memberjunction/communication-ms-graph@5.0.0
  - @memberjunction/communication-sendgrid@5.0.0
  - @memberjunction/component-registry-client-sdk@5.0.0
  - @memberjunction/config@5.0.0
  - @memberjunction/doc-utils@5.0.0
  - @memberjunction/encryption@5.0.0
  - @memberjunction/external-change-detection@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/data-context@5.0.0
  - @memberjunction/data-context-server@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/queue@5.0.0
  - @memberjunction/storage@5.0.0
  - @memberjunction/scheduling-actions@5.0.0
  - @memberjunction/scheduling-engine-base@5.0.0
  - @memberjunction/scheduling-base-types@5.0.0
  - @memberjunction/scheduling-engine@5.0.0
  - @memberjunction/skip-types@5.0.0
  - @memberjunction/templates@5.0.0
  - @memberjunction/testing-engine@5.0.0
  - @memberjunction/testing-engine-base@5.0.0
  - @memberjunction/version-history@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [c433302]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/communication-ms-graph@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-agent-manager-actions@4.4.0
  - @memberjunction/ai-agent-manager@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/aiengine@4.4.0
  - @memberjunction/ai-mcp-client@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/ai-vectors-pinecone@4.4.0
  - @memberjunction/api-keys@4.4.0
  - @memberjunction/actions-apollo@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions-bizapps-accounting@4.4.0
  - @memberjunction/actions-bizapps-crm@4.4.0
  - @memberjunction/actions-bizapps-formbuilders@4.4.0
  - @memberjunction/actions-bizapps-lms@4.4.0
  - @memberjunction/actions-bizapps-social@4.4.0
  - @memberjunction/core-actions@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/entity-communications-base@4.4.0
  - @memberjunction/entity-communications-server@4.4.0
  - @memberjunction/notifications@4.4.0
  - @memberjunction/communication-sendgrid@4.4.0
  - @memberjunction/component-registry-client-sdk@4.4.0
  - @memberjunction/doc-utils@4.4.0
  - @memberjunction/encryption@4.4.0
  - @memberjunction/external-change-detection@4.4.0
  - @memberjunction/graphql-dataprovider@4.4.0
  - @memberjunction/interactive-component-types@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/data-context@4.4.0
  - @memberjunction/data-context-server@4.4.0
  - @memberjunction/queue@4.4.0
  - @memberjunction/storage@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/scheduling-actions@4.4.0
  - @memberjunction/scheduling-engine-base@4.4.0
  - @memberjunction/scheduling-engine@4.4.0
  - @memberjunction/skip-types@4.4.0
  - @memberjunction/templates@4.4.0
  - @memberjunction/testing-engine@4.4.0
  - @memberjunction/testing-engine-base@4.4.0
  - @memberjunction/version-history@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/config@4.4.0
  - @memberjunction/global@4.4.0
  - @memberjunction/scheduling-base-types@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@4.3.1
- @memberjunction/ai-agent-manager@4.3.1
- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/aiengine@4.3.1
- @memberjunction/ai-mcp-client@4.3.1
- @memberjunction/ai-prompts@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/ai-vectors-pinecone@4.3.1
- @memberjunction/api-keys@4.3.1
- @memberjunction/actions-apollo@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/actions-bizapps-accounting@4.3.1
- @memberjunction/actions-bizapps-crm@4.3.1
- @memberjunction/actions-bizapps-formbuilders@4.3.1
- @memberjunction/actions-bizapps-lms@4.3.1
- @memberjunction/actions-bizapps-social@4.3.1
- @memberjunction/core-actions@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/communication-types@4.3.1
- @memberjunction/entity-communications-base@4.3.1
- @memberjunction/entity-communications-server@4.3.1
- @memberjunction/notifications@4.3.1
- @memberjunction/communication-ms-graph@4.3.1
- @memberjunction/communication-sendgrid@4.3.1
- @memberjunction/component-registry-client-sdk@4.3.1
- @memberjunction/config@4.3.1
- @memberjunction/doc-utils@4.3.1
- @memberjunction/encryption@4.3.1
- @memberjunction/external-change-detection@4.3.1
- @memberjunction/graphql-dataprovider@4.3.1
- @memberjunction/interactive-component-types@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/core-entities-server@4.3.1
- @memberjunction/data-context@4.3.1
- @memberjunction/data-context-server@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/queue@4.3.1
- @memberjunction/storage@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1
- @memberjunction/scheduling-actions@4.3.1
- @memberjunction/scheduling-engine-base@4.3.1
- @memberjunction/scheduling-base-types@4.3.1
- @memberjunction/scheduling-engine@4.3.1
- @memberjunction/skip-types@4.3.1
- @memberjunction/templates@4.3.1
- @memberjunction/testing-engine@4.3.1
- @memberjunction/testing-engine-base@4.3.1
- @memberjunction/version-history@4.3.1

## 4.3.0

### Minor Changes

- 564e1af: migration

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/graphql-dataprovider@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ai-agent-manager@4.3.0
  - @memberjunction/core-actions@4.3.0
  - @memberjunction/scheduling-engine@4.3.0
  - @memberjunction/testing-engine@4.3.0
  - @memberjunction/ai-agent-manager-actions@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/aiengine@4.3.0
  - @memberjunction/ai-mcp-client@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/ai-vectors-pinecone@4.3.0
  - @memberjunction/api-keys@4.3.0
  - @memberjunction/actions-apollo@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions-bizapps-accounting@4.3.0
  - @memberjunction/actions-bizapps-crm@4.3.0
  - @memberjunction/actions-bizapps-formbuilders@4.3.0
  - @memberjunction/actions-bizapps-lms@4.3.0
  - @memberjunction/actions-bizapps-social@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/entity-communications-base@4.3.0
  - @memberjunction/entity-communications-server@4.3.0
  - @memberjunction/notifications@4.3.0
  - @memberjunction/communication-ms-graph@4.3.0
  - @memberjunction/communication-sendgrid@4.3.0
  - @memberjunction/component-registry-client-sdk@4.3.0
  - @memberjunction/doc-utils@4.3.0
  - @memberjunction/encryption@4.3.0
  - @memberjunction/external-change-detection@4.3.0
  - @memberjunction/interactive-component-types@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/data-context@4.3.0
  - @memberjunction/data-context-server@4.3.0
  - @memberjunction/queue@4.3.0
  - @memberjunction/storage@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/scheduling-actions@4.3.0
  - @memberjunction/scheduling-engine-base@4.3.0
  - @memberjunction/skip-types@4.3.0
  - @memberjunction/templates@4.3.0
  - @memberjunction/testing-engine-base@4.3.0
  - @memberjunction/version-history@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/config@4.3.0
  - @memberjunction/global@4.3.0
  - @memberjunction/scheduling-base-types@4.3.0

## 4.2.0

### Patch Changes

- d2938db: Update auth providers for latest SDK compatibility:
  - MSAL: Fix v5.x error codes (timed_out replaces monitor_window_timeout), add proactive token refresh with refreshTokenExpirationOffsetSeconds, use CacheLookupPolicy.Default
  - Okta: Replace deprecated handleLoginRedirect() with handleRedirect(), add error handling for invalid_grant, access_denied, and user_canceled_request OAuth errors

  Fix GraphQL DeleteOptionsInput schema mismatch:
  - Add missing ReplayOnly and IsParentEntityDelete fields to DeleteOptionsInput GraphQL type
  - These fields were added to EntityDeleteOptions in MJCore but not synced to the GraphQL schema
  - Fixes "Field is not defined by type DeleteOptionsInput" errors when deleting entities
  - @memberjunction/ai-agent-manager-actions@4.2.0
  - @memberjunction/ai-agent-manager@4.2.0
  - @memberjunction/ai-agents@4.2.0
  - @memberjunction/ai@4.2.0
  - @memberjunction/ai-core-plus@4.2.0
  - @memberjunction/aiengine@4.2.0
  - @memberjunction/ai-mcp-client@4.2.0
  - @memberjunction/ai-prompts@4.2.0
  - @memberjunction/ai-provider-bundle@4.2.0
  - @memberjunction/ai-vectors-pinecone@4.2.0
  - @memberjunction/api-keys@4.2.0
  - @memberjunction/actions-apollo@4.2.0
  - @memberjunction/actions-base@4.2.0
  - @memberjunction/actions-bizapps-accounting@4.2.0
  - @memberjunction/actions-bizapps-crm@4.2.0
  - @memberjunction/actions-bizapps-formbuilders@4.2.0
  - @memberjunction/actions-bizapps-lms@4.2.0
  - @memberjunction/actions-bizapps-social@4.2.0
  - @memberjunction/core-actions@4.2.0
  - @memberjunction/actions@4.2.0
  - @memberjunction/communication-types@4.2.0
  - @memberjunction/entity-communications-base@4.2.0
  - @memberjunction/entity-communications-server@4.2.0
  - @memberjunction/notifications@4.2.0
  - @memberjunction/communication-ms-graph@4.2.0
  - @memberjunction/communication-sendgrid@4.2.0
  - @memberjunction/component-registry-client-sdk@4.2.0
  - @memberjunction/config@4.2.0
  - @memberjunction/doc-utils@4.2.0
  - @memberjunction/encryption@4.2.0
  - @memberjunction/external-change-detection@4.2.0
  - @memberjunction/graphql-dataprovider@4.2.0
  - @memberjunction/interactive-component-types@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/core-entities@4.2.0
  - @memberjunction/core-entities-server@4.2.0
  - @memberjunction/data-context@4.2.0
  - @memberjunction/data-context-server@4.2.0
  - @memberjunction/global@4.2.0
  - @memberjunction/queue@4.2.0
  - @memberjunction/storage@4.2.0
  - @memberjunction/sqlserver-dataprovider@4.2.0
  - @memberjunction/scheduling-actions@4.2.0
  - @memberjunction/scheduling-engine-base@4.2.0
  - @memberjunction/scheduling-base-types@4.2.0
  - @memberjunction/scheduling-engine@4.2.0
  - @memberjunction/skip-types@4.2.0
  - @memberjunction/templates@4.2.0
  - @memberjunction/testing-engine@4.2.0
  - @memberjunction/testing-engine-base@4.2.0
  - @memberjunction/version-history@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/actions-bizapps-formbuilders@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-actions@4.1.0
  - @memberjunction/data-context-server@4.1.0
  - @memberjunction/templates@4.1.0
  - @memberjunction/storage@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/notifications@4.1.0
  - @memberjunction/communication-ms-graph@4.1.0
  - @memberjunction/external-change-detection@4.1.0
  - @memberjunction/scheduling-engine@4.1.0
  - @memberjunction/ai-agent-manager-actions@4.1.0
  - @memberjunction/ai-agent-manager@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/aiengine@4.1.0
  - @memberjunction/ai-mcp-client@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/ai-vectors-pinecone@4.1.0
  - @memberjunction/api-keys@4.1.0
  - @memberjunction/actions-apollo@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions-bizapps-accounting@4.1.0
  - @memberjunction/actions-bizapps-crm@4.1.0
  - @memberjunction/actions-bizapps-lms@4.1.0
  - @memberjunction/actions-bizapps-social@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/entity-communications-base@4.1.0
  - @memberjunction/entity-communications-server@4.1.0
  - @memberjunction/communication-sendgrid@4.1.0
  - @memberjunction/component-registry-client-sdk@4.1.0
  - @memberjunction/doc-utils@4.1.0
  - @memberjunction/encryption@4.1.0
  - @memberjunction/graphql-dataprovider@4.1.0
  - @memberjunction/interactive-component-types@4.1.0
  - @memberjunction/data-context@4.1.0
  - @memberjunction/queue@4.1.0
  - @memberjunction/scheduling-actions@4.1.0
  - @memberjunction/scheduling-engine-base@4.1.0
  - @memberjunction/skip-types@4.1.0
  - @memberjunction/testing-engine@4.1.0
  - @memberjunction/testing-engine-base@4.1.0
  - @memberjunction/version-history@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/config@4.1.0
  - @memberjunction/global@4.1.0
  - @memberjunction/scheduling-base-types@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 7aa23e7: 4.0
- 5f6306c: 4.0

### Minor Changes

- 65b4274: migration
- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [391393f]
- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [58ec618]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/communication-ms-graph@4.0.0
  - @memberjunction/aiengine@4.0.0
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/graphql-dataprovider@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/version-history@4.0.0
  - @memberjunction/ai-agent-manager-actions@4.0.0
  - @memberjunction/ai-agent-manager@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-mcp-client@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/ai-vectors-pinecone@4.0.0
  - @memberjunction/api-keys@4.0.0
  - @memberjunction/actions-apollo@4.0.0
  - @memberjunction/actions-bizapps-accounting@4.0.0
  - @memberjunction/actions-bizapps-crm@4.0.0
  - @memberjunction/actions-bizapps-formbuilders@4.0.0
  - @memberjunction/actions-bizapps-lms@4.0.0
  - @memberjunction/actions-bizapps-social@4.0.0
  - @memberjunction/core-actions@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/entity-communications-server@4.0.0
  - @memberjunction/notifications@4.0.0
  - @memberjunction/communication-sendgrid@4.0.0
  - @memberjunction/component-registry-client-sdk@4.0.0
  - @memberjunction/config@4.0.0
  - @memberjunction/doc-utils@4.0.0
  - @memberjunction/encryption@4.0.0
  - @memberjunction/external-change-detection@4.0.0
  - @memberjunction/interactive-component-types@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/data-context@4.0.0
  - @memberjunction/data-context-server@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/queue@4.0.0
  - @memberjunction/storage@4.0.0
  - @memberjunction/scheduling-actions@4.0.0
  - @memberjunction/scheduling-engine-base@4.0.0
  - @memberjunction/scheduling-base-types@4.0.0
  - @memberjunction/scheduling-engine@4.0.0
  - @memberjunction/skip-types@4.0.0
  - @memberjunction/templates@4.0.0
  - @memberjunction/testing-engine@4.0.0

## 3.4.0

### Minor Changes

- ef7acd8: migration

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- e552e5f: no migration
- Updated dependencies [d596467]
- Updated dependencies [cf1df5b]
- Updated dependencies [fca3ce4]
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-provider-bundle@3.4.0
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/ai-mcp-client@3.4.0
  - @memberjunction/core-actions@3.4.0
  - @memberjunction/storage@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/config@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/communication-ms-graph@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/queue@3.4.0
  - @memberjunction/templates@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/testing-engine@3.4.0
  - @memberjunction/aiengine@3.4.0
  - @memberjunction/notifications@3.4.0
  - @memberjunction/external-change-detection@3.4.0
  - @memberjunction/scheduling-engine@3.4.0
  - @memberjunction/ai-agent-manager-actions@3.4.0
  - @memberjunction/ai-agent-manager@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/api-keys@3.4.0
  - @memberjunction/actions-apollo@3.4.0
  - @memberjunction/actions-bizapps-accounting@3.4.0
  - @memberjunction/actions-bizapps-crm@3.4.0
  - @memberjunction/actions-bizapps-formbuilders@3.4.0
  - @memberjunction/actions-bizapps-lms@3.4.0
  - @memberjunction/actions-bizapps-social@3.4.0
  - @memberjunction/entity-communications-server@3.4.0
  - @memberjunction/communication-sendgrid@3.4.0
  - @memberjunction/doc-utils@3.4.0
  - @memberjunction/encryption@3.4.0
  - @memberjunction/graphql-dataprovider@3.4.0
  - @memberjunction/data-context@3.4.0
  - @memberjunction/scheduling-actions@3.4.0
  - @memberjunction/scheduling-engine-base@3.4.0
  - @memberjunction/ai-vectors-pinecone@3.4.0
  - @memberjunction/component-registry-client-sdk@3.4.0
  - @memberjunction/interactive-component-types@3.4.0
  - @memberjunction/data-context-server@3.4.0
  - @memberjunction/skip-types@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/global@3.4.0
  - @memberjunction/scheduling-base-types@3.4.0

## 3.3.0

### Minor Changes

- 6ccd9d0: migration from metadata sync so marking this as minor
- 3f17579: migration

### Patch Changes

- ad32a98: no migratin
- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
- Updated dependencies [da33601]
- Updated dependencies [d844955]
- Updated dependencies [3f17579]
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/encryption@3.3.0
  - @memberjunction/core-actions@3.3.0
  - @memberjunction/doc-utils@3.3.0
  - @memberjunction/api-keys@3.3.0
  - @memberjunction/ai-agent-manager@3.3.0
  - @memberjunction/scheduling-engine@3.3.0
  - @memberjunction/testing-engine@3.3.0
  - @memberjunction/ai-agent-manager-actions@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/aiengine@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/actions-apollo@3.3.0
  - @memberjunction/actions-bizapps-accounting@3.3.0
  - @memberjunction/actions-bizapps-crm@3.3.0
  - @memberjunction/actions-bizapps-formbuilders@3.3.0
  - @memberjunction/actions-bizapps-lms@3.3.0
  - @memberjunction/actions-bizapps-social@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/entity-communications-server@3.3.0
  - @memberjunction/notifications@3.3.0
  - @memberjunction/communication-ms-graph@3.3.0
  - @memberjunction/communication-sendgrid@3.3.0
  - @memberjunction/external-change-detection@3.3.0
  - @memberjunction/graphql-dataprovider@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/data-context@3.3.0
  - @memberjunction/queue@3.3.0
  - @memberjunction/storage@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/scheduling-actions@3.3.0
  - @memberjunction/scheduling-engine-base@3.3.0
  - @memberjunction/templates@3.3.0
  - @memberjunction/skip-types@3.3.0
  - @memberjunction/ai-vectors-pinecone@3.3.0
  - @memberjunction/ai-provider-bundle@3.3.0
  - @memberjunction/data-context-server@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/component-registry-client-sdk@3.3.0
  - @memberjunction/config@3.3.0
  - @memberjunction/interactive-component-types@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0
  - @memberjunction/scheduling-base-types@3.3.0

## 3.2.0

### Minor Changes

- 582ca0c: Added unified notification system with email/SMS delivery, user notification preferences, and agent completion notifications

### Patch Changes

- cbd2714: Improve error handling and stability across Skip integration, component artifacts, and metadata sync
- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [cbd2714]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/core-actions@3.2.0
  - @memberjunction/graphql-dataprovider@3.2.0
  - @memberjunction/storage@3.2.0
  - @memberjunction/interactive-component-types@3.2.0
  - @memberjunction/skip-types@3.2.0
  - @memberjunction/notifications@3.2.0
  - @memberjunction/ai-agent-manager-actions@3.2.0
  - @memberjunction/ai-agent-manager@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/aiengine@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/actions-apollo@3.2.0
  - @memberjunction/actions-bizapps-accounting@3.2.0
  - @memberjunction/actions-bizapps-crm@3.2.0
  - @memberjunction/actions-bizapps-formbuilders@3.2.0
  - @memberjunction/actions-bizapps-lms@3.2.0
  - @memberjunction/actions-bizapps-social@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/entity-communications-server@3.2.0
  - @memberjunction/communication-ms-graph@3.2.0
  - @memberjunction/communication-sendgrid@3.2.0
  - @memberjunction/doc-utils@3.2.0
  - @memberjunction/encryption@3.2.0
  - @memberjunction/external-change-detection@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/data-context@3.2.0
  - @memberjunction/queue@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/scheduling-actions@3.2.0
  - @memberjunction/scheduling-engine-base@3.2.0
  - @memberjunction/scheduling-engine@3.2.0
  - @memberjunction/templates@3.2.0
  - @memberjunction/testing-engine@3.2.0
  - @memberjunction/ai-provider-bundle@3.2.0
  - @memberjunction/component-registry-client-sdk@3.2.0
  - @memberjunction/ai-vectors-pinecone@3.2.0
  - @memberjunction/data-context-server@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/config@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0
  - @memberjunction/scheduling-base-types@3.2.0

## 3.1.1

### Patch Changes

- 8c0b624: no migration
- Updated dependencies [8c0b624]
  - @memberjunction/graphql-dataprovider@3.1.1
  - @memberjunction/ai-agent-manager-actions@3.1.1
  - @memberjunction/ai-agent-manager@3.1.1
  - @memberjunction/ai-agents@3.1.1
  - @memberjunction/ai@3.1.1
  - @memberjunction/ai-core-plus@3.1.1
  - @memberjunction/aiengine@3.1.1
  - @memberjunction/ai-prompts@3.1.1
  - @memberjunction/ai-provider-bundle@3.1.1
  - @memberjunction/ai-vectors-pinecone@3.1.1
  - @memberjunction/actions-apollo@3.1.1
  - @memberjunction/actions-bizapps-accounting@3.1.1
  - @memberjunction/actions-bizapps-crm@3.1.1
  - @memberjunction/actions-bizapps-formbuilders@3.1.1
  - @memberjunction/actions-bizapps-lms@3.1.1
  - @memberjunction/actions-bizapps-social@3.1.1
  - @memberjunction/core-actions@3.1.1
  - @memberjunction/actions@3.1.1
  - @memberjunction/entity-communications-server@3.1.1
  - @memberjunction/communication-ms-graph@3.1.1
  - @memberjunction/communication-sendgrid@3.1.1
  - @memberjunction/component-registry-client-sdk@3.1.1
  - @memberjunction/config@3.1.1
  - @memberjunction/doc-utils@3.1.1
  - @memberjunction/encryption@3.1.1
  - @memberjunction/external-change-detection@3.1.1
  - @memberjunction/interactive-component-types@3.1.1
  - @memberjunction/core@3.1.1
  - @memberjunction/core-entities@3.1.1
  - @memberjunction/core-entities-server@3.1.1
  - @memberjunction/data-context@3.1.1
  - @memberjunction/data-context-server@3.1.1
  - @memberjunction/global@3.1.1
  - @memberjunction/queue@3.1.1
  - @memberjunction/storage@3.1.1
  - @memberjunction/sqlserver-dataprovider@3.1.1
  - @memberjunction/scheduling-actions@3.1.1
  - @memberjunction/scheduling-engine-base@3.1.1
  - @memberjunction/scheduling-base-types@3.1.1
  - @memberjunction/scheduling-engine@3.1.1
  - @memberjunction/skip-types@3.1.1
  - @memberjunction/templates@3.1.1
  - @memberjunction/testing-engine@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/config@3.0.0
  - @memberjunction/ai-agent-manager-actions@3.0.0
  - @memberjunction/ai-agent-manager@3.0.0
  - @memberjunction/ai-agents@3.0.0
  - @memberjunction/ai@3.0.0
  - @memberjunction/ai-core-plus@3.0.0
  - @memberjunction/aiengine@3.0.0
  - @memberjunction/ai-prompts@3.0.0
  - @memberjunction/ai-provider-bundle@3.0.0
  - @memberjunction/ai-vectors-pinecone@3.0.0
  - @memberjunction/actions-apollo@3.0.0
  - @memberjunction/actions-bizapps-accounting@3.0.0
  - @memberjunction/actions-bizapps-crm@3.0.0
  - @memberjunction/actions-bizapps-formbuilders@3.0.0
  - @memberjunction/actions-bizapps-lms@3.0.0
  - @memberjunction/actions-bizapps-social@3.0.0
  - @memberjunction/core-actions@3.0.0
  - @memberjunction/actions@3.0.0
  - @memberjunction/entity-communications-server@3.0.0
  - @memberjunction/communication-ms-graph@3.0.0
  - @memberjunction/communication-sendgrid@3.0.0
  - @memberjunction/component-registry-client-sdk@3.0.0
  - @memberjunction/doc-utils@3.0.0
  - @memberjunction/encryption@3.0.0
  - @memberjunction/external-change-detection@3.0.0
  - @memberjunction/graphql-dataprovider@3.0.0
  - @memberjunction/interactive-component-types@3.0.0
  - @memberjunction/core@3.0.0
  - @memberjunction/core-entities@3.0.0
  - @memberjunction/core-entities-server@3.0.0
  - @memberjunction/data-context@3.0.0
  - @memberjunction/data-context-server@3.0.0
  - @memberjunction/global@3.0.0
  - @memberjunction/queue@3.0.0
  - @memberjunction/storage@3.0.0
  - @memberjunction/sqlserver-dataprovider@3.0.0
  - @memberjunction/scheduling-actions@3.0.0
  - @memberjunction/scheduling-engine-base@3.0.0
  - @memberjunction/scheduling-base-types@3.0.0
  - @memberjunction/scheduling-engine@3.0.0
  - @memberjunction/skip-types@3.0.0
  - @memberjunction/templates@3.0.0
  - @memberjunction/testing-engine@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agent-manager-actions@2.133.0
  - @memberjunction/ai-agent-manager@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/aiengine@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/ai-vectors-pinecone@2.133.0
  - @memberjunction/actions-apollo@2.133.0
  - @memberjunction/actions-bizapps-accounting@2.133.0
  - @memberjunction/actions-bizapps-crm@2.133.0
  - @memberjunction/actions-bizapps-formbuilders@2.133.0
  - @memberjunction/actions-bizapps-lms@2.133.0
  - @memberjunction/actions-bizapps-social@2.133.0
  - @memberjunction/core-actions@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/entity-communications-server@2.133.0
  - @memberjunction/communication-ms-graph@2.133.0
  - @memberjunction/communication-sendgrid@2.133.0
  - @memberjunction/component-registry-client-sdk@2.133.0
  - @memberjunction/doc-utils@2.133.0
  - @memberjunction/encryption@2.133.0
  - @memberjunction/external-change-detection@2.133.0
  - @memberjunction/graphql-dataprovider@2.133.0
  - @memberjunction/interactive-component-types@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/data-context@2.133.0
  - @memberjunction/data-context-server@2.133.0
  - @memberjunction/queue@2.133.0
  - @memberjunction/storage@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/scheduling-actions@2.133.0
  - @memberjunction/scheduling-engine-base@2.133.0
  - @memberjunction/scheduling-engine@2.133.0
  - @memberjunction/skip-types@2.133.0
  - @memberjunction/templates@2.133.0
  - @memberjunction/testing-engine@2.133.0
  - @memberjunction/ai-provider-bundle@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/global@2.133.0
  - @memberjunction/scheduling-base-types@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agent-manager-actions@2.132.0
  - @memberjunction/ai-agent-manager@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/aiengine@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/ai-vectors-pinecone@2.132.0
  - @memberjunction/actions-apollo@2.132.0
  - @memberjunction/actions-bizapps-accounting@2.132.0
  - @memberjunction/actions-bizapps-crm@2.132.0
  - @memberjunction/actions-bizapps-formbuilders@2.132.0
  - @memberjunction/actions-bizapps-lms@2.132.0
  - @memberjunction/actions-bizapps-social@2.132.0
  - @memberjunction/core-actions@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/entity-communications-server@2.132.0
  - @memberjunction/communication-ms-graph@2.132.0
  - @memberjunction/communication-sendgrid@2.132.0
  - @memberjunction/component-registry-client-sdk@2.132.0
  - @memberjunction/doc-utils@2.132.0
  - @memberjunction/encryption@2.132.0
  - @memberjunction/external-change-detection@2.132.0
  - @memberjunction/graphql-dataprovider@2.132.0
  - @memberjunction/interactive-component-types@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/data-context@2.132.0
  - @memberjunction/data-context-server@2.132.0
  - @memberjunction/queue@2.132.0
  - @memberjunction/storage@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/scheduling-actions@2.132.0
  - @memberjunction/scheduling-engine-base@2.132.0
  - @memberjunction/scheduling-engine@2.132.0
  - @memberjunction/skip-types@2.132.0
  - @memberjunction/templates@2.132.0
  - @memberjunction/testing-engine@2.132.0
  - @memberjunction/ai-provider-bundle@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/global@2.132.0
  - @memberjunction/scheduling-base-types@2.132.0

## 2.131.0

### Patch Changes

- 3604aa1: Fix Conversations Performance: Replace Timer Polling with PubSub + Fix Race Conditions
- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-agent-manager-actions@2.131.0
  - @memberjunction/ai-agent-manager@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/aiengine@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/ai-vectors-pinecone@2.131.0
  - @memberjunction/actions-apollo@2.131.0
  - @memberjunction/actions-bizapps-accounting@2.131.0
  - @memberjunction/actions-bizapps-crm@2.131.0
  - @memberjunction/actions-bizapps-formbuilders@2.131.0
  - @memberjunction/actions-bizapps-lms@2.131.0
  - @memberjunction/actions-bizapps-social@2.131.0
  - @memberjunction/core-actions@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/entity-communications-server@2.131.0
  - @memberjunction/communication-ms-graph@2.131.0
  - @memberjunction/communication-sendgrid@2.131.0
  - @memberjunction/component-registry-client-sdk@2.131.0
  - @memberjunction/doc-utils@2.131.0
  - @memberjunction/encryption@2.131.0
  - @memberjunction/external-change-detection@2.131.0
  - @memberjunction/graphql-dataprovider@2.131.0
  - @memberjunction/interactive-component-types@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/data-context@2.131.0
  - @memberjunction/data-context-server@2.131.0
  - @memberjunction/queue@2.131.0
  - @memberjunction/storage@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/scheduling-actions@2.131.0
  - @memberjunction/scheduling-engine-base@2.131.0
  - @memberjunction/scheduling-engine@2.131.0
  - @memberjunction/skip-types@2.131.0
  - @memberjunction/templates@2.131.0
  - @memberjunction/testing-engine@2.131.0
  - @memberjunction/ai-provider-bundle@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/global@2.131.0
  - @memberjunction/scheduling-base-types@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@2.130.1
- @memberjunction/ai-agent-manager@2.130.1
- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/aiengine@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-provider-bundle@2.130.1
- @memberjunction/ai-vectors-pinecone@2.130.1
- @memberjunction/actions-apollo@2.130.1
- @memberjunction/actions-bizapps-accounting@2.130.1
- @memberjunction/actions-bizapps-crm@2.130.1
- @memberjunction/actions-bizapps-formbuilders@2.130.1
- @memberjunction/actions-bizapps-lms@2.130.1
- @memberjunction/actions-bizapps-social@2.130.1
- @memberjunction/core-actions@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/entity-communications-server@2.130.1
- @memberjunction/communication-ms-graph@2.130.1
- @memberjunction/communication-sendgrid@2.130.1
- @memberjunction/component-registry-client-sdk@2.130.1
- @memberjunction/doc-utils@2.130.1
- @memberjunction/encryption@2.130.1
- @memberjunction/external-change-detection@2.130.1
- @memberjunction/graphql-dataprovider@2.130.1
- @memberjunction/interactive-component-types@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/data-context@2.130.1
- @memberjunction/data-context-server@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/queue@2.130.1
- @memberjunction/storage@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1
- @memberjunction/scheduling-actions@2.130.1
- @memberjunction/scheduling-engine-base@2.130.1
- @memberjunction/scheduling-base-types@2.130.1
- @memberjunction/scheduling-engine@2.130.1
- @memberjunction/skip-types@2.130.1
- @memberjunction/templates@2.130.1
- @memberjunction/testing-engine@2.130.1

## 2.130.0

### Minor Changes

- 83ae347: migrations

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/aiengine@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-provider-bundle@2.130.0
  - @memberjunction/graphql-dataprovider@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/ai-agent-manager@2.130.0
  - @memberjunction/core-actions@2.130.0
  - @memberjunction/scheduling-engine@2.130.0
  - @memberjunction/testing-engine@2.130.0
  - @memberjunction/ai-agent-manager-actions@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/communication-ms-graph@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/queue@2.130.0
  - @memberjunction/templates@2.130.0
  - @memberjunction/skip-types@2.130.0
  - @memberjunction/ai-vectors-pinecone@2.130.0
  - @memberjunction/external-change-detection@2.130.0
  - @memberjunction/actions-apollo@2.130.0
  - @memberjunction/actions-bizapps-accounting@2.130.0
  - @memberjunction/actions-bizapps-crm@2.130.0
  - @memberjunction/actions-bizapps-formbuilders@2.130.0
  - @memberjunction/actions-bizapps-lms@2.130.0
  - @memberjunction/actions-bizapps-social@2.130.0
  - @memberjunction/entity-communications-server@2.130.0
  - @memberjunction/communication-sendgrid@2.130.0
  - @memberjunction/component-registry-client-sdk@2.130.0
  - @memberjunction/doc-utils@2.130.0
  - @memberjunction/encryption@2.130.0
  - @memberjunction/interactive-component-types@2.130.0
  - @memberjunction/data-context@2.130.0
  - @memberjunction/data-context-server@2.130.0
  - @memberjunction/storage@2.130.0
  - @memberjunction/scheduling-actions@2.130.0
  - @memberjunction/scheduling-engine-base@2.130.0
  - @memberjunction/global@2.130.0
  - @memberjunction/scheduling-base-types@2.130.0

## 2.129.0

### Minor Changes

- fbae243: migration
- c7e38aa: migration

### Patch Changes

- 7a39231: Add Vertex AI provider with Google GenAI SDK integration, resolve database connection timeout, and improve conversation UI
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
  - @memberjunction/encryption@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-agents@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/graphql-dataprovider@2.129.0
  - @memberjunction/aiengine@2.129.0
  - @memberjunction/ai-provider-bundle@2.129.0
  - @memberjunction/ai-vectors-pinecone@2.129.0
  - @memberjunction/core-actions@2.129.0
  - @memberjunction/entity-communications-server@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/ai-agent-manager-actions@2.129.0
  - @memberjunction/ai-agent-manager@2.129.0
  - @memberjunction/actions-apollo@2.129.0
  - @memberjunction/actions-bizapps-accounting@2.129.0
  - @memberjunction/actions-bizapps-crm@2.129.0
  - @memberjunction/actions-bizapps-formbuilders@2.129.0
  - @memberjunction/actions-bizapps-lms@2.129.0
  - @memberjunction/actions-bizapps-social@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/communication-ms-graph@2.129.0
  - @memberjunction/communication-sendgrid@2.129.0
  - @memberjunction/component-registry-client-sdk@2.129.0
  - @memberjunction/doc-utils@2.129.0
  - @memberjunction/external-change-detection@2.129.0
  - @memberjunction/interactive-component-types@2.129.0
  - @memberjunction/data-context@2.129.0
  - @memberjunction/data-context-server@2.129.0
  - @memberjunction/queue@2.129.0
  - @memberjunction/storage@2.129.0
  - @memberjunction/scheduling-actions@2.129.0
  - @memberjunction/scheduling-engine-base@2.129.0
  - @memberjunction/scheduling-engine@2.129.0
  - @memberjunction/skip-types@2.129.0
  - @memberjunction/templates@2.129.0
  - @memberjunction/testing-engine@2.129.0
  - @memberjunction/ai@2.129.0
  - @memberjunction/scheduling-base-types@2.129.0

## 2.128.0

### Patch Changes

- f407abe: Add EffortLevel support to AIPromptModel with priority hierarchy and fix GPT 5.2 naming convention to align with standards
- Updated dependencies [f407abe]
- Updated dependencies [5f70858]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-provider-bundle@2.128.0
  - @memberjunction/ai-agent-manager-actions@2.128.0
  - @memberjunction/ai-agent-manager@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/aiengine@2.128.0
  - @memberjunction/ai-vectors-pinecone@2.128.0
  - @memberjunction/actions-apollo@2.128.0
  - @memberjunction/actions-bizapps-accounting@2.128.0
  - @memberjunction/actions-bizapps-crm@2.128.0
  - @memberjunction/actions-bizapps-formbuilders@2.128.0
  - @memberjunction/actions-bizapps-lms@2.128.0
  - @memberjunction/actions-bizapps-social@2.128.0
  - @memberjunction/core-actions@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/entity-communications-server@2.128.0
  - @memberjunction/communication-ms-graph@2.128.0
  - @memberjunction/communication-sendgrid@2.128.0
  - @memberjunction/component-registry-client-sdk@2.128.0
  - @memberjunction/doc-utils@2.128.0
  - @memberjunction/external-change-detection@2.128.0
  - @memberjunction/graphql-dataprovider@2.128.0
  - @memberjunction/interactive-component-types@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/data-context@2.128.0
  - @memberjunction/data-context-server@2.128.0
  - @memberjunction/queue@2.128.0
  - @memberjunction/storage@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/scheduling-actions@2.128.0
  - @memberjunction/scheduling-engine-base@2.128.0
  - @memberjunction/scheduling-engine@2.128.0
  - @memberjunction/skip-types@2.128.0
  - @memberjunction/templates@2.128.0
  - @memberjunction/testing-engine@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/global@2.128.0
  - @memberjunction/scheduling-base-types@2.128.0

## 2.127.0

### Minor Changes

- 65318c4: migration

### Patch Changes

- Updated dependencies [65318c4]
- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/interactive-component-types@2.127.0
  - @memberjunction/skip-types@2.127.0
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/component-registry-client-sdk@2.127.0
  - @memberjunction/graphql-dataprovider@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/ai-agent-manager@2.127.0
  - @memberjunction/core-actions@2.127.0
  - @memberjunction/scheduling-engine@2.127.0
  - @memberjunction/testing-engine@2.127.0
  - @memberjunction/aiengine@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/ai-agent-manager-actions@2.127.0
  - @memberjunction/ai-vectors-pinecone@2.127.0
  - @memberjunction/actions-apollo@2.127.0
  - @memberjunction/actions-bizapps-accounting@2.127.0
  - @memberjunction/actions-bizapps-crm@2.127.0
  - @memberjunction/actions-bizapps-formbuilders@2.127.0
  - @memberjunction/actions-bizapps-lms@2.127.0
  - @memberjunction/actions-bizapps-social@2.127.0
  - @memberjunction/entity-communications-server@2.127.0
  - @memberjunction/communication-ms-graph@2.127.0
  - @memberjunction/communication-sendgrid@2.127.0
  - @memberjunction/doc-utils@2.127.0
  - @memberjunction/external-change-detection@2.127.0
  - @memberjunction/data-context@2.127.0
  - @memberjunction/data-context-server@2.127.0
  - @memberjunction/queue@2.127.0
  - @memberjunction/storage@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/scheduling-actions@2.127.0
  - @memberjunction/scheduling-engine-base@2.127.0
  - @memberjunction/templates@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/scheduling-base-types@2.127.0
  - @memberjunction/ai-provider-bundle@2.127.0

## 2.126.1

### Patch Changes

- Updated dependencies [d6ae2a0]
  - @memberjunction/graphql-dataprovider@2.126.1
  - @memberjunction/ai-agent-manager-actions@2.126.1
  - @memberjunction/ai-agent-manager@2.126.1
  - @memberjunction/ai-agents@2.126.1
  - @memberjunction/ai@2.126.1
  - @memberjunction/ai-core-plus@2.126.1
  - @memberjunction/aiengine@2.126.1
  - @memberjunction/ai-prompts@2.126.1
  - @memberjunction/ai-provider-bundle@2.126.1
  - @memberjunction/ai-vectors-pinecone@2.126.1
  - @memberjunction/actions-apollo@2.126.1
  - @memberjunction/actions-bizapps-accounting@2.126.1
  - @memberjunction/actions-bizapps-crm@2.126.1
  - @memberjunction/actions-bizapps-formbuilders@2.126.1
  - @memberjunction/actions-bizapps-lms@2.126.1
  - @memberjunction/actions-bizapps-social@2.126.1
  - @memberjunction/core-actions@2.126.1
  - @memberjunction/actions@2.126.1
  - @memberjunction/entity-communications-server@2.126.1
  - @memberjunction/communication-ms-graph@2.126.1
  - @memberjunction/communication-sendgrid@2.126.1
  - @memberjunction/component-registry-client-sdk@2.126.1
  - @memberjunction/doc-utils@2.126.1
  - @memberjunction/external-change-detection@2.126.1
  - @memberjunction/interactive-component-types@2.126.1
  - @memberjunction/core@2.126.1
  - @memberjunction/core-entities@2.126.1
  - @memberjunction/core-entities-server@2.126.1
  - @memberjunction/data-context@2.126.1
  - @memberjunction/data-context-server@2.126.1
  - @memberjunction/global@2.126.1
  - @memberjunction/queue@2.126.1
  - @memberjunction/storage@2.126.1
  - @memberjunction/sqlserver-dataprovider@2.126.1
  - @memberjunction/scheduling-actions@2.126.1
  - @memberjunction/scheduling-engine-base@2.126.1
  - @memberjunction/scheduling-base-types@2.126.1
  - @memberjunction/scheduling-engine@2.126.1
  - @memberjunction/skip-types@2.126.1
  - @memberjunction/templates@2.126.1
  - @memberjunction/testing-engine@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [389183e]
- Updated dependencies [4d1d468]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/skip-types@2.126.0
  - @memberjunction/communication-ms-graph@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/ai-agent-manager@2.126.0
  - @memberjunction/core-actions@2.126.0
  - @memberjunction/scheduling-engine@2.126.0
  - @memberjunction/testing-engine@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/entity-communications-server@2.126.0
  - @memberjunction/communication-sendgrid@2.126.0
  - @memberjunction/ai-agent-manager-actions@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/aiengine@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/ai-vectors-pinecone@2.126.0
  - @memberjunction/actions-apollo@2.126.0
  - @memberjunction/actions-bizapps-accounting@2.126.0
  - @memberjunction/actions-bizapps-crm@2.126.0
  - @memberjunction/actions-bizapps-formbuilders@2.126.0
  - @memberjunction/actions-bizapps-lms@2.126.0
  - @memberjunction/actions-bizapps-social@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/component-registry-client-sdk@2.126.0
  - @memberjunction/doc-utils@2.126.0
  - @memberjunction/external-change-detection@2.126.0
  - @memberjunction/graphql-dataprovider@2.126.0
  - @memberjunction/interactive-component-types@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/data-context@2.126.0
  - @memberjunction/data-context-server@2.126.0
  - @memberjunction/queue@2.126.0
  - @memberjunction/storage@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/scheduling-actions@2.126.0
  - @memberjunction/scheduling-engine-base@2.126.0
  - @memberjunction/templates@2.126.0
  - @memberjunction/ai-provider-bundle@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/global@2.126.0
  - @memberjunction/scheduling-base-types@2.126.0

## 2.125.0

### Patch Changes

- c0bbbf7: Add logging to skip-sdk when refreshing entities
- e0f53ef: Fix duplicate CloudEvent emissions for entity saves
- Updated dependencies [1115143]
- Updated dependencies [e1569fc]
- Updated dependencies [bd4aa3d]
- Updated dependencies [a692034]
  - @memberjunction/interactive-component-types@2.125.0
  - @memberjunction/communication-ms-graph@2.125.0
  - @memberjunction/communication-sendgrid@2.125.0
  - @memberjunction/core@2.125.0
  - @memberjunction/component-registry-client-sdk@2.125.0
  - @memberjunction/graphql-dataprovider@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/skip-types@2.125.0
  - @memberjunction/core-actions@2.125.0
  - @memberjunction/entity-communications-server@2.125.0
  - @memberjunction/ai-agent-manager-actions@2.125.0
  - @memberjunction/ai-agent-manager@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/aiengine@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/ai-vectors-pinecone@2.125.0
  - @memberjunction/actions-apollo@2.125.0
  - @memberjunction/actions-bizapps-accounting@2.125.0
  - @memberjunction/actions-bizapps-crm@2.125.0
  - @memberjunction/actions-bizapps-formbuilders@2.125.0
  - @memberjunction/actions-bizapps-lms@2.125.0
  - @memberjunction/actions-bizapps-social@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/doc-utils@2.125.0
  - @memberjunction/external-change-detection@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/data-context@2.125.0
  - @memberjunction/data-context-server@2.125.0
  - @memberjunction/queue@2.125.0
  - @memberjunction/storage@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/scheduling-actions@2.125.0
  - @memberjunction/scheduling-engine-base@2.125.0
  - @memberjunction/scheduling-engine@2.125.0
  - @memberjunction/templates@2.125.0
  - @memberjunction/testing-engine@2.125.0
  - @memberjunction/ai-provider-bundle@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/global@2.125.0
  - @memberjunction/scheduling-base-types@2.125.0

## 2.124.0

### Patch Changes

- 0ff58fa: Fix AskSkipResolver issue with Entities cache
- 9dcbcdc: Add logging to AskSkipResolver
- Updated dependencies [75058a9]
- Updated dependencies [1fe9db4]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/communication-ms-graph@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/ai-agent-manager-actions@2.124.0
  - @memberjunction/ai-agent-manager@2.124.0
  - @memberjunction/aiengine@2.124.0
  - @memberjunction/ai-vectors-pinecone@2.124.0
  - @memberjunction/actions-apollo@2.124.0
  - @memberjunction/actions-bizapps-accounting@2.124.0
  - @memberjunction/actions-bizapps-crm@2.124.0
  - @memberjunction/actions-bizapps-formbuilders@2.124.0
  - @memberjunction/actions-bizapps-lms@2.124.0
  - @memberjunction/actions-bizapps-social@2.124.0
  - @memberjunction/core-actions@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/entity-communications-server@2.124.0
  - @memberjunction/communication-sendgrid@2.124.0
  - @memberjunction/component-registry-client-sdk@2.124.0
  - @memberjunction/doc-utils@2.124.0
  - @memberjunction/external-change-detection@2.124.0
  - @memberjunction/graphql-dataprovider@2.124.0
  - @memberjunction/interactive-component-types@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/data-context@2.124.0
  - @memberjunction/data-context-server@2.124.0
  - @memberjunction/queue@2.124.0
  - @memberjunction/storage@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/scheduling-actions@2.124.0
  - @memberjunction/scheduling-engine-base@2.124.0
  - @memberjunction/scheduling-engine@2.124.0
  - @memberjunction/skip-types@2.124.0
  - @memberjunction/templates@2.124.0
  - @memberjunction/testing-engine@2.124.0
  - @memberjunction/ai-provider-bundle@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/global@2.124.0
  - @memberjunction/scheduling-base-types@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@2.123.1
- @memberjunction/ai-agent-manager@2.123.1
- @memberjunction/ai-agents@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/aiengine@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-provider-bundle@2.123.1
- @memberjunction/ai-vectors-pinecone@2.123.1
- @memberjunction/actions-apollo@2.123.1
- @memberjunction/actions-bizapps-accounting@2.123.1
- @memberjunction/actions-bizapps-crm@2.123.1
- @memberjunction/actions-bizapps-formbuilders@2.123.1
- @memberjunction/actions-bizapps-lms@2.123.1
- @memberjunction/actions-bizapps-social@2.123.1
- @memberjunction/core-actions@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/entity-communications-server@2.123.1
- @memberjunction/communication-ms-graph@2.123.1
- @memberjunction/communication-sendgrid@2.123.1
- @memberjunction/component-registry-client-sdk@2.123.1
- @memberjunction/doc-utils@2.123.1
- @memberjunction/external-change-detection@2.123.1
- @memberjunction/graphql-dataprovider@2.123.1
- @memberjunction/interactive-component-types@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/data-context@2.123.1
- @memberjunction/data-context-server@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/queue@2.123.1
- @memberjunction/storage@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1
- @memberjunction/scheduling-actions@2.123.1
- @memberjunction/scheduling-engine-base@2.123.1
- @memberjunction/scheduling-base-types@2.123.1
- @memberjunction/scheduling-engine@2.123.1
- @memberjunction/skip-types@2.123.1
- @memberjunction/templates@2.123.1
- @memberjunction/testing-engine@2.123.1

## 2.123.0

### Patch Changes

- 52cf482: Fix conversation state reference after service refactor, improve component linter test structure, and fix chart ordering
- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/ai-agent-manager@2.123.0
  - @memberjunction/core-actions@2.123.0
  - @memberjunction/scheduling-engine@2.123.0
  - @memberjunction/testing-engine@2.123.0
  - @memberjunction/aiengine@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/graphql-dataprovider@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/ai-agent-manager-actions@2.123.0
  - @memberjunction/ai-vectors-pinecone@2.123.0
  - @memberjunction/communication-ms-graph@2.123.0
  - @memberjunction/queue@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/templates@2.123.0
  - @memberjunction/actions-apollo@2.123.0
  - @memberjunction/actions-bizapps-accounting@2.123.0
  - @memberjunction/actions-bizapps-crm@2.123.0
  - @memberjunction/actions-bizapps-formbuilders@2.123.0
  - @memberjunction/actions-bizapps-lms@2.123.0
  - @memberjunction/actions-bizapps-social@2.123.0
  - @memberjunction/scheduling-actions@2.123.0
  - @memberjunction/ai-provider-bundle@2.123.0
  - @memberjunction/external-change-detection@2.123.0
  - @memberjunction/entity-communications-server@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/communication-sendgrid@2.123.0
  - @memberjunction/component-registry-client-sdk@2.123.0
  - @memberjunction/doc-utils@2.123.0
  - @memberjunction/interactive-component-types@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/data-context@2.123.0
  - @memberjunction/data-context-server@2.123.0
  - @memberjunction/global@2.123.0
  - @memberjunction/storage@2.123.0
  - @memberjunction/scheduling-engine-base@2.123.0
  - @memberjunction/scheduling-base-types@2.123.0
  - @memberjunction/skip-types@2.123.0

## 2.122.2

### Patch Changes

- 3d763e9: Fix MJExplorer UI rendering issues including conversation messages not displaying, collections page showing duplicate items on reload, dialog containers for deletions, loading spinner flashes during navigation, and improve JWT token handling for WebSocket connections
- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [3d763e9]
- Updated dependencies [81f0c44]
  - @memberjunction/graphql-dataprovider@2.122.2
  - @memberjunction/actions-apollo@2.122.2
  - @memberjunction/actions-bizapps-accounting@2.122.2
  - @memberjunction/actions-bizapps-crm@2.122.2
  - @memberjunction/actions-bizapps-formbuilders@2.122.2
  - @memberjunction/ai-agent-manager@2.122.2
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/communication-ms-graph@2.122.2
  - @memberjunction/communication-sendgrid@2.122.2
  - @memberjunction/core-actions@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/entity-communications-server@2.122.2
  - @memberjunction/scheduling-engine@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/testing-engine@2.122.2
  - @memberjunction/ai-agent-manager-actions@2.122.2
  - @memberjunction/ai-provider-bundle@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/aiengine@2.122.2
  - @memberjunction/actions-bizapps-lms@2.122.2
  - @memberjunction/actions-bizapps-social@2.122.2
  - @memberjunction/doc-utils@2.122.2
  - @memberjunction/external-change-detection@2.122.2
  - @memberjunction/data-context@2.122.2
  - @memberjunction/queue@2.122.2
  - @memberjunction/storage@2.122.2
  - @memberjunction/scheduling-actions@2.122.2
  - @memberjunction/scheduling-engine-base@2.122.2
  - @memberjunction/templates@2.122.2
  - @memberjunction/ai-vectors-pinecone@2.122.2
  - @memberjunction/data-context-server@2.122.2
  - @memberjunction/skip-types@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/component-registry-client-sdk@2.122.2
  - @memberjunction/interactive-component-types@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2
  - @memberjunction/scheduling-base-types@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agent-manager-actions@2.122.1
- @memberjunction/ai-agent-manager@2.122.1
- @memberjunction/ai-agents@2.122.1
- @memberjunction/ai@2.122.1
- @memberjunction/ai-core-plus@2.122.1
- @memberjunction/aiengine@2.122.1
- @memberjunction/ai-prompts@2.122.1
- @memberjunction/ai-provider-bundle@2.122.1
- @memberjunction/ai-vectors-pinecone@2.122.1
- @memberjunction/actions-apollo@2.122.1
- @memberjunction/actions-bizapps-accounting@2.122.1
- @memberjunction/actions-bizapps-crm@2.122.1
- @memberjunction/actions-bizapps-formbuilders@2.122.1
- @memberjunction/actions-bizapps-lms@2.122.1
- @memberjunction/actions-bizapps-social@2.122.1
- @memberjunction/core-actions@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/entity-communications-server@2.122.1
- @memberjunction/communication-ms-graph@2.122.1
- @memberjunction/communication-sendgrid@2.122.1
- @memberjunction/component-registry-client-sdk@2.122.1
- @memberjunction/doc-utils@2.122.1
- @memberjunction/external-change-detection@2.122.1
- @memberjunction/graphql-dataprovider@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/data-context@2.122.1
- @memberjunction/data-context-server@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/queue@2.122.1
- @memberjunction/storage@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1
- @memberjunction/scheduling-actions@2.122.1
- @memberjunction/scheduling-engine-base@2.122.1
- @memberjunction/scheduling-base-types@2.122.1
- @memberjunction/scheduling-engine@2.122.1
- @memberjunction/skip-types@2.122.1
- @memberjunction/templates@2.122.1
- @memberjunction/testing-engine@2.122.1

## 2.122.0

### Patch Changes

- 6de83ec: Add component linter enhancements with type inference and control flow analysis, DBAutoDoc query generation features, MCP server diagnostic tools, metadata sync improvements, and enhanced JWKS client with HTTP keep-alive connections and connection pooling to prevent socket hangups
- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/graphql-dataprovider@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/skip-types@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-agent-manager-actions@2.122.0
  - @memberjunction/ai-agent-manager@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/ai-core-plus@2.122.0
  - @memberjunction/aiengine@2.122.0
  - @memberjunction/ai-prompts@2.122.0
  - @memberjunction/ai-vectors-pinecone@2.122.0
  - @memberjunction/actions-apollo@2.122.0
  - @memberjunction/actions-bizapps-accounting@2.122.0
  - @memberjunction/actions-bizapps-crm@2.122.0
  - @memberjunction/actions-bizapps-formbuilders@2.122.0
  - @memberjunction/actions-bizapps-lms@2.122.0
  - @memberjunction/actions-bizapps-social@2.122.0
  - @memberjunction/core-actions@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/entity-communications-server@2.122.0
  - @memberjunction/communication-ms-graph@2.122.0
  - @memberjunction/communication-sendgrid@2.122.0
  - @memberjunction/component-registry-client-sdk@2.122.0
  - @memberjunction/doc-utils@2.122.0
  - @memberjunction/external-change-detection@2.122.0
  - @memberjunction/data-context@2.122.0
  - @memberjunction/data-context-server@2.122.0
  - @memberjunction/queue@2.122.0
  - @memberjunction/storage@2.122.0
  - @memberjunction/scheduling-actions@2.122.0
  - @memberjunction/scheduling-engine-base@2.122.0
  - @memberjunction/scheduling-engine@2.122.0
  - @memberjunction/templates@2.122.0
  - @memberjunction/testing-engine@2.122.0
  - @memberjunction/ai-provider-bundle@2.122.0
  - @memberjunction/ai@2.122.0
  - @memberjunction/global@2.122.0
  - @memberjunction/scheduling-base-types@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/ai@2.121.0
  - @memberjunction/ai-prompts@2.121.0
  - @memberjunction/testing-engine@2.121.0
  - @memberjunction/ai-agent-manager-actions@2.121.0
  - @memberjunction/ai-agent-manager@2.121.0
  - @memberjunction/ai-core-plus@2.121.0
  - @memberjunction/aiengine@2.121.0
  - @memberjunction/ai-vectors-pinecone@2.121.0
  - @memberjunction/actions-apollo@2.121.0
  - @memberjunction/actions-bizapps-accounting@2.121.0
  - @memberjunction/actions-bizapps-crm@2.121.0
  - @memberjunction/actions-bizapps-formbuilders@2.121.0
  - @memberjunction/actions-bizapps-lms@2.121.0
  - @memberjunction/actions-bizapps-social@2.121.0
  - @memberjunction/core-actions@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/entity-communications-server@2.121.0
  - @memberjunction/communication-ms-graph@2.121.0
  - @memberjunction/communication-sendgrid@2.121.0
  - @memberjunction/component-registry-client-sdk@2.121.0
  - @memberjunction/doc-utils@2.121.0
  - @memberjunction/external-change-detection@2.121.0
  - @memberjunction/graphql-dataprovider@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/data-context@2.121.0
  - @memberjunction/data-context-server@2.121.0
  - @memberjunction/queue@2.121.0
  - @memberjunction/storage@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/scheduling-actions@2.121.0
  - @memberjunction/scheduling-engine-base@2.121.0
  - @memberjunction/scheduling-engine@2.121.0
  - @memberjunction/skip-types@2.121.0
  - @memberjunction/templates@2.121.0
  - @memberjunction/ai-provider-bundle@2.121.0
  - @memberjunction/global@2.121.0
  - @memberjunction/scheduling-base-types@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/graphql-dataprovider@2.120.0
  - @memberjunction/ai-agent-manager-actions@2.120.0
  - @memberjunction/ai-agent-manager@2.120.0
  - @memberjunction/ai-core-plus@2.120.0
  - @memberjunction/aiengine@2.120.0
  - @memberjunction/ai-prompts@2.120.0
  - @memberjunction/ai-vectors-pinecone@2.120.0
  - @memberjunction/actions-apollo@2.120.0
  - @memberjunction/actions-bizapps-accounting@2.120.0
  - @memberjunction/actions-bizapps-crm@2.120.0
  - @memberjunction/actions-bizapps-formbuilders@2.120.0
  - @memberjunction/actions-bizapps-lms@2.120.0
  - @memberjunction/actions-bizapps-social@2.120.0
  - @memberjunction/core-actions@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/entity-communications-server@2.120.0
  - @memberjunction/communication-ms-graph@2.120.0
  - @memberjunction/communication-sendgrid@2.120.0
  - @memberjunction/component-registry-client-sdk@2.120.0
  - @memberjunction/doc-utils@2.120.0
  - @memberjunction/external-change-detection@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/data-context@2.120.0
  - @memberjunction/data-context-server@2.120.0
  - @memberjunction/queue@2.120.0
  - @memberjunction/storage@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/scheduling-actions@2.120.0
  - @memberjunction/scheduling-engine-base@2.120.0
  - @memberjunction/scheduling-engine@2.120.0
  - @memberjunction/skip-types@2.120.0
  - @memberjunction/templates@2.120.0
  - @memberjunction/testing-engine@2.120.0
  - @memberjunction/ai@2.120.0
  - @memberjunction/ai-provider-bundle@2.120.0
  - @memberjunction/global@2.120.0
  - @memberjunction/scheduling-base-types@2.120.0

## 2.119.0

### Patch Changes

- ed2394c: Add sample query generation feature with configurable maxTokens and maxTables options, fix config validation errors for commands that don't need database connection, and update DBAutoDoc documentation
- 0a133df: Agent Conversation UI Improvement
- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
- Updated dependencies [efc6451]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/ai-core-plus@2.119.0
  - @memberjunction/ai-prompts@2.119.0
  - @memberjunction/ai-agent-manager-actions@2.119.0
  - @memberjunction/ai-agent-manager@2.119.0
  - @memberjunction/aiengine@2.119.0
  - @memberjunction/ai-vectors-pinecone@2.119.0
  - @memberjunction/actions-apollo@2.119.0
  - @memberjunction/actions-bizapps-accounting@2.119.0
  - @memberjunction/actions-bizapps-crm@2.119.0
  - @memberjunction/actions-bizapps-formbuilders@2.119.0
  - @memberjunction/actions-bizapps-lms@2.119.0
  - @memberjunction/actions-bizapps-social@2.119.0
  - @memberjunction/core-actions@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/entity-communications-server@2.119.0
  - @memberjunction/communication-ms-graph@2.119.0
  - @memberjunction/communication-sendgrid@2.119.0
  - @memberjunction/component-registry-client-sdk@2.119.0
  - @memberjunction/doc-utils@2.119.0
  - @memberjunction/external-change-detection@2.119.0
  - @memberjunction/graphql-dataprovider@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/data-context@2.119.0
  - @memberjunction/data-context-server@2.119.0
  - @memberjunction/queue@2.119.0
  - @memberjunction/storage@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/scheduling-actions@2.119.0
  - @memberjunction/scheduling-engine-base@2.119.0
  - @memberjunction/scheduling-engine@2.119.0
  - @memberjunction/skip-types@2.119.0
  - @memberjunction/templates@2.119.0
  - @memberjunction/testing-engine@2.119.0
  - @memberjunction/ai@2.119.0
  - @memberjunction/ai-provider-bundle@2.119.0
  - @memberjunction/global@2.119.0
  - @memberjunction/scheduling-base-types@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [a2901ff]
- Updated dependencies [264c57a]
- Updated dependencies [a49a7a8]
- Updated dependencies [096ece6]
- Updated dependencies [7dcfd9c]
- Updated dependencies [78721d8]
- Updated dependencies [1bb5c29]
  - @memberjunction/ai-agents@2.118.0
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/testing-engine@2.118.0
  - @memberjunction/ai-core-plus@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/ai-agent-manager@2.118.0
  - @memberjunction/core-actions@2.118.0
  - @memberjunction/scheduling-engine@2.118.0
  - @memberjunction/ai-agent-manager-actions@2.118.0
  - @memberjunction/aiengine@2.118.0
  - @memberjunction/ai-prompts@2.118.0
  - @memberjunction/actions-apollo@2.118.0
  - @memberjunction/actions-bizapps-accounting@2.118.0
  - @memberjunction/actions-bizapps-formbuilders@2.118.0
  - @memberjunction/actions-bizapps-lms@2.118.0
  - @memberjunction/actions-bizapps-social@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/entity-communications-server@2.118.0
  - @memberjunction/communication-ms-graph@2.118.0
  - @memberjunction/communication-sendgrid@2.118.0
  - @memberjunction/doc-utils@2.118.0
  - @memberjunction/external-change-detection@2.118.0
  - @memberjunction/graphql-dataprovider@2.118.0
  - @memberjunction/data-context@2.118.0
  - @memberjunction/queue@2.118.0
  - @memberjunction/storage@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/scheduling-actions@2.118.0
  - @memberjunction/scheduling-engine-base@2.118.0
  - @memberjunction/templates@2.118.0
  - @memberjunction/component-registry-client-sdk@2.118.0
  - @memberjunction/skip-types@2.118.0
  - @memberjunction/ai-vectors-pinecone@2.118.0
  - @memberjunction/actions-bizapps-crm@2.118.0
  - @memberjunction/data-context-server@2.118.0
  - @memberjunction/ai@2.118.0
  - @memberjunction/ai-provider-bundle@2.118.0
  - @memberjunction/global@2.118.0
  - @memberjunction/scheduling-base-types@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/ai-agent-manager@2.117.0
  - @memberjunction/core-actions@2.117.0
  - @memberjunction/scheduling-engine@2.117.0
  - @memberjunction/ai-agent-manager-actions@2.117.0
  - @memberjunction/ai-core-plus@2.117.0
  - @memberjunction/aiengine@2.117.0
  - @memberjunction/ai-prompts@2.117.0
  - @memberjunction/ai-vectors-pinecone@2.117.0
  - @memberjunction/actions-apollo@2.117.0
  - @memberjunction/actions-bizapps-accounting@2.117.0
  - @memberjunction/actions-bizapps-crm@2.117.0
  - @memberjunction/actions-bizapps-formbuilders@2.117.0
  - @memberjunction/actions-bizapps-lms@2.117.0
  - @memberjunction/actions-bizapps-social@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/entity-communications-server@2.117.0
  - @memberjunction/communication-ms-graph@2.117.0
  - @memberjunction/communication-sendgrid@2.117.0
  - @memberjunction/component-registry-client-sdk@2.117.0
  - @memberjunction/doc-utils@2.117.0
  - @memberjunction/external-change-detection@2.117.0
  - @memberjunction/graphql-dataprovider@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/data-context@2.117.0
  - @memberjunction/data-context-server@2.117.0
  - @memberjunction/queue@2.117.0
  - @memberjunction/storage@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/scheduling-actions@2.117.0
  - @memberjunction/scheduling-engine-base@2.117.0
  - @memberjunction/skip-types@2.117.0
  - @memberjunction/templates@2.117.0
  - @memberjunction/ai@2.117.0
  - @memberjunction/ai-provider-bundle@2.117.0
  - @memberjunction/global@2.117.0
  - @memberjunction/scheduling-base-types@2.117.0

## 2.116.0

### Minor Changes

- b80fe44: Migration

### Patch Changes

- a860a7d: fix(agents): Pass dataSource context to agent execution.

  feat(codegen): Sync SchemaInfo from database schemas with extended properties. CodeGen now automatically synchronizes SchemaInfo records from database schemas, capturing MS_Description extended properties as schema descriptions. This includes a new Description column on SchemaInfo table, vwSQLSchemas view for querying schemas with extended properties, spUpdateSchemaInfoFromDatabase stored procedure for automatic sync, and integration into the CodeGen workflow to run on every execution.

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
- Updated dependencies [f294854]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/communication-ms-graph@2.116.0
  - @memberjunction/ai-agent-manager-actions@2.116.0
  - @memberjunction/ai-agent-manager@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/ai-core-plus@2.116.0
  - @memberjunction/aiengine@2.116.0
  - @memberjunction/ai-prompts@2.116.0
  - @memberjunction/ai-vectors-pinecone@2.116.0
  - @memberjunction/actions-apollo@2.116.0
  - @memberjunction/actions-bizapps-accounting@2.116.0
  - @memberjunction/actions-bizapps-crm@2.116.0
  - @memberjunction/actions-bizapps-formbuilders@2.116.0
  - @memberjunction/actions-bizapps-lms@2.116.0
  - @memberjunction/actions-bizapps-social@2.116.0
  - @memberjunction/core-actions@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/entity-communications-server@2.116.0
  - @memberjunction/communication-sendgrid@2.116.0
  - @memberjunction/component-registry-client-sdk@2.116.0
  - @memberjunction/doc-utils@2.116.0
  - @memberjunction/external-change-detection@2.116.0
  - @memberjunction/graphql-dataprovider@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/data-context@2.116.0
  - @memberjunction/data-context-server@2.116.0
  - @memberjunction/queue@2.116.0
  - @memberjunction/storage@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/scheduling-actions@2.116.0
  - @memberjunction/scheduling-engine-base@2.116.0
  - @memberjunction/scheduling-engine@2.116.0
  - @memberjunction/skip-types@2.116.0
  - @memberjunction/templates@2.116.0
  - @memberjunction/ai@2.116.0
  - @memberjunction/scheduling-base-types@2.116.0
  - @memberjunction/ai-provider-bundle@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
- Updated dependencies [2e0fe8b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/core-actions@2.115.0
  - @memberjunction/aiengine@2.115.0
  - @memberjunction/ai-agent-manager@2.115.0
  - @memberjunction/scheduling-engine@2.115.0
  - @memberjunction/ai-prompts@2.115.0
  - @memberjunction/ai-vectors-pinecone@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/communication-ms-graph@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/queue@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/templates@2.115.0
  - @memberjunction/ai-agent-manager-actions@2.115.0
  - @memberjunction/actions-apollo@2.115.0
  - @memberjunction/actions-bizapps-accounting@2.115.0
  - @memberjunction/actions-bizapps-crm@2.115.0
  - @memberjunction/actions-bizapps-formbuilders@2.115.0
  - @memberjunction/actions-bizapps-lms@2.115.0
  - @memberjunction/actions-bizapps-social@2.115.0
  - @memberjunction/scheduling-actions@2.115.0
  - @memberjunction/external-change-detection@2.115.0
  - @memberjunction/entity-communications-server@2.115.0
  - @memberjunction/ai@2.115.0
  - @memberjunction/ai-core-plus@2.115.0
  - @memberjunction/ai-provider-bundle@2.115.0
  - @memberjunction/communication-sendgrid@2.115.0
  - @memberjunction/component-registry-client-sdk@2.115.0
  - @memberjunction/doc-utils@2.115.0
  - @memberjunction/graphql-dataprovider@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/data-context@2.115.0
  - @memberjunction/data-context-server@2.115.0
  - @memberjunction/global@2.115.0
  - @memberjunction/storage@2.115.0
  - @memberjunction/scheduling-engine-base@2.115.0
  - @memberjunction/scheduling-base-types@2.115.0
  - @memberjunction/skip-types@2.115.0

## 2.114.0

### Patch Changes

- Updated dependencies [3e2fe1d]
- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/core-actions@2.114.0
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/ai-agent-manager@2.114.0
  - @memberjunction/scheduling-engine@2.114.0
  - @memberjunction/ai-agent-manager-actions@2.114.0
  - @memberjunction/ai@2.114.0
  - @memberjunction/ai-core-plus@2.114.0
  - @memberjunction/aiengine@2.114.0
  - @memberjunction/ai-prompts@2.114.0
  - @memberjunction/ai-provider-bundle@2.114.0
  - @memberjunction/ai-vectors-pinecone@2.114.0
  - @memberjunction/actions-apollo@2.114.0
  - @memberjunction/actions-bizapps-accounting@2.114.0
  - @memberjunction/actions-bizapps-crm@2.114.0
  - @memberjunction/actions-bizapps-formbuilders@2.114.0
  - @memberjunction/actions-bizapps-lms@2.114.0
  - @memberjunction/actions-bizapps-social@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/entity-communications-server@2.114.0
  - @memberjunction/communication-ms-graph@2.114.0
  - @memberjunction/communication-sendgrid@2.114.0
  - @memberjunction/component-registry-client-sdk@2.114.0
  - @memberjunction/doc-utils@2.114.0
  - @memberjunction/external-change-detection@2.114.0
  - @memberjunction/graphql-dataprovider@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/data-context@2.114.0
  - @memberjunction/data-context-server@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/queue@2.114.0
  - @memberjunction/storage@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0
  - @memberjunction/scheduling-actions@2.114.0
  - @memberjunction/scheduling-engine-base@2.114.0
  - @memberjunction/scheduling-base-types@2.114.0
  - @memberjunction/skip-types@2.114.0
  - @memberjunction/templates@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agent-manager-actions@2.113.2
  - @memberjunction/ai-agent-manager@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/ai-core-plus@2.113.2
  - @memberjunction/aiengine@2.113.2
  - @memberjunction/ai-prompts@2.113.2
  - @memberjunction/ai-vectors-pinecone@2.113.2
  - @memberjunction/actions-apollo@2.113.2
  - @memberjunction/actions-bizapps-accounting@2.113.2
  - @memberjunction/actions-bizapps-crm@2.113.2
  - @memberjunction/actions-bizapps-lms@2.113.2
  - @memberjunction/actions-bizapps-social@2.113.2
  - @memberjunction/core-actions@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/entity-communications-server@2.113.2
  - @memberjunction/communication-ms-graph@2.113.2
  - @memberjunction/communication-sendgrid@2.113.2
  - @memberjunction/component-registry-client-sdk@2.113.2
  - @memberjunction/doc-utils@2.113.2
  - @memberjunction/external-change-detection@2.113.2
  - @memberjunction/graphql-dataprovider@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/data-context@2.113.2
  - @memberjunction/queue@2.113.2
  - @memberjunction/storage@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/scheduling-actions@2.113.2
  - @memberjunction/scheduling-engine-base@2.113.2
  - @memberjunction/scheduling-engine@2.113.2
  - @memberjunction/skip-types@2.113.2
  - @memberjunction/templates@2.113.2
  - @memberjunction/data-context-server@2.113.2
  - @memberjunction/ai@2.113.2
  - @memberjunction/ai-provider-bundle@2.113.2
  - @memberjunction/global@2.113.2
  - @memberjunction/scheduling-base-types@2.113.2

## 2.112.0

### Patch Changes

- e237ca9: - Optimize AIEngine embedding generation to eliminate wasteful auto-refresh regeneration (~3s → <1ms)
  - Enhance Skip artifact retrieval with optimized query and conversationDetailID for reliable modification workflow
  - Add Query Parameter Processor to SQLServerDataProvider index exports
  - Replace 4 RunView calls with single optimized query for Skip artifact retrieval
- Updated dependencies [2ac2120]
- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [2ac2120]
- Updated dependencies [ed74bb8]
- Updated dependencies [621960a]
- Updated dependencies [2ac2120]
  - @memberjunction/ai-agent-manager@2.112.0
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/core-actions@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/aiengine@2.112.0
  - @memberjunction/skip-types@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/storage@2.112.0
  - @memberjunction/ai-core-plus@2.112.0
  - @memberjunction/ai-agent-manager-actions@2.112.0
  - @memberjunction/scheduling-engine@2.112.0
  - @memberjunction/external-change-detection@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/ai-prompts@2.112.0
  - @memberjunction/ai-vectors-pinecone@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/queue@2.112.0
  - @memberjunction/templates@2.112.0
  - @memberjunction/ai@2.112.0
  - @memberjunction/actions-apollo@2.112.0
  - @memberjunction/actions-bizapps-accounting@2.112.0
  - @memberjunction/actions-bizapps-crm@2.112.0
  - @memberjunction/actions-bizapps-lms@2.112.0
  - @memberjunction/actions-bizapps-social@2.112.0
  - @memberjunction/entity-communications-server@2.112.0
  - @memberjunction/component-registry-client-sdk@2.112.0
  - @memberjunction/doc-utils@2.112.0
  - @memberjunction/graphql-dataprovider@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/data-context@2.112.0
  - @memberjunction/data-context-server@2.112.0
  - @memberjunction/scheduling-actions@2.112.0
  - @memberjunction/scheduling-engine-base@2.112.0
  - @memberjunction/scheduling-base-types@2.112.0
  - @memberjunction/ai-provider-bundle@2.112.0

## 2.110.1

### Patch Changes

- Updated dependencies [47733e0]
  - @memberjunction/core-actions@2.110.1
  - @memberjunction/ai-agent-manager-actions@2.110.1
  - @memberjunction/ai-agent-manager@2.110.1
  - @memberjunction/ai-agents@2.110.1
  - @memberjunction/ai@2.110.1
  - @memberjunction/ai-core-plus@2.110.1
  - @memberjunction/aiengine@2.110.1
  - @memberjunction/ai-prompts@2.110.1
  - @memberjunction/ai-provider-bundle@2.110.1
  - @memberjunction/ai-vectors-pinecone@2.110.1
  - @memberjunction/actions-apollo@2.110.1
  - @memberjunction/actions-bizapps-accounting@2.110.1
  - @memberjunction/actions-bizapps-crm@2.110.1
  - @memberjunction/actions-bizapps-lms@2.110.1
  - @memberjunction/actions-bizapps-social@2.110.1
  - @memberjunction/actions@2.110.1
  - @memberjunction/entity-communications-server@2.110.1
  - @memberjunction/component-registry-client-sdk@2.110.1
  - @memberjunction/doc-utils@2.110.1
  - @memberjunction/external-change-detection@2.110.1
  - @memberjunction/graphql-dataprovider@2.110.1
  - @memberjunction/core@2.110.1
  - @memberjunction/core-entities@2.110.1
  - @memberjunction/core-entities-server@2.110.1
  - @memberjunction/data-context@2.110.1
  - @memberjunction/data-context-server@2.110.1
  - @memberjunction/global@2.110.1
  - @memberjunction/queue@2.110.1
  - @memberjunction/storage@2.110.1
  - @memberjunction/sqlserver-dataprovider@2.110.1
  - @memberjunction/scheduling-actions@2.110.1
  - @memberjunction/scheduling-engine-base@2.110.1
  - @memberjunction/scheduling-base-types@2.110.1
  - @memberjunction/scheduling-engine@2.110.1
  - @memberjunction/skip-types@2.110.1
  - @memberjunction/templates@2.110.1

## 2.110.0

### Minor Changes

- d2d7ab9: migration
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
  - @memberjunction/core-actions@2.110.0
  - @memberjunction/graphql-dataprovider@2.110.0
  - @memberjunction/ai-agent-manager@2.110.0
  - @memberjunction/ai-core-plus@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/entity-communications-server@2.110.0
  - @memberjunction/ai-agent-manager-actions@2.110.0
  - @memberjunction/aiengine@2.110.0
  - @memberjunction/ai-prompts@2.110.0
  - @memberjunction/actions-apollo@2.110.0
  - @memberjunction/actions-bizapps-accounting@2.110.0
  - @memberjunction/actions-bizapps-lms@2.110.0
  - @memberjunction/actions-bizapps-social@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/doc-utils@2.110.0
  - @memberjunction/external-change-detection@2.110.0
  - @memberjunction/data-context@2.110.0
  - @memberjunction/queue@2.110.0
  - @memberjunction/storage@2.110.0
  - @memberjunction/scheduling-actions@2.110.0
  - @memberjunction/scheduling-engine-base@2.110.0
  - @memberjunction/scheduling-engine@2.110.0
  - @memberjunction/templates@2.110.0
  - @memberjunction/ai-vectors-pinecone@2.110.0
  - @memberjunction/actions-bizapps-crm@2.110.0
  - @memberjunction/data-context-server@2.110.0
  - @memberjunction/skip-types@2.110.0
  - @memberjunction/ai@2.110.0
  - @memberjunction/ai-provider-bundle@2.110.0
  - @memberjunction/component-registry-client-sdk@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0
  - @memberjunction/scheduling-base-types@2.110.0

## 2.109.0

### Minor Changes

- a38989b: Migration

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e9e8a36]
- Updated dependencies [e2a6338]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/doc-utils@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/ai-agent-manager@2.109.0
  - @memberjunction/core-actions@2.109.0
  - @memberjunction/ai-core-plus@2.109.0
  - @memberjunction/aiengine@2.109.0
  - @memberjunction/ai-agent-manager-actions@2.109.0
  - @memberjunction/ai-prompts@2.109.0
  - @memberjunction/actions-apollo@2.109.0
  - @memberjunction/actions-bizapps-accounting@2.109.0
  - @memberjunction/actions-bizapps-lms@2.109.0
  - @memberjunction/actions-bizapps-social@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/entity-communications-server@2.109.0
  - @memberjunction/external-change-detection@2.109.0
  - @memberjunction/graphql-dataprovider@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/data-context@2.109.0
  - @memberjunction/queue@2.109.0
  - @memberjunction/storage@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/scheduling-actions@2.109.0
  - @memberjunction/scheduling-engine-base@2.109.0
  - @memberjunction/scheduling-engine@2.109.0
  - @memberjunction/templates@2.109.0
  - @memberjunction/ai-vectors-pinecone@2.109.0
  - @memberjunction/actions-bizapps-crm@2.109.0
  - @memberjunction/data-context-server@2.109.0
  - @memberjunction/skip-types@2.109.0
  - @memberjunction/ai@2.109.0
  - @memberjunction/ai-provider-bundle@2.109.0
  - @memberjunction/component-registry-client-sdk@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0
  - @memberjunction/scheduling-base-types@2.109.0

## 2.108.0

### Minor Changes

- a4d545b: migration
- 656d86c: Migration

### Patch Changes

- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [30ec87a]
- Updated dependencies [d205a6c]
- Updated dependencies [4a7e34c]
- Updated dependencies [c8983c6]
- Updated dependencies [656d86c]
  - @memberjunction/core-actions@2.108.0
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/aiengine@2.108.0
  - @memberjunction/ai-agent-manager-actions@2.108.0
  - @memberjunction/ai-core-plus@2.108.0
  - @memberjunction/ai@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/scheduling-engine@2.108.0
  - @memberjunction/ai-prompts@2.108.0
  - @memberjunction/ai-vectors-pinecone@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/queue@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/templates@2.108.0
  - @memberjunction/graphql-dataprovider@2.108.0
  - @memberjunction/actions-bizapps-lms@2.108.0
  - @memberjunction/actions-bizapps-social@2.108.0
  - @memberjunction/scheduling-actions@2.108.0
  - @memberjunction/actions-apollo@2.108.0
  - @memberjunction/actions-bizapps-accounting@2.108.0
  - @memberjunction/actions-bizapps-crm@2.108.0
  - @memberjunction/entity-communications-server@2.108.0
  - @memberjunction/doc-utils@2.108.0
  - @memberjunction/external-change-detection@2.108.0
  - @memberjunction/data-context@2.108.0
  - @memberjunction/storage@2.108.0
  - @memberjunction/scheduling-engine-base@2.108.0
  - @memberjunction/ai-provider-bundle@2.108.0
  - @memberjunction/data-context-server@2.108.0
  - @memberjunction/skip-types@2.108.0
  - @memberjunction/component-registry-client-sdk@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0
  - @memberjunction/scheduling-base-types@2.108.0

## 2.107.0

### Minor Changes

- e05a672: migration
- c4291f9: MJ migration
- 0dd1d04: migration

### Patch Changes

- Updated dependencies [e05a672]
- Updated dependencies [0dd1d04]
- Updated dependencies [af67760]
- Updated dependencies [0be127f]
  - @memberjunction/scheduling-engine-base@2.107.0
  - @memberjunction/scheduling-base-types@2.107.0
  - @memberjunction/scheduling-engine@2.107.0
  - @memberjunction/core-actions@2.107.0
  - @memberjunction/storage@2.107.0
  - @memberjunction/scheduling-actions@2.107.0
  - @memberjunction/ai-agent-manager-actions@2.107.0
  - @memberjunction/ai-agents@2.107.0
  - @memberjunction/ai@2.107.0
  - @memberjunction/ai-core-plus@2.107.0
  - @memberjunction/aiengine@2.107.0
  - @memberjunction/ai-prompts@2.107.0
  - @memberjunction/ai-provider-bundle@2.107.0
  - @memberjunction/ai-vectors-pinecone@2.107.0
  - @memberjunction/actions-apollo@2.107.0
  - @memberjunction/actions-bizapps-accounting@2.107.0
  - @memberjunction/actions-bizapps-crm@2.107.0
  - @memberjunction/actions-bizapps-lms@2.107.0
  - @memberjunction/actions-bizapps-social@2.107.0
  - @memberjunction/actions@2.107.0
  - @memberjunction/entity-communications-server@2.107.0
  - @memberjunction/component-registry-client-sdk@2.107.0
  - @memberjunction/doc-utils@2.107.0
  - @memberjunction/external-change-detection@2.107.0
  - @memberjunction/graphql-dataprovider@2.107.0
  - @memberjunction/core@2.107.0
  - @memberjunction/core-entities@2.107.0
  - @memberjunction/core-entities-server@2.107.0
  - @memberjunction/data-context@2.107.0
  - @memberjunction/data-context-server@2.107.0
  - @memberjunction/global@2.107.0
  - @memberjunction/queue@2.107.0
  - @memberjunction/sqlserver-dataprovider@2.107.0
  - @memberjunction/skip-types@2.107.0
  - @memberjunction/templates@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/core-actions@2.106.0
- @memberjunction/entity-communications-server@2.106.0
- @memberjunction/ai-agent-manager-actions@2.106.0
- @memberjunction/ai-agents@2.106.0
- @memberjunction/ai@2.106.0
- @memberjunction/ai-core-plus@2.106.0
- @memberjunction/aiengine@2.106.0
- @memberjunction/ai-prompts@2.106.0
- @memberjunction/ai-provider-bundle@2.106.0
- @memberjunction/ai-vectors-pinecone@2.106.0
- @memberjunction/actions-apollo@2.106.0
- @memberjunction/actions-bizapps-accounting@2.106.0
- @memberjunction/actions-bizapps-crm@2.106.0
- @memberjunction/actions-bizapps-lms@2.106.0
- @memberjunction/actions-bizapps-social@2.106.0
- @memberjunction/actions@2.106.0
- @memberjunction/component-registry-client-sdk@2.106.0
- @memberjunction/doc-utils@2.106.0
- @memberjunction/external-change-detection@2.106.0
- @memberjunction/graphql-dataprovider@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/core-entities-server@2.106.0
- @memberjunction/data-context@2.106.0
- @memberjunction/data-context-server@2.106.0
- @memberjunction/global@2.106.0
- @memberjunction/queue@2.106.0
- @memberjunction/storage@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0
- @memberjunction/skip-types@2.106.0
- @memberjunction/templates@2.106.0

## 2.105.0

### Patch Changes

- 1d7a841: migration
- 9b67e0c: This release addresses critical stability issues across build processes, runtime execution, and AI model management in the MemberJunction platform. The changes focus on three main areas: production build reliability, database migration consistency, and intelligent AI error handling.

  Resolved critical issues where Angular production builds with optimization enabled would remove essential classes through aggressive tree-shaking. Moved `TemplateEntityExtended` to `@memberjunction/core-entities` and created new `@memberjunction/ai-provider-bundle` package to centralize AI provider loading while maintaining clean separation between core infrastructure and provider implementations. Added `LoadEntityCommunicationsEngineClient()` calls to prevent removal of inherited singleton methods. These changes prevent runtime errors in production deployments where previously registered classes would become inaccessible, while improving architectural separation of concerns.

  Enhanced CodeGen SQL generation to use `IF OBJECT_ID()` patterns instead of `DROP ... IF EXISTS` syntax, fixing silent failures with Flyway placeholder substitution. Improved validator generation to properly handle nullable fields and correctly set `result.Success` status. Centralized GraphQL type name generation using schema-aware naming (`{schema}_{basetable}_`) to eliminate type collisions between entities with identical base table names across different schemas. These changes ensure reliable database migrations and prevent recurring cascade delete regressions.

  Implemented sophisticated error classification with new `NoCredit` error type for billing failures, message-first error detection, and permissive failover for 403 errors. Added hierarchical configuration-aware failover that respects configuration boundaries (Production vs Development models) while maintaining candidate list caching for performance. Enhanced error analysis to properly classify credit/quota issues and enable appropriate failover behavior.

  Improved model selection caching by checking all candidates for valid API keys instead of stopping at first match, ensuring retry logic has access to complete list of viable model/vendor combinations. Added `extractValidCandidates()` method to `AIModelSelectionInfo` class and `buildCandidatesFromSelectionInfo()` helper to properly reconstruct candidate lists from selection metadata during hierarchical template execution.

  Enhanced error-based retry and failover with intelligent handling for authentication and rate limit errors. Authentication errors now trigger vendor-level filtering (excluding all models from vendors with invalid API keys) and immediate failover to different vendors. Rate limit errors now retry the same model/vendor using configurable `MaxRetries` (default: 3) with backoff delay based on `RetryStrategy` (Fixed/Linear/Exponential) before failing over. Improved log messages with human-readable formatting showing model/vendor names, time in seconds, and clear status indicators. Fixed MJCLI sync commands to properly propagate exit codes for CI/CD integration.

- Updated dependencies [4807f35]
- Updated dependencies [d66070e]
- Updated dependencies [9b67e0c]
  - @memberjunction/ai-core-plus@2.105.0
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai-agents@2.105.0
  - @memberjunction/ai@2.105.0
  - @memberjunction/aiengine@2.105.0
  - @memberjunction/ai-prompts@2.105.0
  - @memberjunction/ai-provider-bundle@2.105.0
  - @memberjunction/ai-vectors-pinecone@2.105.0
  - @memberjunction/entity-communications-server@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/queue@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/templates@2.105.0
  - @memberjunction/core-actions@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/graphql-dataprovider@2.105.0
  - @memberjunction/ai-agent-manager-actions@2.105.0
  - @memberjunction/actions-apollo@2.105.0
  - @memberjunction/actions-bizapps-accounting@2.105.0
  - @memberjunction/actions-bizapps-lms@2.105.0
  - @memberjunction/actions-bizapps-social@2.105.0
  - @memberjunction/doc-utils@2.105.0
  - @memberjunction/external-change-detection@2.105.0
  - @memberjunction/data-context@2.105.0
  - @memberjunction/storage@2.105.0
  - @memberjunction/actions-bizapps-crm@2.105.0
  - @memberjunction/data-context-server@2.105.0
  - @memberjunction/skip-types@2.105.0
  - @memberjunction/component-registry-client-sdk@2.105.0
  - @memberjunction/core@2.105.0
  - @memberjunction/global@2.105.0

## 2.104.0

### Patch Changes

- 4567af3: **Component Feedback System (Registry-Agnostic)**

  Implement comprehensive component feedback system that works across any component registry (Skip, MJ Central, etc.) with support for custom feedback handlers.
  - Add skip-component-feedback-panel component with sliding panel UI (444 lines CSS, 161 lines HTML, 274 lines TS)
  - Add star ratings (0-5 scale), comments, and component hierarchy visualization
  - Add FeedbackHandler interface for customizable feedback logic per registry
  - Add ComponentFeedbackParams and ComponentFeedbackResponse types with full parameter set
  - Add POST /api/v1/feedback endpoint to ComponentRegistryAPIServer
  - Add submitFeedback() method to ComponentRegistryClient SDK
  - Add SendComponentFeedback mutation to ComponentRegistryResolver (replaces AskSkipResolver implementation)
  - Use ComponentRegistryClient SDK with REGISTRY*URI_OVERRIDE*_ and REGISTRY*API_KEY*_ support
  - Update skip-artifact-viewer to use GraphQLComponentRegistryClient for feedback submission
  - Extract registry name from component spec with fallback to 'Skip'
  - Update dynamic-ui-component and linear-report with component hierarchy tracking
  - Pass conversationID and authenticated user email for contact resolution

  **React Runtime Debug Logging Enhancements**

  Restore debug logging with production guards for better debugging capabilities.
  - Restore 12 debug console.log statements throughout React runtime (prop-builder, component-hierarchy)
  - Wrap all debug logs with LogStatus/GetProductionStatus checks
  - Add comprehensive README.md documentation (95 lines) for debug configuration
  - Logs only execute when not in production mode
  - Update ReactDebugConfig with enhanced environment variable support

  **AI Prompt Error Handling Improvements**

  Replace hardcoded error truncation with configurable maxErrorLength parameter.
  - Add maxErrorLength?: number property to AIPromptParams class
  - Update AIPromptRunner.logError() to accept maxErrorLength in options
  - Thread maxErrorLength through 18 logError calls throughout AIPromptRunner
  - Remove hardcoded MAX_ERROR_LENGTH constant (500 chars)
  - When undefined (default), errors are returned in full for debugging
  - When set, errors are truncated with "... [truncated]" suffix

  **Bug Fixes**
  - Fix AI parameter extraction edge cases in AIPromptRunner and QueryEntity
  - Fix mj.config.cjs configuration
  - Fix component hierarchy tracking in dynamic reports

  Addresses PR #1426 comments #5, #7, and #8

- 16b2084: tweaks
- cd95686: Add user email support to Component Registry Client SDK for usage tracking. The SDK now sends authenticated user email to component registry servers via query parameters (GET requests) or request body (POST requests), enabling per-user analytics and contact tracking.
- Updated dependencies [aafa827]
- Updated dependencies [49171c3]
- Updated dependencies [2ff5428]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [8f2a4fa]
- Updated dependencies [6e7f14a]
- Updated dependencies [3f71ef4]
- Updated dependencies [cd95686]
- Updated dependencies [e6df147]
- Updated dependencies [7980171]
  - @memberjunction/ai-prompts@2.104.0
  - @memberjunction/ai-anthropic@2.104.0
  - @memberjunction/ai-openai@2.104.0
  - @memberjunction/ai-agent-manager-actions@2.104.0
  - @memberjunction/global@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/component-registry-client-sdk@2.104.0
  - @memberjunction/graphql-dataprovider@2.104.0
  - @memberjunction/ai-core-plus@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/core-actions@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/storage@2.104.0
  - @memberjunction/ai-agents@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai-openrouter@2.104.0
  - @memberjunction/ai@2.104.0
  - @memberjunction/aiengine@2.104.0
  - @memberjunction/ai-cerebras@2.104.0
  - @memberjunction/ai-groq@2.104.0
  - @memberjunction/ai-lmstudio@2.104.0
  - @memberjunction/ai-local-embeddings@2.104.0
  - @memberjunction/ai-mistral@2.104.0
  - @memberjunction/ai-ollama@2.104.0
  - @memberjunction/ai-vectors-pinecone@2.104.0
  - @memberjunction/actions-apollo@2.104.0
  - @memberjunction/actions-bizapps-accounting@2.104.0
  - @memberjunction/actions-bizapps-crm@2.104.0
  - @memberjunction/actions-bizapps-lms@2.104.0
  - @memberjunction/actions-bizapps-social@2.104.0
  - @memberjunction/entity-communications-server@2.104.0
  - @memberjunction/doc-utils@2.104.0
  - @memberjunction/external-change-detection@2.104.0
  - @memberjunction/core@2.104.0
  - @memberjunction/data-context@2.104.0
  - @memberjunction/data-context-server@2.104.0
  - @memberjunction/queue@2.104.0
  - @memberjunction/templates@2.104.0
  - @memberjunction/skip-types@2.104.0

## 2.103.0

### Minor Changes

- 3ba01de: migration

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/entity-communications-server@2.103.0
  - @memberjunction/ai-vectors-pinecone@2.103.0
  - @memberjunction/ai-local-embeddings@2.103.0
  - @memberjunction/actions-bizapps-accounting@2.103.0
  - @memberjunction/component-registry-client-sdk@2.103.0
  - @memberjunction/actions-apollo@2.103.0
  - @memberjunction/ai-agent-manager-actions@2.103.0
  - @memberjunction/ai-openrouter@2.103.0
  - @memberjunction/external-change-detection@2.103.0
  - @memberjunction/ai-anthropic@2.103.0
  - @memberjunction/actions-bizapps-social@2.103.0
  - @memberjunction/ai-cerebras@2.103.0
  - @memberjunction/ai-lmstudio@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/ai-mistral@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/ai-ollama@2.103.0
  - @memberjunction/ai-openai@2.103.0
  - @memberjunction/actions-bizapps-crm@2.103.0
  - @memberjunction/actions-bizapps-lms@2.103.0
  - @memberjunction/core-actions@2.103.0
  - @memberjunction/graphql-dataprovider@2.103.0
  - @memberjunction/data-context-server@2.103.0
  - @memberjunction/ai-groq@2.103.0
  - @memberjunction/templates@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/data-context@2.103.0
  - @memberjunction/ai-core-plus@2.103.0
  - @memberjunction/ai-prompts@2.103.0
  - @memberjunction/ai-agents@2.103.0
  - @memberjunction/aiengine@2.103.0
  - @memberjunction/storage@2.103.0
  - @memberjunction/skip-types@2.103.0
  - @memberjunction/doc-utils@2.103.0
  - @memberjunction/global@2.103.0
  - @memberjunction/ai@2.103.0
  - @memberjunction/queue@2.103.0

## 2.100.3

### Patch Changes

- 5d48c71: Component Registry Cache Fix. Pass Registry ID, not Name to cache method
  - @memberjunction/component-registry-client-sdk@2.100.3
  - @memberjunction/core-entities@2.100.3
  - @memberjunction/skip-types@2.100.3
  - @memberjunction/ai-agent-manager-actions@2.100.3
  - @memberjunction/ai-agents@2.100.3
  - @memberjunction/ai-core-plus@2.100.3
  - @memberjunction/aiengine@2.100.3
  - @memberjunction/ai-prompts@2.100.3
  - @memberjunction/actions-apollo@2.100.3
  - @memberjunction/actions-bizapps-accounting@2.100.3
  - @memberjunction/actions-bizapps-lms@2.100.3
  - @memberjunction/actions-bizapps-social@2.100.3
  - @memberjunction/core-actions@2.100.3
  - @memberjunction/actions@2.100.3
  - @memberjunction/entity-communications-server@2.100.3
  - @memberjunction/doc-utils@2.100.3
  - @memberjunction/external-change-detection@2.100.3
  - @memberjunction/graphql-dataprovider@2.100.3
  - @memberjunction/core-entities-server@2.100.3
  - @memberjunction/data-context@2.100.3
  - @memberjunction/queue@2.100.3
  - @memberjunction/storage@2.100.3
  - @memberjunction/sqlserver-dataprovider@2.100.3
  - @memberjunction/templates@2.100.3
  - @memberjunction/ai-vectors-pinecone@2.100.3
  - @memberjunction/actions-bizapps-crm@2.100.3
  - @memberjunction/data-context-server@2.100.3
  - @memberjunction/ai@2.100.3
  - @memberjunction/ai-anthropic@2.100.3
  - @memberjunction/ai-cerebras@2.100.3
  - @memberjunction/ai-groq@2.100.3
  - @memberjunction/ai-lmstudio@2.100.3
  - @memberjunction/ai-local-embeddings@2.100.3
  - @memberjunction/ai-mistral@2.100.3
  - @memberjunction/ai-ollama@2.100.3
  - @memberjunction/ai-openai@2.100.3
  - @memberjunction/ai-openrouter@2.100.3
  - @memberjunction/core@2.100.3
  - @memberjunction/global@2.100.3

## 2.100.2

### Patch Changes

- 1e3e5e6: Update ComponentRegistryResolver.ts to add .js extensions to match other resolvers.
  - @memberjunction/ai-agent-manager-actions@2.100.2
  - @memberjunction/ai-agents@2.100.2
  - @memberjunction/ai@2.100.2
  - @memberjunction/ai-core-plus@2.100.2
  - @memberjunction/aiengine@2.100.2
  - @memberjunction/ai-prompts@2.100.2
  - @memberjunction/ai-anthropic@2.100.2
  - @memberjunction/ai-cerebras@2.100.2
  - @memberjunction/ai-groq@2.100.2
  - @memberjunction/ai-lmstudio@2.100.2
  - @memberjunction/ai-local-embeddings@2.100.2
  - @memberjunction/ai-mistral@2.100.2
  - @memberjunction/ai-ollama@2.100.2
  - @memberjunction/ai-openai@2.100.2
  - @memberjunction/ai-openrouter@2.100.2
  - @memberjunction/ai-vectors-pinecone@2.100.2
  - @memberjunction/actions-apollo@2.100.2
  - @memberjunction/actions-bizapps-accounting@2.100.2
  - @memberjunction/actions-bizapps-crm@2.100.2
  - @memberjunction/actions-bizapps-lms@2.100.2
  - @memberjunction/actions-bizapps-social@2.100.2
  - @memberjunction/core-actions@2.100.2
  - @memberjunction/actions@2.100.2
  - @memberjunction/entity-communications-server@2.100.2
  - @memberjunction/component-registry-client-sdk@2.100.2
  - @memberjunction/doc-utils@2.100.2
  - @memberjunction/external-change-detection@2.100.2
  - @memberjunction/graphql-dataprovider@2.100.2
  - @memberjunction/core@2.100.2
  - @memberjunction/core-entities@2.100.2
  - @memberjunction/core-entities-server@2.100.2
  - @memberjunction/data-context@2.100.2
  - @memberjunction/data-context-server@2.100.2
  - @memberjunction/global@2.100.2
  - @memberjunction/queue@2.100.2
  - @memberjunction/storage@2.100.2
  - @memberjunction/sqlserver-dataprovider@2.100.2
  - @memberjunction/skip-types@2.100.2
  - @memberjunction/templates@2.100.2

## 2.100.1

### Patch Changes

- b617834: Add @memberjunction/component-registry-client-sdk to MJServer's dependency
  - @memberjunction/ai-agent-manager-actions@2.100.1
  - @memberjunction/ai-agents@2.100.1
  - @memberjunction/ai@2.100.1
  - @memberjunction/ai-core-plus@2.100.1
  - @memberjunction/aiengine@2.100.1
  - @memberjunction/ai-prompts@2.100.1
  - @memberjunction/ai-anthropic@2.100.1
  - @memberjunction/ai-cerebras@2.100.1
  - @memberjunction/ai-groq@2.100.1
  - @memberjunction/ai-lmstudio@2.100.1
  - @memberjunction/ai-local-embeddings@2.100.1
  - @memberjunction/ai-mistral@2.100.1
  - @memberjunction/ai-ollama@2.100.1
  - @memberjunction/ai-openai@2.100.1
  - @memberjunction/ai-openrouter@2.100.1
  - @memberjunction/ai-vectors-pinecone@2.100.1
  - @memberjunction/actions-apollo@2.100.1
  - @memberjunction/actions-bizapps-accounting@2.100.1
  - @memberjunction/actions-bizapps-crm@2.100.1
  - @memberjunction/actions-bizapps-lms@2.100.1
  - @memberjunction/actions-bizapps-social@2.100.1
  - @memberjunction/core-actions@2.100.1
  - @memberjunction/actions@2.100.1
  - @memberjunction/entity-communications-server@2.100.1
  - @memberjunction/component-registry-client-sdk@2.100.1
  - @memberjunction/doc-utils@2.100.1
  - @memberjunction/external-change-detection@2.100.1
  - @memberjunction/graphql-dataprovider@2.100.1
  - @memberjunction/core@2.100.1
  - @memberjunction/core-entities@2.100.1
  - @memberjunction/core-entities-server@2.100.1
  - @memberjunction/data-context@2.100.1
  - @memberjunction/data-context-server@2.100.1
  - @memberjunction/global@2.100.1
  - @memberjunction/queue@2.100.1
  - @memberjunction/storage@2.100.1
  - @memberjunction/sqlserver-dataprovider@2.100.1
  - @memberjunction/skip-types@2.100.1
  - @memberjunction/templates@2.100.1

## 2.100.0

### Minor Changes

- b3132ec: migration

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [b3132ec]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/graphql-dataprovider@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-agent-manager-actions@2.100.0
  - @memberjunction/ai-agents@2.100.0
  - @memberjunction/ai-core-plus@2.100.0
  - @memberjunction/aiengine@2.100.0
  - @memberjunction/ai-prompts@2.100.0
  - @memberjunction/ai-vectors-pinecone@2.100.0
  - @memberjunction/actions-apollo@2.100.0
  - @memberjunction/actions-bizapps-accounting@2.100.0
  - @memberjunction/actions-bizapps-crm@2.100.0
  - @memberjunction/actions-bizapps-lms@2.100.0
  - @memberjunction/actions-bizapps-social@2.100.0
  - @memberjunction/core-actions@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/entity-communications-server@2.100.0
  - @memberjunction/doc-utils@2.100.0
  - @memberjunction/external-change-detection@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/data-context@2.100.0
  - @memberjunction/queue@2.100.0
  - @memberjunction/storage@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/skip-types@2.100.0
  - @memberjunction/templates@2.100.0
  - @memberjunction/data-context-server@2.100.0
  - @memberjunction/ai@2.100.0
  - @memberjunction/ai-anthropic@2.100.0
  - @memberjunction/ai-cerebras@2.100.0
  - @memberjunction/ai-groq@2.100.0
  - @memberjunction/ai-lmstudio@2.100.0
  - @memberjunction/ai-local-embeddings@2.100.0
  - @memberjunction/ai-mistral@2.100.0
  - @memberjunction/ai-ollama@2.100.0
  - @memberjunction/ai-openai@2.100.0
  - @memberjunction/ai-openrouter@2.100.0
  - @memberjunction/global@2.100.0

## 2.99.0

### Minor Changes

- eb7677d: feat(ai-agents): Add ChatHandlingOption for flexible Chat step
  handling
  - Add ChatHandlingOption field to AIAgent table with values:
    Success, Failed, Retry
  - Implement Chat step remapping in
    BaseAgent.validateChatNextStep() based on agent configuration
  - Fix executeChatStep to mark Chat steps as successful
    (they're valid terminal states for user interaction)
  - Remove complex sub-agent Chat handling from FlowAgentType in
    favor of agent-level configuration
  - Enables agents like Requirements Expert to request user
    clarification without breaking parent flows
  - Parent agents can control whether Chat steps should continue
    (Success), fail (Failed), or retry (Retry)

### Patch Changes

- f1a08f2: fallback for file resolver
- 8bbb0a9: - Updated RunView resolver and GraphQL data provider to work with any
  primary key configuration
  - Changed from hardcoded "ID" field to dynamic PrimaryKey array from
    entity metadata
  - Added utility functions for handling primary key values in client code
  - Supports single non-ID primary keys (e.g., ProductID) and composite
    primary keys
  - Fixes compatibility with databases like AdventureWorks that use
    non-standard primary key names
- Updated dependencies [eb7677d]
- Updated dependencies [830815e]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/ai-agents@2.99.0
  - @memberjunction/actions-apollo@2.99.0
  - @memberjunction/graphql-dataprovider@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ai-agent-manager-actions@2.99.0
  - @memberjunction/ai-core-plus@2.99.0
  - @memberjunction/aiengine@2.99.0
  - @memberjunction/ai-prompts@2.99.0
  - @memberjunction/actions-bizapps-accounting@2.99.0
  - @memberjunction/actions-bizapps-lms@2.99.0
  - @memberjunction/actions-bizapps-social@2.99.0
  - @memberjunction/core-actions@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/entity-communications-server@2.99.0
  - @memberjunction/doc-utils@2.99.0
  - @memberjunction/external-change-detection@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/data-context@2.99.0
  - @memberjunction/queue@2.99.0
  - @memberjunction/storage@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/templates@2.99.0
  - @memberjunction/ai-vectors-pinecone@2.99.0
  - @memberjunction/actions-bizapps-crm@2.99.0
  - @memberjunction/skip-types@2.99.0
  - @memberjunction/data-context-server@2.99.0
  - @memberjunction/ai@2.99.0
  - @memberjunction/ai-anthropic@2.99.0
  - @memberjunction/ai-cerebras@2.99.0
  - @memberjunction/ai-groq@2.99.0
  - @memberjunction/ai-lmstudio@2.99.0
  - @memberjunction/ai-local-embeddings@2.99.0
  - @memberjunction/ai-mistral@2.99.0
  - @memberjunction/ai-ollama@2.99.0
  - @memberjunction/ai-openai@2.99.0
  - @memberjunction/ai-openrouter@2.99.0
  - @memberjunction/global@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-agent-manager-actions@2.98.0
- @memberjunction/ai-agents@2.98.0
- @memberjunction/ai@2.98.0
- @memberjunction/ai-core-plus@2.98.0
- @memberjunction/aiengine@2.98.0
- @memberjunction/ai-prompts@2.98.0
- @memberjunction/ai-anthropic@2.98.0
- @memberjunction/ai-cerebras@2.98.0
- @memberjunction/ai-groq@2.98.0
- @memberjunction/ai-lmstudio@2.98.0
- @memberjunction/ai-local-embeddings@2.98.0
- @memberjunction/ai-mistral@2.98.0
- @memberjunction/ai-ollama@2.98.0
- @memberjunction/ai-openai@2.98.0
- @memberjunction/ai-openrouter@2.98.0
- @memberjunction/ai-vectors-pinecone@2.98.0
- @memberjunction/actions-apollo@2.98.0
- @memberjunction/actions-bizapps-accounting@2.98.0
- @memberjunction/actions-bizapps-crm@2.98.0
- @memberjunction/actions-bizapps-lms@2.98.0
- @memberjunction/actions-bizapps-social@2.98.0
- @memberjunction/core-actions@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/entity-communications-server@2.98.0
- @memberjunction/doc-utils@2.98.0
- @memberjunction/external-change-detection@2.98.0
- @memberjunction/graphql-dataprovider@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/data-context@2.98.0
- @memberjunction/data-context-server@2.98.0
- @memberjunction/global@2.98.0
- @memberjunction/queue@2.98.0
- @memberjunction/storage@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0
- @memberjunction/skip-types@2.98.0
- @memberjunction/templates@2.98.0

## 2.97.0

### Minor Changes

- dc497d5: migration

### Patch Changes

- Updated dependencies [dc497d5]
  - @memberjunction/ai-agents@2.97.0
  - @memberjunction/core-entities@2.97.0
  - @memberjunction/skip-types@2.97.0
  - @memberjunction/ai-agent-manager-actions@2.97.0
  - @memberjunction/ai-core-plus@2.97.0
  - @memberjunction/aiengine@2.97.0
  - @memberjunction/ai-prompts@2.97.0
  - @memberjunction/actions-apollo@2.97.0
  - @memberjunction/actions-bizapps-accounting@2.97.0
  - @memberjunction/actions-bizapps-lms@2.97.0
  - @memberjunction/actions-bizapps-social@2.97.0
  - @memberjunction/core-actions@2.97.0
  - @memberjunction/actions@2.97.0
  - @memberjunction/entity-communications-server@2.97.0
  - @memberjunction/doc-utils@2.97.0
  - @memberjunction/external-change-detection@2.97.0
  - @memberjunction/graphql-dataprovider@2.97.0
  - @memberjunction/core-entities-server@2.97.0
  - @memberjunction/data-context@2.97.0
  - @memberjunction/queue@2.97.0
  - @memberjunction/storage@2.97.0
  - @memberjunction/sqlserver-dataprovider@2.97.0
  - @memberjunction/templates@2.97.0
  - @memberjunction/ai-vectors-pinecone@2.97.0
  - @memberjunction/actions-bizapps-crm@2.97.0
  - @memberjunction/data-context-server@2.97.0
  - @memberjunction/ai@2.97.0
  - @memberjunction/ai-anthropic@2.97.0
  - @memberjunction/ai-cerebras@2.97.0
  - @memberjunction/ai-groq@2.97.0
  - @memberjunction/ai-lmstudio@2.97.0
  - @memberjunction/ai-local-embeddings@2.97.0
  - @memberjunction/ai-mistral@2.97.0
  - @memberjunction/ai-ollama@2.97.0
  - @memberjunction/ai-openai@2.97.0
  - @memberjunction/ai-openrouter@2.97.0
  - @memberjunction/core@2.97.0
  - @memberjunction/global@2.97.0

## 2.96.0

### Minor Changes

- 11bf948: migration

### Patch Changes

- Updated dependencies [01dcfde]
- Updated dependencies [8f34e55]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-prompts@2.96.0
  - @memberjunction/ai-agent-manager-actions@2.96.0
  - @memberjunction/ai-agents@2.96.0
  - @memberjunction/ai-core-plus@2.96.0
  - @memberjunction/aiengine@2.96.0
  - @memberjunction/ai-vectors-pinecone@2.96.0
  - @memberjunction/actions-apollo@2.96.0
  - @memberjunction/actions-bizapps-accounting@2.96.0
  - @memberjunction/actions-bizapps-crm@2.96.0
  - @memberjunction/actions-bizapps-lms@2.96.0
  - @memberjunction/actions-bizapps-social@2.96.0
  - @memberjunction/core-actions@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/entity-communications-server@2.96.0
  - @memberjunction/doc-utils@2.96.0
  - @memberjunction/external-change-detection@2.96.0
  - @memberjunction/graphql-dataprovider@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/data-context@2.96.0
  - @memberjunction/queue@2.96.0
  - @memberjunction/storage@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/skip-types@2.96.0
  - @memberjunction/templates@2.96.0
  - @memberjunction/data-context-server@2.96.0
  - @memberjunction/ai@2.96.0
  - @memberjunction/ai-anthropic@2.96.0
  - @memberjunction/ai-cerebras@2.96.0
  - @memberjunction/ai-groq@2.96.0
  - @memberjunction/ai-lmstudio@2.96.0
  - @memberjunction/ai-local-embeddings@2.96.0
  - @memberjunction/ai-mistral@2.96.0
  - @memberjunction/ai-ollama@2.96.0
  - @memberjunction/ai-openai@2.96.0
  - @memberjunction/ai-openrouter@2.96.0
  - @memberjunction/global@2.96.0

## 2.95.0

### Patch Changes

- 4b52f29: Skip Chat UI improvements and auth provider fixes
  - **Skip Chat UI Enhancements**:
    - Fixed timer display persistence when switching between conversations
    - Prevented clock icon from disappearing when other conversations complete
    - Eliminated delay when displaying status messages on conversation switch
    - Fixed status message and timer persistence across page refreshes
    - Preserved whitespace formatting in chat messages
    - Updated chat input style to match MS Teams design
    - Fixed text overflow issues under buttons in chat input area

  - **Auth Provider Improvements**:
    - Simplified Load function implementation across auth providers (Auth0, MSAL,
      Okta)

  - **MJAPI Configuration**:
    - Added configurable public URL support for MJAPI callbacks to enable hybrid
      development scenarios

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-agent-manager-actions@2.95.0
  - @memberjunction/ai-agents@2.95.0
  - @memberjunction/ai-core-plus@2.95.0
  - @memberjunction/aiengine@2.95.0
  - @memberjunction/ai-prompts@2.95.0
  - @memberjunction/ai-vectors-pinecone@2.95.0
  - @memberjunction/actions-apollo@2.95.0
  - @memberjunction/actions-bizapps-accounting@2.95.0
  - @memberjunction/actions-bizapps-crm@2.95.0
  - @memberjunction/actions-bizapps-lms@2.95.0
  - @memberjunction/actions-bizapps-social@2.95.0
  - @memberjunction/core-actions@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/entity-communications-server@2.95.0
  - @memberjunction/doc-utils@2.95.0
  - @memberjunction/external-change-detection@2.95.0
  - @memberjunction/graphql-dataprovider@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/data-context@2.95.0
  - @memberjunction/queue@2.95.0
  - @memberjunction/storage@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/skip-types@2.95.0
  - @memberjunction/templates@2.95.0
  - @memberjunction/data-context-server@2.95.0
  - @memberjunction/ai@2.95.0
  - @memberjunction/ai-anthropic@2.95.0
  - @memberjunction/ai-cerebras@2.95.0
  - @memberjunction/ai-groq@2.95.0
  - @memberjunction/ai-lmstudio@2.95.0
  - @memberjunction/ai-local-embeddings@2.95.0
  - @memberjunction/ai-mistral@2.95.0
  - @memberjunction/ai-ollama@2.95.0
  - @memberjunction/ai-openai@2.95.0
  - @memberjunction/ai-openrouter@2.95.0
  - @memberjunction/global@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/skip-types@2.94.0
- @memberjunction/ai-agent-manager-actions@2.94.0
- @memberjunction/ai-agents@2.94.0
- @memberjunction/ai-core-plus@2.94.0
- @memberjunction/aiengine@2.94.0
- @memberjunction/ai-prompts@2.94.0
- @memberjunction/actions-apollo@2.94.0
- @memberjunction/actions-bizapps-accounting@2.94.0
- @memberjunction/actions-bizapps-lms@2.94.0
- @memberjunction/actions-bizapps-social@2.94.0
- @memberjunction/core-actions@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/entity-communications-server@2.94.0
- @memberjunction/doc-utils@2.94.0
- @memberjunction/external-change-detection@2.94.0
- @memberjunction/graphql-dataprovider@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/data-context@2.94.0
- @memberjunction/queue@2.94.0
- @memberjunction/storage@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/templates@2.94.0
- @memberjunction/ai-vectors-pinecone@2.94.0
- @memberjunction/actions-bizapps-crm@2.94.0
- @memberjunction/data-context-server@2.94.0
- @memberjunction/ai@2.94.0
- @memberjunction/ai-anthropic@2.94.0
- @memberjunction/ai-cerebras@2.94.0
- @memberjunction/ai-groq@2.94.0
- @memberjunction/ai-lmstudio@2.94.0
- @memberjunction/ai-local-embeddings@2.94.0
- @memberjunction/ai-mistral@2.94.0
- @memberjunction/ai-ollama@2.94.0
- @memberjunction/ai-openai@2.94.0
- @memberjunction/ai-openrouter@2.94.0
- @memberjunction/core@2.94.0
- @memberjunction/global@2.94.0

## 2.93.0

### Minor Changes

- d0eaee2: migration
- b15b3cf: migration

### Patch Changes

- bfcd737: Refactoring and new AI functionality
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
- Updated dependencies [bfcd737]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/graphql-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-agents@2.93.0
  - @memberjunction/ai-agent-manager-actions@2.93.0
  - @memberjunction/ai-core-plus@2.93.0
  - @memberjunction/aiengine@2.93.0
  - @memberjunction/ai-prompts@2.93.0
  - @memberjunction/ai-vectors-pinecone@2.93.0
  - @memberjunction/actions-apollo@2.93.0
  - @memberjunction/actions-bizapps-accounting@2.93.0
  - @memberjunction/actions-bizapps-crm@2.93.0
  - @memberjunction/actions-bizapps-lms@2.93.0
  - @memberjunction/actions-bizapps-social@2.93.0
  - @memberjunction/core-actions@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/entity-communications-server@2.93.0
  - @memberjunction/doc-utils@2.93.0
  - @memberjunction/external-change-detection@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/data-context@2.93.0
  - @memberjunction/queue@2.93.0
  - @memberjunction/storage@2.93.0
  - @memberjunction/skip-types@2.93.0
  - @memberjunction/templates@2.93.0
  - @memberjunction/data-context-server@2.93.0
  - @memberjunction/ai@2.93.0
  - @memberjunction/ai-anthropic@2.93.0
  - @memberjunction/ai-cerebras@2.93.0
  - @memberjunction/ai-groq@2.93.0
  - @memberjunction/ai-lmstudio@2.93.0
  - @memberjunction/ai-local-embeddings@2.93.0
  - @memberjunction/ai-mistral@2.93.0
  - @memberjunction/ai-ollama@2.93.0
  - @memberjunction/ai-openai@2.93.0
  - @memberjunction/ai-openrouter@2.93.0
  - @memberjunction/global@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [5161d9f]
- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/ai-local-embeddings@2.92.0
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/skip-types@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/ai-agent-manager-actions@2.92.0
  - @memberjunction/ai-agents@2.92.0
  - @memberjunction/ai-core-plus@2.92.0
  - @memberjunction/aiengine@2.92.0
  - @memberjunction/ai-prompts@2.92.0
  - @memberjunction/ai-vectors-pinecone@2.92.0
  - @memberjunction/actions-apollo@2.92.0
  - @memberjunction/actions-bizapps-accounting@2.92.0
  - @memberjunction/actions-bizapps-crm@2.92.0
  - @memberjunction/actions-bizapps-lms@2.92.0
  - @memberjunction/actions-bizapps-social@2.92.0
  - @memberjunction/core-actions@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/entity-communications-server@2.92.0
  - @memberjunction/doc-utils@2.92.0
  - @memberjunction/external-change-detection@2.92.0
  - @memberjunction/graphql-dataprovider@2.92.0
  - @memberjunction/data-context@2.92.0
  - @memberjunction/queue@2.92.0
  - @memberjunction/storage@2.92.0
  - @memberjunction/templates@2.92.0
  - @memberjunction/data-context-server@2.92.0
  - @memberjunction/ai@2.92.0
  - @memberjunction/ai-anthropic@2.92.0
  - @memberjunction/ai-cerebras@2.92.0
  - @memberjunction/ai-groq@2.92.0
  - @memberjunction/ai-lmstudio@2.92.0
  - @memberjunction/ai-mistral@2.92.0
  - @memberjunction/ai-ollama@2.92.0
  - @memberjunction/ai-openai@2.92.0
  - @memberjunction/ai-openrouter@2.92.0
  - @memberjunction/global@2.92.0

## 2.91.0

### Minor Changes

- f703033: Implement extensible N-provider authentication architecture
  - Created shared authentication types in @memberjunction/core for use
    across frontend and backend
  - Refactored authentication to support multiple providers using MJGlobal
    ClassFactory pattern
  - Implemented dynamic provider discovery and registration without
    modifying core code
  - Added support for multiple concurrent auth providers via authProviders
    array configuration
  - Replaced static method with cleaner property pattern for Angular
    provider dependencies
  - Eliminated code duplication and removed unused configuration methods
  - Maintained full backward compatibility with existing auth
    implementations

  This enables teams to add custom authentication providers (SAML,
  proprietary SSO, etc.)
  without forking or modifying the core authentication modules.

- 6476d74: migrations

### Patch Changes

- 6891a01: Pass StartRow parameter through RunView resolver chain for pagination.
- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/ai-local-embeddings@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/ai-agent-manager-actions@2.91.0
  - @memberjunction/ai-agents@2.91.0
  - @memberjunction/ai-core-plus@2.91.0
  - @memberjunction/aiengine@2.91.0
  - @memberjunction/ai-prompts@2.91.0
  - @memberjunction/ai-vectors-pinecone@2.91.0
  - @memberjunction/actions-apollo@2.91.0
  - @memberjunction/actions-bizapps-accounting@2.91.0
  - @memberjunction/actions-bizapps-crm@2.91.0
  - @memberjunction/actions-bizapps-lms@2.91.0
  - @memberjunction/actions-bizapps-social@2.91.0
  - @memberjunction/core-actions@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/entity-communications-server@2.91.0
  - @memberjunction/doc-utils@2.91.0
  - @memberjunction/external-change-detection@2.91.0
  - @memberjunction/graphql-dataprovider@2.91.0
  - @memberjunction/data-context@2.91.0
  - @memberjunction/queue@2.91.0
  - @memberjunction/storage@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/skip-types@2.91.0
  - @memberjunction/templates@2.91.0
  - @memberjunction/data-context-server@2.91.0
  - @memberjunction/ai@2.91.0
  - @memberjunction/ai-anthropic@2.91.0
  - @memberjunction/ai-cerebras@2.91.0
  - @memberjunction/ai-groq@2.91.0
  - @memberjunction/ai-lmstudio@2.91.0
  - @memberjunction/ai-mistral@2.91.0
  - @memberjunction/ai-ollama@2.91.0
  - @memberjunction/ai-openai@2.91.0
  - @memberjunction/ai-openrouter@2.91.0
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
  - @memberjunction/skip-types@2.90.0
  - @memberjunction/ai-agents@2.90.0
  - @memberjunction/ai-prompts@2.90.0
  - @memberjunction/ai-vectors-pinecone@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/queue@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/templates@2.90.0
  - @memberjunction/ai-agent-manager-actions@2.90.0
  - @memberjunction/ai-core-plus@2.90.0
  - @memberjunction/actions-apollo@2.90.0
  - @memberjunction/actions-bizapps-accounting@2.90.0
  - @memberjunction/actions-bizapps-crm@2.90.0
  - @memberjunction/actions-bizapps-lms@2.90.0
  - @memberjunction/actions-bizapps-social@2.90.0
  - @memberjunction/core-actions@2.90.0
  - @memberjunction/entity-communications-server@2.90.0
  - @memberjunction/doc-utils@2.90.0
  - @memberjunction/external-change-detection@2.90.0
  - @memberjunction/graphql-dataprovider@2.90.0
  - @memberjunction/data-context@2.90.0
  - @memberjunction/storage@2.90.0
  - @memberjunction/data-context-server@2.90.0
  - @memberjunction/ai@2.90.0
  - @memberjunction/ai-anthropic@2.90.0
  - @memberjunction/ai-cerebras@2.90.0
  - @memberjunction/ai-groq@2.90.0
  - @memberjunction/ai-lmstudio@2.90.0
  - @memberjunction/ai-local-embeddings@2.90.0
  - @memberjunction/ai-mistral@2.90.0
  - @memberjunction/ai-ollama@2.90.0
  - @memberjunction/ai-openai@2.90.0
  - @memberjunction/ai-openrouter@2.90.0
  - @memberjunction/global@2.90.0

## 2.89.0

### Patch Changes

- 34d456e: Patch issues with GraphQLClientUser creating and running queries.
- 604ef0c: tweaks to mutation/graphql client
- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
- Updated dependencies [604ef0c]
  - @memberjunction/ai-core-plus@2.89.0
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/graphql-dataprovider@2.89.0
  - @memberjunction/ai-agents@2.89.0
  - @memberjunction/aiengine@2.89.0
  - @memberjunction/ai-prompts@2.89.0
  - @memberjunction/core-actions@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/ai-agent-manager-actions@2.89.0
  - @memberjunction/actions-apollo@2.89.0
  - @memberjunction/actions-bizapps-accounting@2.89.0
  - @memberjunction/actions-bizapps-lms@2.89.0
  - @memberjunction/actions-bizapps-social@2.89.0
  - @memberjunction/entity-communications-server@2.89.0
  - @memberjunction/doc-utils@2.89.0
  - @memberjunction/external-change-detection@2.89.0
  - @memberjunction/data-context@2.89.0
  - @memberjunction/queue@2.89.0
  - @memberjunction/storage@2.89.0
  - @memberjunction/templates@2.89.0
  - @memberjunction/ai-vectors-pinecone@2.89.0
  - @memberjunction/actions-bizapps-crm@2.89.0
  - @memberjunction/data-context-server@2.89.0
  - @memberjunction/skip-types@2.89.0
  - @memberjunction/ai@2.89.0
  - @memberjunction/ai-anthropic@2.89.0
  - @memberjunction/ai-cerebras@2.89.0
  - @memberjunction/ai-groq@2.89.0
  - @memberjunction/ai-lmstudio@2.89.0
  - @memberjunction/ai-local-embeddings@2.89.0
  - @memberjunction/ai-mistral@2.89.0
  - @memberjunction/ai-ollama@2.89.0
  - @memberjunction/ai-openai@2.89.0
  - @memberjunction/ai-openrouter@2.89.0
  - @memberjunction/core@2.89.0
  - @memberjunction/global@2.89.0

## 2.88.0

### Patch Changes

- 56257ed: Fix RunView pagination implementation
  - Added StartRow parameter support for server-side pagination
  - Fixed SQL generation to prevent TOP and OFFSET/FETCH conflicts
  - Improved total row count calculation for paginated queries
  - Ensures proper parameter passing through GraphQL to SQL layer

  Fixes issue where pagination parameters were lost in the RunView processing chain, preventing proper
  server-side pagination from working.

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/graphql-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/external-change-detection@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/ai-agent-manager-actions@2.88.0
  - @memberjunction/ai-agents@2.88.0
  - @memberjunction/ai-core-plus@2.88.0
  - @memberjunction/aiengine@2.88.0
  - @memberjunction/ai-prompts@2.88.0
  - @memberjunction/actions-apollo@2.88.0
  - @memberjunction/actions-bizapps-accounting@2.88.0
  - @memberjunction/actions-bizapps-lms@2.88.0
  - @memberjunction/actions-bizapps-social@2.88.0
  - @memberjunction/core-actions@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/entity-communications-server@2.88.0
  - @memberjunction/doc-utils@2.88.0
  - @memberjunction/data-context@2.88.0
  - @memberjunction/queue@2.88.0
  - @memberjunction/storage@2.88.0
  - @memberjunction/templates@2.88.0
  - @memberjunction/ai-vectors-pinecone@2.88.0
  - @memberjunction/actions-bizapps-crm@2.88.0
  - @memberjunction/data-context-server@2.88.0
  - @memberjunction/skip-types@2.88.0
  - @memberjunction/ai@2.88.0
  - @memberjunction/ai-anthropic@2.88.0
  - @memberjunction/ai-cerebras@2.88.0
  - @memberjunction/ai-groq@2.88.0
  - @memberjunction/ai-lmstudio@2.88.0
  - @memberjunction/ai-local-embeddings@2.88.0
  - @memberjunction/ai-mistral@2.88.0
  - @memberjunction/ai-ollama@2.88.0
  - @memberjunction/ai-openai@2.88.0
  - @memberjunction/ai-openrouter@2.88.0
  - @memberjunction/core@2.88.0
  - @memberjunction/global@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-agent-manager-actions@2.87.0
  - @memberjunction/ai-agents@2.87.0
  - @memberjunction/ai-core-plus@2.87.0
  - @memberjunction/aiengine@2.87.0
  - @memberjunction/ai-prompts@2.87.0
  - @memberjunction/ai-vectors-pinecone@2.87.0
  - @memberjunction/actions-apollo@2.87.0
  - @memberjunction/actions-bizapps-accounting@2.87.0
  - @memberjunction/actions-bizapps-crm@2.87.0
  - @memberjunction/actions-bizapps-lms@2.87.0
  - @memberjunction/actions-bizapps-social@2.87.0
  - @memberjunction/core-actions@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/entity-communications-server@2.87.0
  - @memberjunction/doc-utils@2.87.0
  - @memberjunction/external-change-detection@2.87.0
  - @memberjunction/graphql-dataprovider@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/data-context@2.87.0
  - @memberjunction/queue@2.87.0
  - @memberjunction/storage@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/skip-types@2.87.0
  - @memberjunction/templates@2.87.0
  - @memberjunction/data-context-server@2.87.0
  - @memberjunction/ai@2.87.0
  - @memberjunction/ai-anthropic@2.87.0
  - @memberjunction/ai-cerebras@2.87.0
  - @memberjunction/ai-groq@2.87.0
  - @memberjunction/ai-lmstudio@2.87.0
  - @memberjunction/ai-local-embeddings@2.87.0
  - @memberjunction/ai-mistral@2.87.0
  - @memberjunction/ai-ollama@2.87.0
  - @memberjunction/ai-openai@2.87.0
  - @memberjunction/ai-openrouter@2.87.0
  - @memberjunction/global@2.87.0

## 2.86.0

### Patch Changes

- 8846ccc: Add SkipQueryEntityInfo type to track entity-query relationships
  - Added new SkipQueryEntityInfo type to represent entities referenced by queries
  - Includes detection method tracking (AI vs Manual) and confidence scores
  - Updated SkipQueryInfo to include optional entities array
  - Implemented population of entities in AskSkipResolver's BuildSkipQueries method
  - Helps Skip better understand which entities are involved in each query

- Updated dependencies [8846ccc]
- Updated dependencies [7dd2409]
  - @memberjunction/skip-types@2.86.0
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/ai-agent-manager-actions@2.86.0
  - @memberjunction/ai-agents@2.86.0
  - @memberjunction/ai-core-plus@2.86.0
  - @memberjunction/aiengine@2.86.0
  - @memberjunction/ai-prompts@2.86.0
  - @memberjunction/actions-apollo@2.86.0
  - @memberjunction/actions-bizapps-accounting@2.86.0
  - @memberjunction/actions-bizapps-lms@2.86.0
  - @memberjunction/actions-bizapps-social@2.86.0
  - @memberjunction/core-actions@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/entity-communications-server@2.86.0
  - @memberjunction/doc-utils@2.86.0
  - @memberjunction/external-change-detection@2.86.0
  - @memberjunction/graphql-dataprovider@2.86.0
  - @memberjunction/data-context@2.86.0
  - @memberjunction/queue@2.86.0
  - @memberjunction/storage@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/templates@2.86.0
  - @memberjunction/ai-vectors-pinecone@2.86.0
  - @memberjunction/actions-bizapps-crm@2.86.0
  - @memberjunction/data-context-server@2.86.0
  - @memberjunction/ai@2.86.0
  - @memberjunction/ai-anthropic@2.86.0
  - @memberjunction/ai-cerebras@2.86.0
  - @memberjunction/ai-groq@2.86.0
  - @memberjunction/ai-lmstudio@2.86.0
  - @memberjunction/ai-local-embeddings@2.86.0
  - @memberjunction/ai-mistral@2.86.0
  - @memberjunction/ai-ollama@2.86.0
  - @memberjunction/ai-openai@2.86.0
  - @memberjunction/ai-openrouter@2.86.0
  - @memberjunction/core@2.86.0
  - @memberjunction/global@2.86.0

## 2.85.0

### Minor Changes

- a96c1a7: migration

### Patch Changes

- Updated dependencies [a96c1a7]
- Updated dependencies [747455a]
  - @memberjunction/ai@2.85.0
  - @memberjunction/ai-lmstudio@2.85.0
  - @memberjunction/ai-ollama@2.85.0
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/skip-types@2.85.0
  - @memberjunction/ai-agents@2.85.0
  - @memberjunction/ai-core-plus@2.85.0
  - @memberjunction/aiengine@2.85.0
  - @memberjunction/ai-prompts@2.85.0
  - @memberjunction/ai-anthropic@2.85.0
  - @memberjunction/ai-cerebras@2.85.0
  - @memberjunction/ai-groq@2.85.0
  - @memberjunction/ai-local-embeddings@2.85.0
  - @memberjunction/ai-mistral@2.85.0
  - @memberjunction/ai-openai@2.85.0
  - @memberjunction/ai-openrouter@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/queue@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/templates@2.85.0
  - @memberjunction/ai-agent-manager-actions@2.85.0
  - @memberjunction/actions-apollo@2.85.0
  - @memberjunction/actions-bizapps-accounting@2.85.0
  - @memberjunction/actions-bizapps-lms@2.85.0
  - @memberjunction/actions-bizapps-social@2.85.0
  - @memberjunction/core-actions@2.85.0
  - @memberjunction/entity-communications-server@2.85.0
  - @memberjunction/doc-utils@2.85.0
  - @memberjunction/external-change-detection@2.85.0
  - @memberjunction/graphql-dataprovider@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/data-context@2.85.0
  - @memberjunction/storage@2.85.0
  - @memberjunction/ai-vectors-pinecone@2.85.0
  - @memberjunction/actions-bizapps-crm@2.85.0
  - @memberjunction/data-context-server@2.85.0
  - @memberjunction/core@2.85.0
  - @memberjunction/global@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [75badca]
- Updated dependencies [0b9d691]
- Updated dependencies [25e3697]
  - @memberjunction/ai-openai@2.84.0
  - @memberjunction/graphql-dataprovider@2.84.0
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/ai-agent-manager-actions@2.84.0
  - @memberjunction/ai-agents@2.84.0
  - @memberjunction/ai-core-plus@2.84.0
  - @memberjunction/aiengine@2.84.0
  - @memberjunction/ai-prompts@2.84.0
  - @memberjunction/ai-vectors-pinecone@2.84.0
  - @memberjunction/actions-apollo@2.84.0
  - @memberjunction/actions-bizapps-accounting@2.84.0
  - @memberjunction/actions-bizapps-crm@2.84.0
  - @memberjunction/actions-bizapps-lms@2.84.0
  - @memberjunction/actions-bizapps-social@2.84.0
  - @memberjunction/core-actions@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/entity-communications-server@2.84.0
  - @memberjunction/doc-utils@2.84.0
  - @memberjunction/external-change-detection@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/data-context@2.84.0
  - @memberjunction/queue@2.84.0
  - @memberjunction/storage@2.84.0
  - @memberjunction/skip-types@2.84.0
  - @memberjunction/templates@2.84.0
  - @memberjunction/data-context-server@2.84.0
  - @memberjunction/ai@2.84.0
  - @memberjunction/ai-anthropic@2.84.0
  - @memberjunction/ai-cerebras@2.84.0
  - @memberjunction/ai-groq@2.84.0
  - @memberjunction/ai-mistral@2.84.0
  - @memberjunction/global@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
- Updated dependencies [1eebeda]
  - @memberjunction/core@2.83.0
  - @memberjunction/ai-agents@2.83.0
  - @memberjunction/aiengine@2.83.0
  - @memberjunction/ai-groq@2.83.0
  - @memberjunction/ai-agent-manager-actions@2.83.0
  - @memberjunction/ai-core-plus@2.83.0
  - @memberjunction/ai-prompts@2.83.0
  - @memberjunction/ai-vectors-pinecone@2.83.0
  - @memberjunction/actions-apollo@2.83.0
  - @memberjunction/actions-bizapps-accounting@2.83.0
  - @memberjunction/actions-bizapps-crm@2.83.0
  - @memberjunction/actions-bizapps-lms@2.83.0
  - @memberjunction/actions-bizapps-social@2.83.0
  - @memberjunction/core-actions@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/entity-communications-server@2.83.0
  - @memberjunction/doc-utils@2.83.0
  - @memberjunction/external-change-detection@2.83.0
  - @memberjunction/graphql-dataprovider@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/data-context@2.83.0
  - @memberjunction/queue@2.83.0
  - @memberjunction/storage@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/skip-types@2.83.0
  - @memberjunction/templates@2.83.0
  - @memberjunction/data-context-server@2.83.0
  - @memberjunction/ai@2.83.0
  - @memberjunction/ai-anthropic@2.83.0
  - @memberjunction/ai-cerebras@2.83.0
  - @memberjunction/ai-mistral@2.83.0
  - @memberjunction/ai-openai@2.83.0
  - @memberjunction/global@2.83.0

## 2.82.0

### Patch Changes

- c35f869: Fix: Remove non-existent ComputationEnabled field from Query operations
  - Removed ComputationEnabled field from GraphQL mutations (CreateQuerySystemUser and UpdateQuerySystemUser) in GraphQLSystemUserClient
  - Removed ComputationEnabled from QueryField TypeScript interface
  - Fixed CreateQueryResolver to not set ComputationEnabled when mapping query fields
  - This fixes GraphQL validation errors when creating or updating queries

- Updated dependencies [c35f869]
- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/graphql-dataprovider@2.82.0
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-agents@2.82.0
  - @memberjunction/ai-core-plus@2.82.0
  - @memberjunction/ai-prompts@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/ai-agent-manager-actions@2.82.0
  - @memberjunction/aiengine@2.82.0
  - @memberjunction/actions-apollo@2.82.0
  - @memberjunction/actions-bizapps-accounting@2.82.0
  - @memberjunction/actions-bizapps-lms@2.82.0
  - @memberjunction/actions-bizapps-social@2.82.0
  - @memberjunction/core-actions@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/entity-communications-server@2.82.0
  - @memberjunction/doc-utils@2.82.0
  - @memberjunction/external-change-detection@2.82.0
  - @memberjunction/data-context@2.82.0
  - @memberjunction/queue@2.82.0
  - @memberjunction/storage@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/templates@2.82.0
  - @memberjunction/ai-vectors-pinecone@2.82.0
  - @memberjunction/actions-bizapps-crm@2.82.0
  - @memberjunction/data-context-server@2.82.0
  - @memberjunction/skip-types@2.82.0
  - @memberjunction/ai@2.82.0
  - @memberjunction/ai-anthropic@2.82.0
  - @memberjunction/ai-cerebras@2.82.0
  - @memberjunction/ai-groq@2.82.0
  - @memberjunction/ai-mistral@2.82.0
  - @memberjunction/ai-openai@2.82.0
  - @memberjunction/core@2.82.0
  - @memberjunction/global@2.82.0

## 2.81.0

### Minor Changes

- 971c5d4: feat: implement query audit logging and TTL-based caching

  Add comprehensive audit logging and caching capabilities to the
  MemberJunction Query system:
  - Add ForceAuditLog and AuditLogDescription parameters to RunQuery for
    granular audit control
  - Implement TTL-based result caching with LRU eviction strategy for
    improved performance
  - Add cache configuration columns to Query and QueryCategory entities
  - Support category-level cache configuration inheritance
  - Update GraphQL resolvers to handle new audit and cache fields
  - Refactor RunQuery method into logical helper methods for better
    maintainability
  - Follow established RunView pattern for fire-and-forget audit logging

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

- Updated dependencies [42a6954]
- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/ai-agents@2.81.0
  - @memberjunction/core-actions@2.81.0
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/ai-agent-manager-actions@2.81.0
  - @memberjunction/ai-core-plus@2.81.0
  - @memberjunction/aiengine@2.81.0
  - @memberjunction/ai-prompts@2.81.0
  - @memberjunction/ai-vectors-pinecone@2.81.0
  - @memberjunction/actions-apollo@2.81.0
  - @memberjunction/actions-bizapps-accounting@2.81.0
  - @memberjunction/actions-bizapps-crm@2.81.0
  - @memberjunction/actions-bizapps-lms@2.81.0
  - @memberjunction/actions-bizapps-social@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/entity-communications-server@2.81.0
  - @memberjunction/doc-utils@2.81.0
  - @memberjunction/external-change-detection@2.81.0
  - @memberjunction/graphql-dataprovider@2.81.0
  - @memberjunction/data-context@2.81.0
  - @memberjunction/queue@2.81.0
  - @memberjunction/storage@2.81.0
  - @memberjunction/skip-types@2.81.0
  - @memberjunction/templates@2.81.0
  - @memberjunction/data-context-server@2.81.0
  - @memberjunction/ai@2.81.0
  - @memberjunction/ai-anthropic@2.81.0
  - @memberjunction/ai-cerebras@2.81.0
  - @memberjunction/ai-groq@2.81.0
  - @memberjunction/ai-mistral@2.81.0
  - @memberjunction/ai-openai@2.81.0
  - @memberjunction/global@2.81.0

## 2.80.1

### Patch Changes

- f049852: Add imports and dependency from @memberjunction/apollo-actions to MJServer
  - @memberjunction/ai-agent-manager-actions@2.80.1
  - @memberjunction/ai-agents@2.80.1
  - @memberjunction/ai@2.80.1
  - @memberjunction/ai-core-plus@2.80.1
  - @memberjunction/aiengine@2.80.1
  - @memberjunction/ai-prompts@2.80.1
  - @memberjunction/ai-anthropic@2.80.1
  - @memberjunction/ai-cerebras@2.80.1
  - @memberjunction/ai-groq@2.80.1
  - @memberjunction/ai-mistral@2.80.1
  - @memberjunction/ai-openai@2.80.1
  - @memberjunction/ai-vectors-pinecone@2.80.1
  - @memberjunction/actions-apollo@2.80.1
  - @memberjunction/actions-bizapps-accounting@2.80.1
  - @memberjunction/actions-bizapps-crm@2.80.1
  - @memberjunction/actions-bizapps-lms@2.80.1
  - @memberjunction/actions-bizapps-social@2.80.1
  - @memberjunction/core-actions@2.80.1
  - @memberjunction/actions@2.80.1
  - @memberjunction/entity-communications-server@2.80.1
  - @memberjunction/doc-utils@2.80.1
  - @memberjunction/external-change-detection@2.80.1
  - @memberjunction/graphql-dataprovider@2.80.1
  - @memberjunction/core@2.80.1
  - @memberjunction/core-entities@2.80.1
  - @memberjunction/core-entities-server@2.80.1
  - @memberjunction/data-context@2.80.1
  - @memberjunction/data-context-server@2.80.1
  - @memberjunction/global@2.80.1
  - @memberjunction/queue@2.80.1
  - @memberjunction/storage@2.80.1
  - @memberjunction/sqlserver-dataprovider@2.80.1
  - @memberjunction/skip-types@2.80.1
  - @memberjunction/templates@2.80.1

## 2.80.0

### Patch Changes

- 44a749c: updated system client
- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [44a749c]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/graphql-dataprovider@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/core-actions@2.80.0
  - @memberjunction/ai-agent-manager-actions@2.80.0
  - @memberjunction/ai-agents@2.80.0
  - @memberjunction/ai-core-plus@2.80.0
  - @memberjunction/aiengine@2.80.0
  - @memberjunction/ai-prompts@2.80.0
  - @memberjunction/ai-vectors-pinecone@2.80.0
  - @memberjunction/actions-bizapps-accounting@2.80.0
  - @memberjunction/actions-bizapps-crm@2.80.0
  - @memberjunction/actions-bizapps-lms@2.80.0
  - @memberjunction/actions-bizapps-social@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/entity-communications-server@2.80.0
  - @memberjunction/doc-utils@2.80.0
  - @memberjunction/external-change-detection@2.80.0
  - @memberjunction/data-context@2.80.0
  - @memberjunction/queue@2.80.0
  - @memberjunction/storage@2.80.0
  - @memberjunction/skip-types@2.80.0
  - @memberjunction/templates@2.80.0
  - @memberjunction/data-context-server@2.80.0
  - @memberjunction/ai@2.80.0
  - @memberjunction/ai-anthropic@2.80.0
  - @memberjunction/ai-cerebras@2.80.0
  - @memberjunction/ai-groq@2.80.0
  - @memberjunction/ai-mistral@2.80.0
  - @memberjunction/ai-openai@2.80.0
  - @memberjunction/global@2.80.0

## 2.79.0

### Patch Changes

- ddb84c4: fix: Add error handling to CreateQuerySystemUser resolver to prevent
  server crashes
  - Wrap Query Categories entity creation in try/catch block
  - Add null check after GetEntityObject call
  - Improve error messages with actual error details
  - Prevents "Entity Query Categories not found" from killing MJAPI
    process

- Updated dependencies [4bf2634]
- Updated dependencies [907e73f]
- Updated dependencies [db0e5ed]
- Updated dependencies [bad1a60]
  - @memberjunction/ai-agents@2.79.0
  - @memberjunction/ai-prompts@2.79.0
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/global@2.79.0
  - @memberjunction/ai@2.79.0
  - @memberjunction/ai-core-plus@2.79.0
  - @memberjunction/ai-anthropic@2.79.0
  - @memberjunction/ai-groq@2.79.0
  - @memberjunction/ai-mistral@2.79.0
  - @memberjunction/ai-openai@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/ai-agent-manager-actions@2.79.0
  - @memberjunction/aiengine@2.79.0
  - @memberjunction/actions-bizapps-accounting@2.79.0
  - @memberjunction/actions-bizapps-lms@2.79.0
  - @memberjunction/actions-bizapps-social@2.79.0
  - @memberjunction/core-actions@2.79.0
  - @memberjunction/entity-communications-server@2.79.0
  - @memberjunction/doc-utils@2.79.0
  - @memberjunction/external-change-detection@2.79.0
  - @memberjunction/graphql-dataprovider@2.79.0
  - @memberjunction/data-context@2.79.0
  - @memberjunction/queue@2.79.0
  - @memberjunction/storage@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/templates@2.79.0
  - @memberjunction/ai-cerebras@2.79.0
  - @memberjunction/ai-vectors-pinecone@2.79.0
  - @memberjunction/actions-bizapps-crm@2.79.0
  - @memberjunction/core@2.79.0
  - @memberjunction/data-context-server@2.79.0
  - @memberjunction/skip-types@2.79.0

## 2.78.0

### Patch Changes

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai-agents@2.78.0
  - @memberjunction/ai@2.78.0
  - @memberjunction/ai-prompts@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ai-core-plus@2.78.0
  - @memberjunction/aiengine@2.78.0
  - @memberjunction/ai-anthropic@2.78.0
  - @memberjunction/ai-cerebras@2.78.0
  - @memberjunction/ai-groq@2.78.0
  - @memberjunction/ai-mistral@2.78.0
  - @memberjunction/ai-openai@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/queue@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/templates@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/ai-agent-manager-actions@2.78.0
  - @memberjunction/actions-bizapps-accounting@2.78.0
  - @memberjunction/actions-bizapps-lms@2.78.0
  - @memberjunction/actions-bizapps-social@2.78.0
  - @memberjunction/core-actions@2.78.0
  - @memberjunction/entity-communications-server@2.78.0
  - @memberjunction/doc-utils@2.78.0
  - @memberjunction/external-change-detection@2.78.0
  - @memberjunction/graphql-dataprovider@2.78.0
  - @memberjunction/data-context@2.78.0
  - @memberjunction/storage@2.78.0
  - @memberjunction/ai-vectors-pinecone@2.78.0
  - @memberjunction/actions-bizapps-crm@2.78.0
  - @memberjunction/data-context-server@2.78.0
  - @memberjunction/skip-types@2.78.0
  - @memberjunction/core@2.78.0
  - @memberjunction/global@2.78.0

## 2.77.0

### Minor Changes

- d8f14a2: significant changes in all of these
- c91269e: migration file for permissions driving minor bump

### Patch Changes

- ba11eea: bug fix
- Updated dependencies [476a458]
- Updated dependencies [d8f14a2]
- Updated dependencies [8ee0d86]
- Updated dependencies [c91269e]
  - @memberjunction/sqlserver-dataprovider@2.77.0
  - @memberjunction/core@2.77.0
  - @memberjunction/graphql-dataprovider@2.77.0
  - @memberjunction/core-entities@2.77.0
  - @memberjunction/external-change-detection@2.77.0
  - @memberjunction/core-entities-server@2.77.0
  - @memberjunction/ai-agent-manager-actions@2.77.0
  - @memberjunction/ai-agents@2.77.0
  - @memberjunction/ai-core-plus@2.77.0
  - @memberjunction/aiengine@2.77.0
  - @memberjunction/ai-prompts@2.77.0
  - @memberjunction/ai-vectors-pinecone@2.77.0
  - @memberjunction/actions-bizapps-accounting@2.77.0
  - @memberjunction/actions-bizapps-crm@2.77.0
  - @memberjunction/actions-bizapps-lms@2.77.0
  - @memberjunction/actions-bizapps-social@2.77.0
  - @memberjunction/core-actions@2.77.0
  - @memberjunction/actions@2.77.0
  - @memberjunction/entity-communications-server@2.77.0
  - @memberjunction/doc-utils@2.77.0
  - @memberjunction/data-context@2.77.0
  - @memberjunction/queue@2.77.0
  - @memberjunction/storage@2.77.0
  - @memberjunction/skip-types@2.77.0
  - @memberjunction/templates@2.77.0
  - @memberjunction/data-context-server@2.77.0
  - @memberjunction/ai@2.77.0
  - @memberjunction/ai-anthropic@2.77.0
  - @memberjunction/ai-cerebras@2.77.0
  - @memberjunction/ai-groq@2.77.0
  - @memberjunction/ai-mistral@2.77.0
  - @memberjunction/ai-openai@2.77.0
  - @memberjunction/global@2.77.0

## 2.76.0

### Patch Changes

- 087595d: feat: make DeleteQuery options parameter optional and refactor
  GraphQLSystemUserClient methods
  - Made options parameter optional in DeleteQuerySystemResolver with
    sensible defaults (SkipEntityAIActions: false, SkipEntityActions: false)
  - Refactored GraphQLSystemUserClient method names for better usability by
    removing redundant "SystemUser" suffix
  - Updated method signatures to use proper input types instead of
    individual parameters for better type safety
  - Added DeleteQuery method and missing TypeScript interfaces to
    GraphQLSystemUserClient

  The changes are marked as minor since they add new functionality
  (optional parameters, new method) while maintaining backward
  compatibility with existing method signatures.

- Updated dependencies [f1e5990]
- Updated dependencies [b9a94a9]
- Updated dependencies [4b27b3c]
- Updated dependencies [087595d]
- Updated dependencies [7dabb22]
- Updated dependencies [ffda243]
  - @memberjunction/graphql-dataprovider@2.76.0
  - @memberjunction/ai-agents@2.76.0
  - @memberjunction/core-entities@2.76.0
  - @memberjunction/core-entities-server@2.76.0
  - @memberjunction/core@2.76.0
  - @memberjunction/sqlserver-dataprovider@2.76.0
  - @memberjunction/ai-agent-manager-actions@2.76.0
  - @memberjunction/ai-core-plus@2.76.0
  - @memberjunction/aiengine@2.76.0
  - @memberjunction/ai-prompts@2.76.0
  - @memberjunction/actions-bizapps-accounting@2.76.0
  - @memberjunction/actions-bizapps-lms@2.76.0
  - @memberjunction/actions-bizapps-social@2.76.0
  - @memberjunction/core-actions@2.76.0
  - @memberjunction/actions@2.76.0
  - @memberjunction/entity-communications-server@2.76.0
  - @memberjunction/doc-utils@2.76.0
  - @memberjunction/external-change-detection@2.76.0
  - @memberjunction/data-context@2.76.0
  - @memberjunction/queue@2.76.0
  - @memberjunction/storage@2.76.0
  - @memberjunction/templates@2.76.0
  - @memberjunction/ai-vectors-pinecone@2.76.0
  - @memberjunction/actions-bizapps-crm@2.76.0
  - @memberjunction/skip-types@2.76.0
  - @memberjunction/data-context-server@2.76.0
  - @memberjunction/ai@2.76.0
  - @memberjunction/ai-anthropic@2.76.0
  - @memberjunction/ai-cerebras@2.76.0
  - @memberjunction/ai-groq@2.76.0
  - @memberjunction/ai-mistral@2.76.0
  - @memberjunction/ai-openai@2.76.0
  - @memberjunction/global@2.76.0

## 2.75.0

### Minor Changes

- 66640d6: This update brings the GraphQLSystemUserClient to feature parity with the
  standard GraphQLDataProvider by adding full Parameters support for
  templated queries, pagination capabilities, and the missing
  GetQueryDataByNameSystemUser resolver.

  Key Features:
  - Parameters support for templated queries (enabling AI cost calculations)
  - MaxRows and StartRow pagination support
  - Complete resolver coverage for system user operations
  - Fixed TypeScript compilation errors with missing TotalRowCount fields
  - Updated both GetQueryDataSystemUser and GetQueryDataByNameSystemUser
    methods with full parameter support
    - Added missing GetQueryDataByNameSystemUser resolver with proper
      @RequireSystemUser decoration
    - Fixed error handling cases to include required TotalRowCount field
    - Updated GraphQL query strings to include TotalRowCount and
      AppliedParameters fields

    This enables system user clients to leverage MemberJunction v2.74's
    templated query functionality, particularly important for AI cost tracking
    and other parameterized operations.

### Patch Changes

- Updated dependencies [9ccd145]
- Updated dependencies [0da7b51]
- Updated dependencies [66640d6]
- Updated dependencies [6a65fad]
  - @memberjunction/ai-prompts@2.75.0
  - @memberjunction/skip-types@2.75.0
  - @memberjunction/graphql-dataprovider@2.75.0
  - @memberjunction/ai-agents@2.75.0
  - @memberjunction/actions@2.75.0
  - @memberjunction/core-entities-server@2.75.0
  - @memberjunction/ai-agent-manager-actions@2.75.0
  - @memberjunction/actions-bizapps-accounting@2.75.0
  - @memberjunction/actions-bizapps-crm@2.75.0
  - @memberjunction/actions-bizapps-lms@2.75.0
  - @memberjunction/actions-bizapps-social@2.75.0
  - @memberjunction/core-actions@2.75.0
  - @memberjunction/sqlserver-dataprovider@2.75.0
  - @memberjunction/external-change-detection@2.75.0
  - @memberjunction/ai@2.75.0
  - @memberjunction/ai-core-plus@2.75.0
  - @memberjunction/aiengine@2.75.0
  - @memberjunction/ai-anthropic@2.75.0
  - @memberjunction/ai-cerebras@2.75.0
  - @memberjunction/ai-groq@2.75.0
  - @memberjunction/ai-mistral@2.75.0
  - @memberjunction/ai-openai@2.75.0
  - @memberjunction/ai-vectors-pinecone@2.75.0
  - @memberjunction/entity-communications-server@2.75.0
  - @memberjunction/doc-utils@2.75.0
  - @memberjunction/core@2.75.0
  - @memberjunction/core-entities@2.75.0
  - @memberjunction/data-context@2.75.0
  - @memberjunction/data-context-server@2.75.0
  - @memberjunction/global@2.75.0
  - @memberjunction/queue@2.75.0
  - @memberjunction/storage@2.75.0
  - @memberjunction/templates@2.75.0

## 2.74.0

### Patch Changes

- Updated dependencies [b70301e]
- Updated dependencies [9ff358d]
- Updated dependencies [d316670]
  - @memberjunction/core-entities@2.74.0
  - @memberjunction/core-entities-server@2.74.0
  - @memberjunction/ai-agents@2.74.0
  - @memberjunction/ai-prompts@2.74.0
  - @memberjunction/core@2.74.0
  - @memberjunction/ai-agent-manager-actions@2.74.0
  - @memberjunction/ai-core-plus@2.74.0
  - @memberjunction/aiengine@2.74.0
  - @memberjunction/actions-bizapps-accounting@2.74.0
  - @memberjunction/actions-bizapps-lms@2.74.0
  - @memberjunction/actions-bizapps-social@2.74.0
  - @memberjunction/core-actions@2.74.0
  - @memberjunction/actions@2.74.0
  - @memberjunction/entity-communications-server@2.74.0
  - @memberjunction/doc-utils@2.74.0
  - @memberjunction/external-change-detection@2.74.0
  - @memberjunction/graphql-dataprovider@2.74.0
  - @memberjunction/data-context@2.74.0
  - @memberjunction/queue@2.74.0
  - @memberjunction/storage@2.74.0
  - @memberjunction/sqlserver-dataprovider@2.74.0
  - @memberjunction/templates@2.74.0
  - @memberjunction/ai-vectors-pinecone@2.74.0
  - @memberjunction/actions-bizapps-crm@2.74.0
  - @memberjunction/skip-types@2.74.0
  - @memberjunction/data-context-server@2.74.0
  - @memberjunction/ai@2.74.0
  - @memberjunction/ai-anthropic@2.74.0
  - @memberjunction/ai-cerebras@2.74.0
  - @memberjunction/ai-groq@2.74.0
  - @memberjunction/ai-mistral@2.74.0
  - @memberjunction/ai-openai@2.74.0
  - @memberjunction/global@2.74.0

## 2.73.0

### Patch Changes

- 26c2b03: Added Load function to AIEngine package and call it from MJServer to prevent tree shaking.
- 4863660: - Replace error throwing with warning logging for entity save
  inconsistencies
  - Add ErrorLog table record creation for proper tracking and debugging
  - Maintain existing LogError functionality for immediate logging
  - Allow save operations to continue instead of being cancelled
  - Add structured logging with entity name, differences, and overlap
    details

  **Impact:**
  - Users can now successfully save records that previously failed due to
    inconsistent state
  - All inconsistencies are still logged for debugging purposes
  - No breaking changes to existing functionality

- Updated dependencies [26c2b03]
- Updated dependencies [eab6a48]
- Updated dependencies [e99336f]
- Updated dependencies [9801456]
- Updated dependencies [eebfb9a]
  - @memberjunction/aiengine@2.73.0
  - @memberjunction/ai-agents@2.73.0
  - @memberjunction/ai-prompts@2.73.0
  - @memberjunction/core-entities@2.73.0
  - @memberjunction/ai@2.73.0
  - @memberjunction/ai-vectors-pinecone@2.73.0
  - @memberjunction/actions@2.73.0
  - @memberjunction/core-entities-server@2.73.0
  - @memberjunction/queue@2.73.0
  - @memberjunction/sqlserver-dataprovider@2.73.0
  - @memberjunction/templates@2.73.0
  - @memberjunction/ai-agent-manager-actions@2.73.0
  - @memberjunction/ai-core-plus@2.73.0
  - @memberjunction/actions-bizapps-accounting@2.73.0
  - @memberjunction/actions-bizapps-lms@2.73.0
  - @memberjunction/actions-bizapps-social@2.73.0
  - @memberjunction/core-actions@2.73.0
  - @memberjunction/entity-communications-server@2.73.0
  - @memberjunction/doc-utils@2.73.0
  - @memberjunction/external-change-detection@2.73.0
  - @memberjunction/graphql-dataprovider@2.73.0
  - @memberjunction/data-context@2.73.0
  - @memberjunction/storage@2.73.0
  - @memberjunction/ai-anthropic@2.73.0
  - @memberjunction/ai-cerebras@2.73.0
  - @memberjunction/ai-groq@2.73.0
  - @memberjunction/ai-mistral@2.73.0
  - @memberjunction/ai-openai@2.73.0
  - @memberjunction/actions-bizapps-crm@2.73.0
  - @memberjunction/data-context-server@2.73.0
  - @memberjunction/skip-types@2.73.0
  - @memberjunction/core@2.73.0
  - @memberjunction/global@2.73.0

## 2.72.0

### Minor Changes

- 636b6ee: migration

### Patch Changes

- Updated dependencies [636b6ee]
- Updated dependencies [57375c3]
  - @memberjunction/core-entities@2.72.0
  - @memberjunction/ai-agents@2.72.0
  - @memberjunction/ai-agent-manager-actions@2.72.0
  - @memberjunction/ai-core-plus@2.72.0
  - @memberjunction/aiengine@2.72.0
  - @memberjunction/ai-prompts@2.72.0
  - @memberjunction/actions-bizapps-accounting@2.72.0
  - @memberjunction/actions-bizapps-lms@2.72.0
  - @memberjunction/actions-bizapps-social@2.72.0
  - @memberjunction/core-actions@2.72.0
  - @memberjunction/actions@2.72.0
  - @memberjunction/entity-communications-server@2.72.0
  - @memberjunction/doc-utils@2.72.0
  - @memberjunction/external-change-detection@2.72.0
  - @memberjunction/graphql-dataprovider@2.72.0
  - @memberjunction/core-entities-server@2.72.0
  - @memberjunction/data-context@2.72.0
  - @memberjunction/queue@2.72.0
  - @memberjunction/storage@2.72.0
  - @memberjunction/sqlserver-dataprovider@2.72.0
  - @memberjunction/templates@2.72.0
  - @memberjunction/ai-vectors-pinecone@2.72.0
  - @memberjunction/actions-bizapps-crm@2.72.0
  - @memberjunction/data-context-server@2.72.0
  - @memberjunction/skip-types@2.72.0
  - @memberjunction/ai@2.72.0
  - @memberjunction/ai-anthropic@2.72.0
  - @memberjunction/ai-cerebras@2.72.0
  - @memberjunction/ai-groq@2.72.0
  - @memberjunction/ai-mistral@2.72.0
  - @memberjunction/ai-openai@2.72.0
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
  - @memberjunction/ai-agent-manager-actions@2.71.0
  - @memberjunction/ai@2.71.0
  - @memberjunction/ai-core-plus@2.71.0
  - @memberjunction/aiengine@2.71.0
  - @memberjunction/ai-prompts@2.71.0
  - @memberjunction/ai-anthropic@2.71.0
  - @memberjunction/ai-cerebras@2.71.0
  - @memberjunction/ai-groq@2.71.0
  - @memberjunction/ai-mistral@2.71.0
  - @memberjunction/ai-openai@2.71.0
  - @memberjunction/ai-vectors-pinecone@2.71.0
  - @memberjunction/actions-bizapps-accounting@2.71.0
  - @memberjunction/actions-bizapps-crm@2.71.0
  - @memberjunction/actions-bizapps-lms@2.71.0
  - @memberjunction/actions-bizapps-social@2.71.0
  - @memberjunction/core-actions@2.71.0
  - @memberjunction/actions@2.71.0
  - @memberjunction/entity-communications-server@2.71.0
  - @memberjunction/doc-utils@2.71.0
  - @memberjunction/external-change-detection@2.71.0
  - @memberjunction/graphql-dataprovider@2.71.0
  - @memberjunction/core@2.71.0
  - @memberjunction/core-entities@2.71.0
  - @memberjunction/core-entities-server@2.71.0
  - @memberjunction/data-context@2.71.0
  - @memberjunction/data-context-server@2.71.0
  - @memberjunction/queue@2.71.0
  - @memberjunction/storage@2.71.0
  - @memberjunction/sqlserver-dataprovider@2.71.0
  - @memberjunction/skip-types@2.71.0
  - @memberjunction/templates@2.71.0

## 2.70.0

### Patch Changes

- Updated dependencies [6f74409]
- Updated dependencies [c9d86cd]
  - @memberjunction/global@2.70.0
  - @memberjunction/ai-agents@2.70.0
  - @memberjunction/ai-core-plus@2.70.0
  - @memberjunction/ai-prompts@2.70.0
  - @memberjunction/skip-types@2.70.0
  - @memberjunction/ai-agent-manager-actions@2.70.0
  - @memberjunction/ai@2.70.0
  - @memberjunction/aiengine@2.70.0
  - @memberjunction/ai-anthropic@2.70.0
  - @memberjunction/ai-cerebras@2.70.0
  - @memberjunction/ai-groq@2.70.0
  - @memberjunction/ai-mistral@2.70.0
  - @memberjunction/ai-openai@2.70.0
  - @memberjunction/ai-vectors-pinecone@2.70.0
  - @memberjunction/actions-bizapps-accounting@2.70.0
  - @memberjunction/actions-bizapps-crm@2.70.0
  - @memberjunction/actions-bizapps-lms@2.70.0
  - @memberjunction/actions-bizapps-social@2.70.0
  - @memberjunction/core-actions@2.70.0
  - @memberjunction/actions@2.70.0
  - @memberjunction/entity-communications-server@2.70.0
  - @memberjunction/doc-utils@2.70.0
  - @memberjunction/external-change-detection@2.70.0
  - @memberjunction/graphql-dataprovider@2.70.0
  - @memberjunction/core@2.70.0
  - @memberjunction/core-entities@2.70.0
  - @memberjunction/core-entities-server@2.70.0
  - @memberjunction/data-context@2.70.0
  - @memberjunction/data-context-server@2.70.0
  - @memberjunction/queue@2.70.0
  - @memberjunction/storage@2.70.0
  - @memberjunction/sqlserver-dataprovider@2.70.0
  - @memberjunction/templates@2.70.0

## 2.69.1

### Patch Changes

- Updated dependencies [2aebdf5]
  - @memberjunction/core@2.69.1
  - @memberjunction/ai-agent-manager-actions@2.69.1
  - @memberjunction/ai-agents@2.69.1
  - @memberjunction/ai-core-plus@2.69.1
  - @memberjunction/aiengine@2.69.1
  - @memberjunction/ai-prompts@2.69.1
  - @memberjunction/ai-vectors-pinecone@2.69.1
  - @memberjunction/actions-bizapps-accounting@2.69.1
  - @memberjunction/actions-bizapps-crm@2.69.1
  - @memberjunction/actions-bizapps-lms@2.69.1
  - @memberjunction/actions-bizapps-social@2.69.1
  - @memberjunction/core-actions@2.69.1
  - @memberjunction/actions@2.69.1
  - @memberjunction/entity-communications-server@2.69.1
  - @memberjunction/doc-utils@2.69.1
  - @memberjunction/external-change-detection@2.69.1
  - @memberjunction/graphql-dataprovider@2.69.1
  - @memberjunction/core-entities@2.69.1
  - @memberjunction/core-entities-server@2.69.1
  - @memberjunction/data-context@2.69.1
  - @memberjunction/queue@2.69.1
  - @memberjunction/storage@2.69.1
  - @memberjunction/sqlserver-dataprovider@2.69.1
  - @memberjunction/skip-types@2.69.1
  - @memberjunction/templates@2.69.1
  - @memberjunction/data-context-server@2.69.1
  - @memberjunction/ai@2.69.1
  - @memberjunction/ai-anthropic@2.69.1
  - @memberjunction/ai-cerebras@2.69.1
  - @memberjunction/ai-groq@2.69.1
  - @memberjunction/ai-mistral@2.69.1
  - @memberjunction/ai-openai@2.69.1
  - @memberjunction/global@2.69.1

## 2.69.0

### Patch Changes

- Updated dependencies [79e8509]
- Updated dependencies [b4a92ae]
  - @memberjunction/ai-agents@2.69.0
  - @memberjunction/ai-prompts@2.69.0
  - @memberjunction/core@2.69.0
  - @memberjunction/global@2.69.0
  - @memberjunction/actions@2.69.0
  - @memberjunction/core-entities-server@2.69.0
  - @memberjunction/ai-agent-manager-actions@2.69.0
  - @memberjunction/ai-core-plus@2.69.0
  - @memberjunction/aiengine@2.69.0
  - @memberjunction/ai-vectors-pinecone@2.69.0
  - @memberjunction/actions-bizapps-accounting@2.69.0
  - @memberjunction/actions-bizapps-crm@2.69.0
  - @memberjunction/actions-bizapps-lms@2.69.0
  - @memberjunction/actions-bizapps-social@2.69.0
  - @memberjunction/core-actions@2.69.0
  - @memberjunction/entity-communications-server@2.69.0
  - @memberjunction/doc-utils@2.69.0
  - @memberjunction/external-change-detection@2.69.0
  - @memberjunction/graphql-dataprovider@2.69.0
  - @memberjunction/core-entities@2.69.0
  - @memberjunction/data-context@2.69.0
  - @memberjunction/queue@2.69.0
  - @memberjunction/storage@2.69.0
  - @memberjunction/sqlserver-dataprovider@2.69.0
  - @memberjunction/skip-types@2.69.0
  - @memberjunction/templates@2.69.0
  - @memberjunction/ai@2.69.0
  - @memberjunction/ai-anthropic@2.69.0
  - @memberjunction/ai-cerebras@2.69.0
  - @memberjunction/ai-groq@2.69.0
  - @memberjunction/ai-mistral@2.69.0
  - @memberjunction/ai-openai@2.69.0
  - @memberjunction/data-context-server@2.69.0

## 2.68.0

### Patch Changes

- 799982f: Fix AI prompt cost calculations by loading BaseAIEngine during server
  initialization.

  AI prompt runs were not calculating costs because price unit type
  calculators weren't being registered in the ClassFactory system. This
  fix ensures the BaseAIEngine module loads properly, enabling automatic
  cost calculation based on token usage and model pricing configurations.

- Updated dependencies [a6b43d0]
- Updated dependencies [6fa0b2d]
- Updated dependencies [f9625d0]
- Updated dependencies [9fac8a4]
- Updated dependencies [b10b7e6]
- Updated dependencies [a0ed038]
- Updated dependencies [0f38a61]
- Updated dependencies [61c6572]
  - @memberjunction/sqlserver-dataprovider@2.68.0
  - @memberjunction/ai-prompts@2.68.0
  - @memberjunction/ai-agents@2.68.0
  - @memberjunction/core@2.68.0
  - @memberjunction/skip-types@2.68.0
  - @memberjunction/core-entities-server@2.68.0
  - @memberjunction/external-change-detection@2.68.0
  - @memberjunction/actions@2.68.0
  - @memberjunction/ai-agent-manager-actions@2.68.0
  - @memberjunction/ai-core-plus@2.68.0
  - @memberjunction/aiengine@2.68.0
  - @memberjunction/ai-vectors-pinecone@2.68.0
  - @memberjunction/actions-bizapps-accounting@2.68.0
  - @memberjunction/actions-bizapps-crm@2.68.0
  - @memberjunction/actions-bizapps-lms@2.68.0
  - @memberjunction/actions-bizapps-social@2.68.0
  - @memberjunction/core-actions@2.68.0
  - @memberjunction/entity-communications-server@2.68.0
  - @memberjunction/doc-utils@2.68.0
  - @memberjunction/graphql-dataprovider@2.68.0
  - @memberjunction/core-entities@2.68.0
  - @memberjunction/data-context@2.68.0
  - @memberjunction/queue@2.68.0
  - @memberjunction/storage@2.68.0
  - @memberjunction/templates@2.68.0
  - @memberjunction/data-context-server@2.68.0
  - @memberjunction/ai@2.68.0
  - @memberjunction/ai-anthropic@2.68.0
  - @memberjunction/ai-cerebras@2.68.0
  - @memberjunction/ai-groq@2.68.0
  - @memberjunction/ai-mistral@2.68.0
  - @memberjunction/ai-openai@2.68.0
  - @memberjunction/global@2.68.0

## 2.67.0

### Patch Changes

- 1057060: Log config file
- Updated dependencies [1fbfc26]
  - @memberjunction/sqlserver-dataprovider@2.67.0
  - @memberjunction/external-change-detection@2.67.0
  - @memberjunction/core-entities-server@2.67.0
  - @memberjunction/core-actions@2.67.0
  - @memberjunction/ai-agent-manager-actions@2.67.0
  - @memberjunction/ai-agents@2.67.0
  - @memberjunction/ai@2.67.0
  - @memberjunction/ai-core-plus@2.67.0
  - @memberjunction/aiengine@2.67.0
  - @memberjunction/ai-prompts@2.67.0
  - @memberjunction/ai-anthropic@2.67.0
  - @memberjunction/ai-cerebras@2.67.0
  - @memberjunction/ai-groq@2.67.0
  - @memberjunction/ai-mistral@2.67.0
  - @memberjunction/ai-openai@2.67.0
  - @memberjunction/ai-vectors-pinecone@2.67.0
  - @memberjunction/actions-bizapps-accounting@2.67.0
  - @memberjunction/actions-bizapps-crm@2.67.0
  - @memberjunction/actions-bizapps-lms@2.67.0
  - @memberjunction/actions-bizapps-social@2.67.0
  - @memberjunction/actions@2.67.0
  - @memberjunction/entity-communications-server@2.67.0
  - @memberjunction/doc-utils@2.67.0
  - @memberjunction/graphql-dataprovider@2.67.0
  - @memberjunction/core@2.67.0
  - @memberjunction/core-entities@2.67.0
  - @memberjunction/data-context@2.67.0
  - @memberjunction/data-context-server@2.67.0
  - @memberjunction/global@2.67.0
  - @memberjunction/queue@2.67.0
  - @memberjunction/storage@2.67.0
  - @memberjunction/skip-types@2.67.0
  - @memberjunction/templates@2.67.0

## 2.66.0

### Minor Changes

- 7e22e3e: Child Generated Actions - completed implementation!

### Patch Changes

- Updated dependencies [8d3d322]
- Updated dependencies [1be2d4c]
- Updated dependencies [7e22e3e]
- Updated dependencies [a4f3631]
- Updated dependencies [22c1340]
  - @memberjunction/ai-agents@2.66.0
  - @memberjunction/core-actions@2.66.0
  - @memberjunction/actions@2.66.0
  - @memberjunction/core-entities-server@2.66.0
  - @memberjunction/skip-types@2.66.0
  - @memberjunction/ai-agent-manager-actions@2.66.0
  - @memberjunction/ai-core-plus@2.66.0
  - @memberjunction/aiengine@2.66.0
  - @memberjunction/actions-bizapps-lms@2.66.0
  - @memberjunction/actions-bizapps-social@2.66.0
  - @memberjunction/graphql-dataprovider@2.66.0
  - @memberjunction/actions-bizapps-accounting@2.66.0
  - @memberjunction/actions-bizapps-crm@2.66.0
  - @memberjunction/sqlserver-dataprovider@2.66.0
  - @memberjunction/ai-prompts@2.66.0
  - @memberjunction/ai-vectors-pinecone@2.66.0
  - @memberjunction/queue@2.66.0
  - @memberjunction/templates@2.66.0
  - @memberjunction/external-change-detection@2.66.0
  - @memberjunction/entity-communications-server@2.66.0
  - @memberjunction/ai@2.66.0
  - @memberjunction/ai-anthropic@2.66.0
  - @memberjunction/ai-cerebras@2.66.0
  - @memberjunction/ai-groq@2.66.0
  - @memberjunction/ai-mistral@2.66.0
  - @memberjunction/ai-openai@2.66.0
  - @memberjunction/doc-utils@2.66.0
  - @memberjunction/core@2.66.0
  - @memberjunction/core-entities@2.66.0
  - @memberjunction/data-context@2.66.0
  - @memberjunction/data-context-server@2.66.0
  - @memberjunction/global@2.66.0
  - @memberjunction/storage@2.66.0

## 2.65.0

### Patch Changes

- 2fab5e6: fix MaxRows parameter
- Updated dependencies [1d034b7]
- Updated dependencies [619488f]
- Updated dependencies [b029c5d]
  - @memberjunction/ai-agents@2.65.0
  - @memberjunction/ai@2.65.0
  - @memberjunction/ai-core-plus@2.65.0
  - @memberjunction/global@2.65.0
  - @memberjunction/sqlserver-dataprovider@2.65.0
  - @memberjunction/core-entities@2.65.0
  - @memberjunction/aiengine@2.65.0
  - @memberjunction/ai-prompts@2.65.0
  - @memberjunction/ai-anthropic@2.65.0
  - @memberjunction/ai-cerebras@2.65.0
  - @memberjunction/ai-groq@2.65.0
  - @memberjunction/ai-mistral@2.65.0
  - @memberjunction/ai-openai@2.65.0
  - @memberjunction/actions@2.65.0
  - @memberjunction/queue@2.65.0
  - @memberjunction/templates@2.65.0
  - @memberjunction/core-actions@2.65.0
  - @memberjunction/core-entities-server@2.65.0
  - @memberjunction/ai-agent-manager-actions@2.65.0
  - @memberjunction/ai-vectors-pinecone@2.65.0
  - @memberjunction/actions-bizapps-accounting@2.65.0
  - @memberjunction/actions-bizapps-crm@2.65.0
  - @memberjunction/actions-bizapps-lms@2.65.0
  - @memberjunction/actions-bizapps-social@2.65.0
  - @memberjunction/entity-communications-server@2.65.0
  - @memberjunction/doc-utils@2.65.0
  - @memberjunction/external-change-detection@2.65.0
  - @memberjunction/graphql-dataprovider@2.65.0
  - @memberjunction/core@2.65.0
  - @memberjunction/data-context@2.65.0
  - @memberjunction/data-context-server@2.65.0
  - @memberjunction/storage@2.65.0
  - @memberjunction/skip-types@2.65.0

## 2.64.0

### Minor Changes

- e775f2b: Found bug in metadata extraction from SQL Server, fixed and migration to capture changes for 2.64.0

### Patch Changes

- Updated dependencies [e775f2b]
  - @memberjunction/core-entities@2.64.0
  - @memberjunction/core-entities-server@2.64.0
  - @memberjunction/skip-types@2.64.0
  - @memberjunction/ai-agent-manager-actions@2.64.0
  - @memberjunction/ai-agents@2.64.0
  - @memberjunction/ai-core-plus@2.64.0
  - @memberjunction/aiengine@2.64.0
  - @memberjunction/ai-prompts@2.64.0
  - @memberjunction/actions-bizapps-accounting@2.64.0
  - @memberjunction/actions-bizapps-lms@2.64.0
  - @memberjunction/actions-bizapps-social@2.64.0
  - @memberjunction/core-actions@2.64.0
  - @memberjunction/actions@2.64.0
  - @memberjunction/entity-communications-server@2.64.0
  - @memberjunction/doc-utils@2.64.0
  - @memberjunction/external-change-detection@2.64.0
  - @memberjunction/graphql-dataprovider@2.64.0
  - @memberjunction/data-context@2.64.0
  - @memberjunction/queue@2.64.0
  - @memberjunction/storage@2.64.0
  - @memberjunction/sqlserver-dataprovider@2.64.0
  - @memberjunction/templates@2.64.0
  - @memberjunction/ai-vectors-pinecone@2.64.0
  - @memberjunction/actions-bizapps-crm@2.64.0
  - @memberjunction/data-context-server@2.64.0
  - @memberjunction/ai@2.64.0
  - @memberjunction/ai-anthropic@2.64.0
  - @memberjunction/ai-cerebras@2.64.0
  - @memberjunction/ai-groq@2.64.0
  - @memberjunction/ai-mistral@2.64.0
  - @memberjunction/ai-openai@2.64.0
  - @memberjunction/core@2.64.0
  - @memberjunction/global@2.64.0

## 2.63.1

### Patch Changes

- Updated dependencies [59e2c4b]
  - @memberjunction/global@2.63.1
  - @memberjunction/ai-agent-manager-actions@2.63.1
  - @memberjunction/ai-agents@2.63.1
  - @memberjunction/ai@2.63.1
  - @memberjunction/ai-core-plus@2.63.1
  - @memberjunction/aiengine@2.63.1
  - @memberjunction/ai-prompts@2.63.1
  - @memberjunction/ai-anthropic@2.63.1
  - @memberjunction/ai-cerebras@2.63.1
  - @memberjunction/ai-groq@2.63.1
  - @memberjunction/ai-mistral@2.63.1
  - @memberjunction/ai-openai@2.63.1
  - @memberjunction/ai-vectors-pinecone@2.63.1
  - @memberjunction/actions-bizapps-accounting@2.63.1
  - @memberjunction/actions-bizapps-crm@2.63.1
  - @memberjunction/actions-bizapps-lms@2.63.1
  - @memberjunction/actions-bizapps-social@2.63.1
  - @memberjunction/core-actions@2.63.1
  - @memberjunction/actions@2.63.1
  - @memberjunction/entity-communications-server@2.63.1
  - @memberjunction/doc-utils@2.63.1
  - @memberjunction/external-change-detection@2.63.1
  - @memberjunction/graphql-dataprovider@2.63.1
  - @memberjunction/core@2.63.1
  - @memberjunction/core-entities@2.63.1
  - @memberjunction/core-entities-server@2.63.1
  - @memberjunction/data-context@2.63.1
  - @memberjunction/data-context-server@2.63.1
  - @memberjunction/queue@2.63.1
  - @memberjunction/storage@2.63.1
  - @memberjunction/sqlserver-dataprovider@2.63.1
  - @memberjunction/templates@2.63.1
  - @memberjunction/skip-types@2.63.1

## 2.63.0

### Minor Changes

- 28e8a85: Migration included to modify the AIAgentRun table, so minor bump

### Patch Changes

- Updated dependencies [28e8a85]
  - @memberjunction/ai-agents@2.63.0
  - @memberjunction/ai-core-plus@2.63.0
  - @memberjunction/core-entities@2.63.0
  - @memberjunction/aiengine@2.63.0
  - @memberjunction/ai-prompts@2.63.0
  - @memberjunction/core-actions@2.63.0
  - @memberjunction/actions@2.63.0
  - @memberjunction/core-entities-server@2.63.0
  - @memberjunction/ai-agent-manager-actions@2.63.0
  - @memberjunction/actions-bizapps-accounting@2.63.0
  - @memberjunction/actions-bizapps-lms@2.63.0
  - @memberjunction/actions-bizapps-social@2.63.0
  - @memberjunction/entity-communications-server@2.63.0
  - @memberjunction/doc-utils@2.63.0
  - @memberjunction/external-change-detection@2.63.0
  - @memberjunction/graphql-dataprovider@2.63.0
  - @memberjunction/data-context@2.63.0
  - @memberjunction/queue@2.63.0
  - @memberjunction/storage@2.63.0
  - @memberjunction/sqlserver-dataprovider@2.63.0
  - @memberjunction/skip-types@2.63.0
  - @memberjunction/templates@2.63.0
  - @memberjunction/ai-vectors-pinecone@2.63.0
  - @memberjunction/actions-bizapps-crm@2.63.0
  - @memberjunction/data-context-server@2.63.0
  - @memberjunction/ai@2.63.0
  - @memberjunction/ai-anthropic@2.63.0
  - @memberjunction/ai-cerebras@2.63.0
  - @memberjunction/ai-groq@2.63.0
  - @memberjunction/ai-mistral@2.63.0
  - @memberjunction/ai-openai@2.63.0
  - @memberjunction/core@2.63.0
  - @memberjunction/global@2.63.0

## 2.62.0

### Patch Changes

- Updated dependencies [4a4b488]
- Updated dependencies [c995603]
  - @memberjunction/ai-prompts@2.62.0
  - @memberjunction/ai@2.62.0
  - @memberjunction/ai-core-plus@2.62.0
  - @memberjunction/core-entities@2.62.0
  - @memberjunction/ai-agents@2.62.0
  - @memberjunction/actions@2.62.0
  - @memberjunction/core-entities-server@2.62.0
  - @memberjunction/aiengine@2.62.0
  - @memberjunction/ai-anthropic@2.62.0
  - @memberjunction/ai-cerebras@2.62.0
  - @memberjunction/ai-groq@2.62.0
  - @memberjunction/ai-mistral@2.62.0
  - @memberjunction/ai-openai@2.62.0
  - @memberjunction/queue@2.62.0
  - @memberjunction/sqlserver-dataprovider@2.62.0
  - @memberjunction/templates@2.62.0
  - @memberjunction/core-actions@2.62.0
  - @memberjunction/ai-agent-manager-actions@2.62.0
  - @memberjunction/entity-communications-server@2.62.0
  - @memberjunction/doc-utils@2.62.0
  - @memberjunction/external-change-detection@2.62.0
  - @memberjunction/graphql-dataprovider@2.62.0
  - @memberjunction/data-context@2.62.0
  - @memberjunction/storage@2.62.0
  - @memberjunction/skip-types@2.62.0
  - @memberjunction/ai-vectors-pinecone@2.62.0
  - @memberjunction/data-context-server@2.62.0
  - @memberjunction/core@2.62.0
  - @memberjunction/global@2.62.0

## 2.61.0

### Minor Changes

- 51b2b47: Improvements to AI Agents and Added Social Actions

### Patch Changes

- Updated dependencies [51b2b47]
  - @memberjunction/ai-agents@2.61.0
  - @memberjunction/ai-core-plus@2.61.0
  - @memberjunction/actions@2.61.0
  - @memberjunction/aiengine@2.61.0
  - @memberjunction/ai-prompts@2.61.0
  - @memberjunction/core-actions@2.61.0
  - @memberjunction/core-entities-server@2.61.0
  - @memberjunction/ai-agent-manager-actions@2.61.0
  - @memberjunction/sqlserver-dataprovider@2.61.0
  - @memberjunction/ai-vectors-pinecone@2.61.0
  - @memberjunction/queue@2.61.0
  - @memberjunction/templates@2.61.0
  - @memberjunction/external-change-detection@2.61.0
  - @memberjunction/entity-communications-server@2.61.0
  - @memberjunction/ai@2.61.0
  - @memberjunction/ai-anthropic@2.61.0
  - @memberjunction/ai-cerebras@2.61.0
  - @memberjunction/ai-groq@2.61.0
  - @memberjunction/ai-mistral@2.61.0
  - @memberjunction/ai-openai@2.61.0
  - @memberjunction/doc-utils@2.61.0
  - @memberjunction/graphql-dataprovider@2.61.0
  - @memberjunction/core@2.61.0
  - @memberjunction/core-entities@2.61.0
  - @memberjunction/data-context@2.61.0
  - @memberjunction/data-context-server@2.61.0
  - @memberjunction/global@2.61.0
  - @memberjunction/storage@2.61.0
  - @memberjunction/skip-types@2.61.0

## 2.60.0

### Minor Changes

- e30ee12: migrations

### Patch Changes

- Updated dependencies [bb46c63]
- Updated dependencies [b5fa80a]
- Updated dependencies [e30ee12]
- Updated dependencies [e512e4e]
  - @memberjunction/ai-core-plus@2.60.0
  - @memberjunction/core@2.60.0
  - @memberjunction/ai-agents@2.60.0
  - @memberjunction/core-entities@2.60.0
  - @memberjunction/core-entities-server@2.60.0
  - @memberjunction/ai-prompts@2.60.0
  - @memberjunction/aiengine@2.60.0
  - @memberjunction/core-actions@2.60.0
  - @memberjunction/actions@2.60.0
  - @memberjunction/ai-agent-manager-actions@2.60.0
  - @memberjunction/ai-vectors-pinecone@2.60.0
  - @memberjunction/entity-communications-server@2.60.0
  - @memberjunction/doc-utils@2.60.0
  - @memberjunction/external-change-detection@2.60.0
  - @memberjunction/graphql-dataprovider@2.60.0
  - @memberjunction/data-context@2.60.0
  - @memberjunction/queue@2.60.0
  - @memberjunction/storage@2.60.0
  - @memberjunction/sqlserver-dataprovider@2.60.0
  - @memberjunction/templates@2.60.0
  - @memberjunction/skip-types@2.60.0
  - @memberjunction/data-context-server@2.60.0
  - @memberjunction/ai@2.60.0
  - @memberjunction/ai-anthropic@2.60.0
  - @memberjunction/ai-cerebras@2.60.0
  - @memberjunction/ai-groq@2.60.0
  - @memberjunction/ai-mistral@2.60.0
  - @memberjunction/ai-openai@2.60.0
  - @memberjunction/global@2.60.0

## 2.59.0

### Patch Changes

- Updated dependencies [008fb65]
- Updated dependencies [2d8913a]
  - @memberjunction/ai-agents@2.59.0
  - @memberjunction/ai-agent-manager-actions@2.59.0
  - @memberjunction/ai@2.59.0
  - @memberjunction/ai-core-plus@2.59.0
  - @memberjunction/aiengine@2.59.0
  - @memberjunction/ai-prompts@2.59.0
  - @memberjunction/ai-anthropic@2.59.0
  - @memberjunction/ai-cerebras@2.59.0
  - @memberjunction/ai-groq@2.59.0
  - @memberjunction/ai-mistral@2.59.0
  - @memberjunction/ai-openai@2.59.0
  - @memberjunction/ai-vectors-pinecone@2.59.0
  - @memberjunction/core-actions@2.59.0
  - @memberjunction/actions@2.59.0
  - @memberjunction/entity-communications-server@2.59.0
  - @memberjunction/doc-utils@2.59.0
  - @memberjunction/external-change-detection@2.59.0
  - @memberjunction/graphql-dataprovider@2.59.0
  - @memberjunction/core@2.59.0
  - @memberjunction/core-entities@2.59.0
  - @memberjunction/core-entities-server@2.59.0
  - @memberjunction/data-context@2.59.0
  - @memberjunction/data-context-server@2.59.0
  - @memberjunction/global@2.59.0
  - @memberjunction/queue@2.59.0
  - @memberjunction/storage@2.59.0
  - @memberjunction/sqlserver-dataprovider@2.59.0
  - @memberjunction/skip-types@2.59.0
  - @memberjunction/templates@2.59.0

## 2.58.0

### Minor Changes

- db88416: migrations

### Patch Changes

- Updated dependencies [def26fe]
- Updated dependencies [db88416]
  - @memberjunction/core@2.58.0
  - @memberjunction/sqlserver-dataprovider@2.58.0
  - @memberjunction/ai@2.58.0
  - @memberjunction/ai-core-plus@2.58.0
  - @memberjunction/ai-prompts@2.58.0
  - @memberjunction/ai-cerebras@2.58.0
  - @memberjunction/ai-groq@2.58.0
  - @memberjunction/skip-types@2.58.0
  - @memberjunction/ai-agent-manager-actions@2.58.0
  - @memberjunction/ai-agents@2.58.0
  - @memberjunction/aiengine@2.58.0
  - @memberjunction/ai-vectors-pinecone@2.58.0
  - @memberjunction/core-actions@2.58.0
  - @memberjunction/actions@2.58.0
  - @memberjunction/entity-communications-server@2.58.0
  - @memberjunction/doc-utils@2.58.0
  - @memberjunction/external-change-detection@2.58.0
  - @memberjunction/graphql-dataprovider@2.58.0
  - @memberjunction/core-entities@2.58.0
  - @memberjunction/core-entities-server@2.58.0
  - @memberjunction/data-context@2.58.0
  - @memberjunction/queue@2.58.0
  - @memberjunction/storage@2.58.0
  - @memberjunction/templates@2.58.0
  - @memberjunction/ai-anthropic@2.58.0
  - @memberjunction/ai-mistral@2.58.0
  - @memberjunction/ai-openai@2.58.0
  - @memberjunction/data-context-server@2.58.0
  - @memberjunction/global@2.58.0

## 2.57.0

### Minor Changes

- d68d3cf: fix: increase File ContentType column length to 255 characters
  - Updated database migration to increase ContentType column from 50 to 255 characters
  - Fixed FileResolver to properly handle file creation with updated entity
  - This allows for longer MIME type strings that were previously truncated

- 0ba485f: various bug fixes

### Patch Changes

- Updated dependencies [0ba485f]
  - @memberjunction/core@2.57.0
  - @memberjunction/core-entities@2.57.0
  - @memberjunction/core-entities-server@2.57.0
  - @memberjunction/global@2.57.0
  - @memberjunction/sqlserver-dataprovider@2.57.0
  - @memberjunction/ai-agent-manager-actions@2.57.0
  - @memberjunction/ai-agents@2.57.0
  - @memberjunction/aiengine@2.57.0
  - @memberjunction/ai-prompts@2.57.0
  - @memberjunction/ai-vectors-pinecone@2.57.0
  - @memberjunction/core-actions@2.57.0
  - @memberjunction/actions@2.57.0
  - @memberjunction/entity-communications-server@2.57.0
  - @memberjunction/doc-utils@2.57.0
  - @memberjunction/external-change-detection@2.57.0
  - @memberjunction/graphql-dataprovider@2.57.0
  - @memberjunction/data-context@2.57.0
  - @memberjunction/queue@2.57.0
  - @memberjunction/storage@2.57.0
  - @memberjunction/templates@2.57.0
  - @memberjunction/ai@2.57.0
  - @memberjunction/skip-types@2.57.0
  - @memberjunction/ai-mistral@2.57.0
  - @memberjunction/ai-openai@2.57.0
  - @memberjunction/data-context-server@2.57.0

## 2.56.0

### Minor Changes

- bf24cae: Various

### Patch Changes

- Updated dependencies [bf24cae]
  - @memberjunction/ai-agents@2.56.0
  - @memberjunction/ai-agent-manager-actions@2.56.0
  - @memberjunction/core-actions@2.56.0
  - @memberjunction/actions@2.56.0
  - @memberjunction/core-entities@2.56.0
  - @memberjunction/core-entities-server@2.56.0
  - @memberjunction/sqlserver-dataprovider@2.56.0
  - @memberjunction/aiengine@2.56.0
  - @memberjunction/ai-prompts@2.56.0
  - @memberjunction/entity-communications-server@2.56.0
  - @memberjunction/doc-utils@2.56.0
  - @memberjunction/external-change-detection@2.56.0
  - @memberjunction/graphql-dataprovider@2.56.0
  - @memberjunction/data-context@2.56.0
  - @memberjunction/queue@2.56.0
  - @memberjunction/storage@2.56.0
  - @memberjunction/skip-types@2.56.0
  - @memberjunction/templates@2.56.0
  - @memberjunction/ai-vectors-pinecone@2.56.0
  - @memberjunction/data-context-server@2.56.0
  - @memberjunction/ai@2.56.0
  - @memberjunction/ai-mistral@2.56.0
  - @memberjunction/ai-openai@2.56.0
  - @memberjunction/core@2.56.0
  - @memberjunction/global@2.56.0

## 2.55.0

### Patch Changes

- Updated dependencies [c3a49ff]
- Updated dependencies [659f892]
- Updated dependencies [967bd1d]
- Updated dependencies [f672320]
  - @memberjunction/ai-agents@2.55.0
  - @memberjunction/ai@2.55.0
  - @memberjunction/ai-agent-manager-actions@2.55.0
  - @memberjunction/sqlserver-dataprovider@2.55.0
  - @memberjunction/aiengine@2.55.0
  - @memberjunction/core-entities@2.55.0
  - @memberjunction/core-actions@2.55.0
  - @memberjunction/ai-prompts@2.55.0
  - @memberjunction/ai-mistral@2.55.0
  - @memberjunction/ai-openai@2.55.0
  - @memberjunction/actions@2.55.0
  - @memberjunction/queue@2.55.0
  - @memberjunction/templates@2.55.0
  - @memberjunction/external-change-detection@2.55.0
  - @memberjunction/core-entities-server@2.55.0
  - @memberjunction/ai-vectors-pinecone@2.55.0
  - @memberjunction/entity-communications-server@2.55.0
  - @memberjunction/doc-utils@2.55.0
  - @memberjunction/graphql-dataprovider@2.55.0
  - @memberjunction/data-context@2.55.0
  - @memberjunction/storage@2.55.0
  - @memberjunction/skip-types@2.55.0
  - @memberjunction/data-context-server@2.55.0
  - @memberjunction/core@2.55.0
  - @memberjunction/global@2.55.0

## 2.54.0

### Patch Changes

- Updated dependencies [20f424d]
- Updated dependencies [a6f553e]
- Updated dependencies [81913a6]
- Updated dependencies [c96d6dd]
- Updated dependencies [dfca664]
- Updated dependencies [0f6e995]
- Updated dependencies [e267cc4]
- Updated dependencies [08b032c]
- Updated dependencies [1273b07]
- Updated dependencies [98ef1f7]
- Updated dependencies [5e2cfa1]
- Updated dependencies [0046359]
- Updated dependencies [91dd7d8]
  - @memberjunction/core@2.54.0
  - @memberjunction/ai-agents@2.54.0
  - @memberjunction/aiengine@2.54.0
  - @memberjunction/ai-prompts@2.54.0
  - @memberjunction/sqlserver-dataprovider@2.54.0
  - @memberjunction/ai-vectors-pinecone@2.54.0
  - @memberjunction/core-actions@2.54.0
  - @memberjunction/actions@2.54.0
  - @memberjunction/entity-communications-server@2.54.0
  - @memberjunction/doc-utils@2.54.0
  - @memberjunction/external-change-detection@2.54.0
  - @memberjunction/graphql-dataprovider@2.54.0
  - @memberjunction/core-entities@2.54.0
  - @memberjunction/core-entities-server@2.54.0
  - @memberjunction/data-context@2.54.0
  - @memberjunction/queue@2.54.0
  - @memberjunction/storage@2.54.0
  - @memberjunction/templates@2.54.0
  - @memberjunction/skip-types@2.54.0
  - @memberjunction/data-context-server@2.54.0
  - @memberjunction/ai@2.54.0
  - @memberjunction/ai-mistral@2.54.0
  - @memberjunction/ai-openai@2.54.0
  - @memberjunction/global@2.54.0

## 2.53.0

### Patch Changes

- 720aa19: Add system user GraphQL resolvers for RunView and Query operations
- Updated dependencies [bddc4ea]
- Updated dependencies [720aa19]
- Updated dependencies [390f587]
- Updated dependencies [b5560c0]
  - @memberjunction/core-actions@2.53.0
  - @memberjunction/core@2.53.0
  - @memberjunction/core-entities@2.53.0
  - @memberjunction/graphql-dataprovider@2.53.0
  - @memberjunction/actions@2.53.0
  - @memberjunction/templates@2.53.0
  - @memberjunction/ai-agents@2.53.0
  - @memberjunction/aiengine@2.53.0
  - @memberjunction/ai-prompts@2.53.0
  - @memberjunction/ai-vectors-pinecone@2.53.0
  - @memberjunction/entity-communications-server@2.53.0
  - @memberjunction/doc-utils@2.53.0
  - @memberjunction/external-change-detection@2.53.0
  - @memberjunction/core-entities-server@2.53.0
  - @memberjunction/data-context@2.53.0
  - @memberjunction/queue@2.53.0
  - @memberjunction/storage@2.53.0
  - @memberjunction/sqlserver-dataprovider@2.53.0
  - @memberjunction/skip-types@2.53.0
  - @memberjunction/data-context-server@2.53.0
  - @memberjunction/ai@2.53.0
  - @memberjunction/ai-mistral@2.53.0
  - @memberjunction/ai-openai@2.53.0
  - @memberjunction/global@2.53.0

## 2.52.0

### Patch Changes

- Updated dependencies [e926106]
- Updated dependencies [760e844]
  - @memberjunction/ai@2.52.0
  - @memberjunction/aiengine@2.52.0
  - @memberjunction/ai-mistral@2.52.0
  - @memberjunction/ai-openai@2.52.0
  - @memberjunction/ai-vectors-pinecone@2.52.0
  - @memberjunction/core@2.52.0
  - @memberjunction/core-entities@2.52.0
  - @memberjunction/ai-agents@2.52.0
  - @memberjunction/actions@2.52.0
  - @memberjunction/ai-prompts@2.52.0
  - @memberjunction/queue@2.52.0
  - @memberjunction/sqlserver-dataprovider@2.52.0
  - @memberjunction/templates@2.52.0
  - @memberjunction/core-entities-server@2.52.0
  - @memberjunction/core-actions@2.52.0
  - @memberjunction/entity-communications-server@2.52.0
  - @memberjunction/doc-utils@2.52.0
  - @memberjunction/external-change-detection@2.52.0
  - @memberjunction/graphql-dataprovider@2.52.0
  - @memberjunction/data-context@2.52.0
  - @memberjunction/storage@2.52.0
  - @memberjunction/skip-types@2.52.0
  - @memberjunction/data-context-server@2.52.0
  - @memberjunction/global@2.52.0

## 2.51.0

### Patch Changes

- Updated dependencies [4a79606]
- Updated dependencies [faf513c]
- Updated dependencies [7a9b88e]
- Updated dependencies [53f8167]
- Updated dependencies [0ddb438]
  - @memberjunction/ai-agents@2.51.0
  - @memberjunction/ai@2.51.0
  - @memberjunction/aiengine@2.51.0
  - @memberjunction/ai-prompts@2.51.0
  - @memberjunction/core-entities-server@2.51.0
  - @memberjunction/core-actions@2.51.0
  - @memberjunction/core@2.51.0
  - @memberjunction/core-entities@2.51.0
  - @memberjunction/actions@2.51.0
  - @memberjunction/ai-mistral@2.51.0
  - @memberjunction/ai-openai@2.51.0
  - @memberjunction/queue@2.51.0
  - @memberjunction/sqlserver-dataprovider@2.51.0
  - @memberjunction/templates@2.51.0
  - @memberjunction/ai-vectors-pinecone@2.51.0
  - @memberjunction/entity-communications-server@2.51.0
  - @memberjunction/doc-utils@2.51.0
  - @memberjunction/external-change-detection@2.51.0
  - @memberjunction/graphql-dataprovider@2.51.0
  - @memberjunction/data-context@2.51.0
  - @memberjunction/storage@2.51.0
  - @memberjunction/skip-types@2.51.0
  - @memberjunction/data-context-server@2.51.0
  - @memberjunction/global@2.51.0

## 2.50.0

### Minor Changes

- 099e4bb: Add missing dependency and add migration to filter constraint

### Patch Changes

- @memberjunction/ai-agents@2.50.0
- @memberjunction/ai@2.50.0
- @memberjunction/aiengine@2.50.0
- @memberjunction/ai-prompts@2.50.0
- @memberjunction/ai-mistral@2.50.0
- @memberjunction/ai-openai@2.50.0
- @memberjunction/ai-vectors-pinecone@2.50.0
- @memberjunction/core-actions@2.50.0
- @memberjunction/actions@2.50.0
- @memberjunction/entity-communications-server@2.50.0
- @memberjunction/doc-utils@2.50.0
- @memberjunction/external-change-detection@2.50.0
- @memberjunction/graphql-dataprovider@2.50.0
- @memberjunction/core@2.50.0
- @memberjunction/core-entities@2.50.0
- @memberjunction/core-entities-server@2.50.0
- @memberjunction/data-context@2.50.0
- @memberjunction/data-context-server@2.50.0
- @memberjunction/global@2.50.0
- @memberjunction/queue@2.50.0
- @memberjunction/storage@2.50.0
- @memberjunction/sqlserver-dataprovider@2.50.0
- @memberjunction/skip-types@2.50.0
- @memberjunction/templates@2.50.0

## 2.49.0

### Minor Changes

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
  - @memberjunction/core-entities-server@2.49.0
  - @memberjunction/global@2.49.0
  - @memberjunction/sqlserver-dataprovider@2.49.0
  - @memberjunction/core-actions@2.49.0
  - @memberjunction/actions@2.49.0
  - @memberjunction/ai@2.49.0
  - @memberjunction/aiengine@2.49.0
  - @memberjunction/ai-prompts@2.49.0
  - @memberjunction/ai-mistral@2.49.0
  - @memberjunction/ai-openai@2.49.0
  - @memberjunction/ai-vectors-pinecone@2.49.0
  - @memberjunction/entity-communications-server@2.49.0
  - @memberjunction/doc-utils@2.49.0
  - @memberjunction/external-change-detection@2.49.0
  - @memberjunction/graphql-dataprovider@2.49.0
  - @memberjunction/data-context@2.49.0
  - @memberjunction/data-context-server@2.49.0
  - @memberjunction/queue@2.49.0
  - @memberjunction/storage@2.49.0
  - @memberjunction/skip-types@2.49.0
  - @memberjunction/templates@2.49.0

## 2.48.0

### Minor Changes

- bb01fcf: bug fixes but bumping minor version here since we have a migration in this PR
- 031e724: Implement agent architecture separation of concerns
  - **NEW**: Add BaseAgent class for domain-specific prompt execution
  - **NEW**: Add ConductorAgent for autonomous orchestration decisions and action planning
  - **NEW**: Add AgentRunner class to coordinate BaseAgent + ConductorAgent interactions
  - **NEW**: Add AgentFactory with `GetConductorAgent()` and `GetAgentRunner()` methods using MJGlobal
    class factory
  - **NEW**: Add comprehensive execution tracking with AIAgentRun and AIAgentRunStep entities
  - **NEW**: Support parallel and sequential action execution with proper ordering
  - **NEW**: Structured JSON response format for deterministic decision parsing
  - **NEW**: Database persistence for execution history and step tracking
  - **NEW**: Cancellation and progress monitoring support
  - **NEW**: Context compression for long conversations
  - **NEW**: Template rendering with data context

  This implements clean separation of concerns:
  - BaseAgent: Domain-specific execution only (~500 lines)
  - ConductorAgent: Orchestration decisions with structured responses
  - AgentRunner: Coordination layer providing unified user interface

  Includes comprehensive TypeScript typing and MemberJunction framework integration.

### Patch Changes

- Updated dependencies [e49a91a]
- Updated dependencies [bb01fcf]
- Updated dependencies [031e724]
- Updated dependencies [5c72641]
  - @memberjunction/skip-types@2.48.0
  - @memberjunction/core@2.48.0
  - @memberjunction/ai-prompts@2.48.0
  - @memberjunction/core-entities@2.48.0
  - @memberjunction/core-entities-server@2.48.0
  - @memberjunction/aiengine@2.48.0
  - @memberjunction/ai-vectors-pinecone@2.48.0
  - @memberjunction/core-actions@2.48.0
  - @memberjunction/actions@2.48.0
  - @memberjunction/entity-communications-server@2.48.0
  - @memberjunction/doc-utils@2.48.0
  - @memberjunction/external-change-detection@2.48.0
  - @memberjunction/graphql-dataprovider@2.48.0
  - @memberjunction/data-context@2.48.0
  - @memberjunction/queue@2.48.0
  - @memberjunction/storage@2.48.0
  - @memberjunction/sqlserver-dataprovider@2.48.0
  - @memberjunction/templates@2.48.0
  - @memberjunction/data-context-server@2.48.0
  - @memberjunction/ai@2.48.0
  - @memberjunction/ai-mistral@2.48.0
  - @memberjunction/ai-openai@2.48.0
  - @memberjunction/global@2.48.0

## 2.47.0

### Patch Changes

- Updated dependencies [3621e2f]
- Updated dependencies [3f31192]
- Updated dependencies [4c4751c]
  - @memberjunction/ai-prompts@2.47.0
  - @memberjunction/sqlserver-dataprovider@2.47.0
  - @memberjunction/external-change-detection@2.47.0
  - @memberjunction/aiengine@2.47.0
  - @memberjunction/core-actions@2.47.0
  - @memberjunction/ai-vectors-pinecone@2.47.0
  - @memberjunction/actions@2.47.0
  - @memberjunction/core-entities-server@2.47.0
  - @memberjunction/queue@2.47.0
  - @memberjunction/templates@2.47.0
  - @memberjunction/entity-communications-server@2.47.0
  - @memberjunction/ai@2.47.0
  - @memberjunction/ai-mistral@2.47.0
  - @memberjunction/ai-openai@2.47.0
  - @memberjunction/doc-utils@2.47.0
  - @memberjunction/graphql-dataprovider@2.47.0
  - @memberjunction/core@2.47.0
  - @memberjunction/core-entities@2.47.0
  - @memberjunction/data-context@2.47.0
  - @memberjunction/data-context-server@2.47.0
  - @memberjunction/global@2.47.0
  - @memberjunction/storage@2.47.0
  - @memberjunction/skip-types@2.47.0

## 2.46.0

### Patch Changes

- 49d9436: minor bug fix
- Updated dependencies [fa98215]
  - @memberjunction/core-entities-server@2.46.0
  - @memberjunction/ai@2.46.0
  - @memberjunction/aiengine@2.46.0
  - @memberjunction/ai-prompts@2.46.0
  - @memberjunction/ai-mistral@2.46.0
  - @memberjunction/ai-openai@2.46.0
  - @memberjunction/ai-vectors-pinecone@2.46.0
  - @memberjunction/core-actions@2.46.0
  - @memberjunction/actions@2.46.0
  - @memberjunction/entity-communications-server@2.46.0
  - @memberjunction/doc-utils@2.46.0
  - @memberjunction/external-change-detection@2.46.0
  - @memberjunction/graphql-dataprovider@2.46.0
  - @memberjunction/core@2.46.0
  - @memberjunction/core-entities@2.46.0
  - @memberjunction/data-context@2.46.0
  - @memberjunction/data-context-server@2.46.0
  - @memberjunction/global@2.46.0
  - @memberjunction/queue@2.46.0
  - @memberjunction/storage@2.46.0
  - @memberjunction/sqlserver-dataprovider@2.46.0
  - @memberjunction/skip-types@2.46.0
  - @memberjunction/templates@2.46.0

## 2.45.0

### Minor Changes

- 556ee8d: Add AI Agent framework database entities and enhanced agent execution support

  New entity classes generated for AIAgentType, AIAgentRun, and AIAgentRunStep tables. Enhanced AIAgent and AIPromptRun entities with new foreign key relationships. Updated DataContextItem entity with CodeName property for improved code generation. These changes provide the foundational data layer for the AI Agent execution framework with hierarchical agent support, execution tracking, and pause/resume capabilities.

### Patch Changes

- 253de13: Tweaks to Skip Types and propogate changes
- Updated dependencies [96c06dd]
- Updated dependencies [253de13]
- Updated dependencies [21d456d]
- Updated dependencies [63f57f1]
- Updated dependencies [eff73f8]
- Updated dependencies [bbd9064]
- Updated dependencies [556ee8d]
  - @memberjunction/skip-types@2.45.0
  - @memberjunction/ai@2.45.0
  - @memberjunction/aiengine@2.45.0
  - @memberjunction/ai-prompts@2.45.0
  - @memberjunction/core-entities@2.45.0
  - @memberjunction/ai-mistral@2.45.0
  - @memberjunction/ai-openai@2.45.0
  - @memberjunction/actions@2.45.0
  - @memberjunction/queue@2.45.0
  - @memberjunction/sqlserver-dataprovider@2.45.0
  - @memberjunction/templates@2.45.0
  - @memberjunction/ai-vectors-pinecone@2.45.0
  - @memberjunction/core-actions@2.45.0
  - @memberjunction/entity-communications-server@2.45.0
  - @memberjunction/doc-utils@2.45.0
  - @memberjunction/external-change-detection@2.45.0
  - @memberjunction/graphql-dataprovider@2.45.0
  - @memberjunction/data-context@2.45.0
  - @memberjunction/storage@2.45.0
  - @memberjunction/data-context-server@2.45.0
  - @memberjunction/core@2.45.0
  - @memberjunction/global@2.45.0

## 2.44.0

### Minor Changes

- 091c5f6: Align Entity Field sequence ordering with base views for core entities.

### Patch Changes

- 161f82b: Fix bug where conversation remains stuck on "Processing" state when HTTP post request to Skip API throws an error. Conversation will now be switched back to "Available".
- 99b27c5: various updates
- Updated dependencies [f7aec1c]
- Updated dependencies [fbc30dc]
- Updated dependencies [d723c0c]
- Updated dependencies [9f02cd8]
- Updated dependencies [99b27c5]
- Updated dependencies [091c5f6]
  - @memberjunction/aiengine@2.44.0
  - @memberjunction/ai-prompts@2.44.0
  - @memberjunction/ai@2.44.0
  - @memberjunction/core-actions@2.44.0
  - @memberjunction/core@2.44.0
  - @memberjunction/core-entities@2.44.0
  - @memberjunction/templates@2.44.0
  - @memberjunction/ai-vectors-pinecone@2.44.0
  - @memberjunction/actions@2.44.0
  - @memberjunction/queue@2.44.0
  - @memberjunction/sqlserver-dataprovider@2.44.0
  - @memberjunction/ai-mistral@2.44.0
  - @memberjunction/ai-openai@2.44.0
  - @memberjunction/entity-communications-server@2.44.0
  - @memberjunction/doc-utils@2.44.0
  - @memberjunction/external-change-detection@2.44.0
  - @memberjunction/graphql-dataprovider@2.44.0
  - @memberjunction/data-context@2.44.0
  - @memberjunction/storage@2.44.0
  - @memberjunction/skip-types@2.44.0
  - @memberjunction/data-context-server@2.44.0
  - @memberjunction/global@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies [1629c04]
  - @memberjunction/core@2.43.0
  - @memberjunction/templates@2.43.0
  - @memberjunction/aiengine@2.43.0
  - @memberjunction/ai-vectors-pinecone@2.43.0
  - @memberjunction/core-actions@2.43.0
  - @memberjunction/actions@2.43.0
  - @memberjunction/entity-communications-server@2.43.0
  - @memberjunction/doc-utils@2.43.0
  - @memberjunction/external-change-detection@2.43.0
  - @memberjunction/graphql-dataprovider@2.43.0
  - @memberjunction/core-entities@2.43.0
  - @memberjunction/data-context@2.43.0
  - @memberjunction/queue@2.43.0
  - @memberjunction/storage@2.43.0
  - @memberjunction/sqlserver-dataprovider@2.43.0
  - @memberjunction/skip-types@2.43.0
  - @memberjunction/data-context-server@2.43.0
  - @memberjunction/ai@2.43.0
  - @memberjunction/ai-mistral@2.43.0
  - @memberjunction/ai-openai@2.43.0
  - @memberjunction/global@2.43.0

## 2.42.1

### Patch Changes

- @memberjunction/ai@2.42.1
- @memberjunction/aiengine@2.42.1
- @memberjunction/ai-mistral@2.42.1
- @memberjunction/ai-openai@2.42.1
- @memberjunction/ai-vectors-pinecone@2.42.1
- @memberjunction/core-actions@2.42.1
- @memberjunction/actions@2.42.1
- @memberjunction/entity-communications-server@2.42.1
- @memberjunction/doc-utils@2.42.1
- @memberjunction/external-change-detection@2.42.1
- @memberjunction/graphql-dataprovider@2.42.1
- @memberjunction/core@2.42.1
- @memberjunction/core-entities@2.42.1
- @memberjunction/data-context@2.42.1
- @memberjunction/data-context-server@2.42.1
- @memberjunction/global@2.42.1
- @memberjunction/queue@2.42.1
- @memberjunction/storage@2.42.1
- @memberjunction/sqlserver-dataprovider@2.42.1
- @memberjunction/skip-types@2.42.1
- @memberjunction/templates@2.42.1

## 2.42.0

### Minor Changes

- d49f25c: Key Areas Addressed:

### Patch Changes

- Updated dependencies [8efc301]
- Updated dependencies [5c4ff39]
- Updated dependencies [d49f25c]
  - @memberjunction/storage@2.42.0
  - @memberjunction/sqlserver-dataprovider@2.42.0
  - @memberjunction/ai@2.42.0
  - @memberjunction/aiengine@2.42.0
  - @memberjunction/external-change-detection@2.42.0
  - @memberjunction/ai-mistral@2.42.0
  - @memberjunction/ai-openai@2.42.0
  - @memberjunction/actions@2.42.0
  - @memberjunction/queue@2.42.0
  - @memberjunction/templates@2.42.0
  - @memberjunction/ai-vectors-pinecone@2.42.0
  - @memberjunction/core-actions@2.42.0
  - @memberjunction/entity-communications-server@2.42.0
  - @memberjunction/doc-utils@2.42.0
  - @memberjunction/graphql-dataprovider@2.42.0
  - @memberjunction/core@2.42.0
  - @memberjunction/core-entities@2.42.0
  - @memberjunction/data-context@2.42.0
  - @memberjunction/data-context-server@2.42.0
  - @memberjunction/global@2.42.0
  - @memberjunction/skip-types@2.42.0

## 2.41.0

### Minor Changes

- 7e0523d: Persist Skip conversation status and add completion time display
  - Added 'Status' column to Conversation table with 'Processing' and 'Available' states
  - Added 'CompletionTime' column to ConversationDetail table to track processing duration
  - Updated AskSkipResolver to manage conversation status and track processing time
  - Enabled GraphQLDataProvider to cache and retrieve session IDs from IndexedDB
  - Enhanced skip-chat component to poll for 'Processing' conversations after page refresh
  - Added CompletionTime display in the UI for completed AI messages
  - Fixed session persistence for conversation status across page reloads

### Patch Changes

- Updated dependencies [3be3f71]
- Updated dependencies [c20558b]
- Updated dependencies [c20558b]
- Updated dependencies [9d3b577]
- Updated dependencies [276371d]
- Updated dependencies [7e0523d]
  - @memberjunction/core@2.41.0
  - @memberjunction/sqlserver-dataprovider@2.41.0
  - @memberjunction/storage@2.41.0
  - @memberjunction/ai@2.41.0
  - @memberjunction/graphql-dataprovider@2.41.0
  - @memberjunction/core-entities@2.41.0
  - @memberjunction/aiengine@2.41.0
  - @memberjunction/ai-vectors-pinecone@2.41.0
  - @memberjunction/core-actions@2.41.0
  - @memberjunction/actions@2.41.0
  - @memberjunction/entity-communications-server@2.41.0
  - @memberjunction/doc-utils@2.41.0
  - @memberjunction/external-change-detection@2.41.0
  - @memberjunction/data-context@2.41.0
  - @memberjunction/queue@2.41.0
  - @memberjunction/templates@2.41.0
  - @memberjunction/ai-mistral@2.41.0
  - @memberjunction/ai-openai@2.41.0
  - @memberjunction/skip-types@2.41.0
  - @memberjunction/data-context-server@2.41.0
  - @memberjunction/global@2.41.0

## 2.40.0

### Patch Changes

- 40fee8d: Documentation updates for MJServer/AskSkipResolver
- 23d08d8: Various
- Updated dependencies [23d08d8]
- Updated dependencies [2309d02]
- Updated dependencies [b6ce661]
- Updated dependencies [c9a8991]
  - @memberjunction/skip-types@2.40.0
  - @memberjunction/storage@2.40.0
  - @memberjunction/ai@2.40.0
  - @memberjunction/ai-openai@2.40.0
  - @memberjunction/ai-mistral@2.40.0
  - @memberjunction/templates@2.40.0
  - @memberjunction/aiengine@2.40.0
  - @memberjunction/actions@2.40.0
  - @memberjunction/queue@2.40.0
  - @memberjunction/sqlserver-dataprovider@2.40.0
  - @memberjunction/ai-vectors-pinecone@2.40.0
  - @memberjunction/core-actions@2.40.0
  - @memberjunction/external-change-detection@2.40.0
  - @memberjunction/entity-communications-server@2.40.0
  - @memberjunction/doc-utils@2.40.0
  - @memberjunction/graphql-dataprovider@2.40.0
  - @memberjunction/core@2.40.0
  - @memberjunction/core-entities@2.40.0
  - @memberjunction/data-context@2.40.0
  - @memberjunction/data-context-server@2.40.0
  - @memberjunction/global@2.40.0

## 2.39.0

### Patch Changes

- e93f580: Various minor updates for Skip
- a827f49: minor bug fixes
- c9ccc36: Added SupportsEffortLevel to AIModels entity - generated artifacts to suit...
- Updated dependencies [f73ea0e]
- Updated dependencies [0583a20]
- Updated dependencies [e93f580]
- Updated dependencies [f3fa7ec]
- Updated dependencies [c9ccc36]
  - @memberjunction/ai@2.39.0
  - @memberjunction/ai-openai@2.39.0
  - @memberjunction/aiengine@2.39.0
  - @memberjunction/skip-types@2.39.0
  - @memberjunction/core-entities@2.39.0
  - @memberjunction/ai-mistral@2.39.0
  - @memberjunction/actions@2.39.0
  - @memberjunction/queue@2.39.0
  - @memberjunction/sqlserver-dataprovider@2.39.0
  - @memberjunction/templates@2.39.0
  - @memberjunction/ai-vectors-pinecone@2.39.0
  - @memberjunction/core-actions@2.39.0
  - @memberjunction/entity-communications-server@2.39.0
  - @memberjunction/doc-utils@2.39.0
  - @memberjunction/external-change-detection@2.39.0
  - @memberjunction/graphql-dataprovider@2.39.0
  - @memberjunction/data-context@2.39.0
  - @memberjunction/storage@2.39.0
  - @memberjunction/data-context-server@2.39.0
  - @memberjunction/core@2.39.0
  - @memberjunction/global@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies [c835ded]
- Updated dependencies [3235b8b]
  - @memberjunction/core-entities@2.38.0
  - @memberjunction/ai-mistral@2.38.0
  - @memberjunction/aiengine@2.38.0
  - @memberjunction/core-actions@2.38.0
  - @memberjunction/actions@2.38.0
  - @memberjunction/entity-communications-server@2.38.0
  - @memberjunction/doc-utils@2.38.0
  - @memberjunction/external-change-detection@2.38.0
  - @memberjunction/graphql-dataprovider@2.38.0
  - @memberjunction/data-context@2.38.0
  - @memberjunction/queue@2.38.0
  - @memberjunction/storage@2.38.0
  - @memberjunction/sqlserver-dataprovider@2.38.0
  - @memberjunction/skip-types@2.38.0
  - @memberjunction/templates@2.38.0
  - @memberjunction/ai-vectors-pinecone@2.38.0
  - @memberjunction/data-context-server@2.38.0
  - @memberjunction/ai@2.38.0
  - @memberjunction/ai-openai@2.38.0
  - @memberjunction/core@2.38.0
  - @memberjunction/global@2.38.0

## 2.37.1

### Patch Changes

- 65b4c60: Artifact support in AskSkipResolver + some UI cleanup
- Updated dependencies [3798dbb]
  - @memberjunction/storage@2.37.1
  - @memberjunction/ai@2.37.1
  - @memberjunction/aiengine@2.37.1
  - @memberjunction/ai-mistral@2.37.1
  - @memberjunction/ai-openai@2.37.1
  - @memberjunction/ai-vectors-pinecone@2.37.1
  - @memberjunction/core-actions@2.37.1
  - @memberjunction/actions@2.37.1
  - @memberjunction/entity-communications-server@2.37.1
  - @memberjunction/doc-utils@2.37.1
  - @memberjunction/external-change-detection@2.37.1
  - @memberjunction/graphql-dataprovider@2.37.1
  - @memberjunction/core@2.37.1
  - @memberjunction/core-entities@2.37.1
  - @memberjunction/data-context@2.37.1
  - @memberjunction/data-context-server@2.37.1
  - @memberjunction/global@2.37.1
  - @memberjunction/queue@2.37.1
  - @memberjunction/sqlserver-dataprovider@2.37.1
  - @memberjunction/skip-types@2.37.1
  - @memberjunction/templates@2.37.1

## 2.37.0

### Minor Changes

- 526bffb: Add mapping for an environment variable that indicates whether or not we should run learning cycles. Then, if disabled, we do not start up the learning cycle process at all. If enabled but no endpoint provided, we throw an error idicating as much as disable the recurring calls to the endpoint.

### Patch Changes

- dff8688: Updated ResolverBase's UpdateRecord to handle decimal values
- cd1557a: Added a check of the learning cycle endpoint provided from the env file such that, in the case the not endpoint is set we simply disable the calls to the learning cycle. In the case that an endpoint is set but fails immediately, we throw an error once and disable the recurring calls to the invalid endpoint.
- Updated dependencies [1418b71]
- Updated dependencies [78ffaa6]
- Updated dependencies [a1a7a52]
  - @memberjunction/core-entities@2.37.0
  - @memberjunction/storage@2.37.0
  - @memberjunction/aiengine@2.37.0
  - @memberjunction/core-actions@2.37.0
  - @memberjunction/actions@2.37.0
  - @memberjunction/entity-communications-server@2.37.0
  - @memberjunction/doc-utils@2.37.0
  - @memberjunction/external-change-detection@2.37.0
  - @memberjunction/graphql-dataprovider@2.37.0
  - @memberjunction/data-context@2.37.0
  - @memberjunction/queue@2.37.0
  - @memberjunction/sqlserver-dataprovider@2.37.0
  - @memberjunction/skip-types@2.37.0
  - @memberjunction/templates@2.37.0
  - @memberjunction/ai-vectors-pinecone@2.37.0
  - @memberjunction/data-context-server@2.37.0
  - @memberjunction/ai@2.37.0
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
  - @memberjunction/actions@2.36.1
  - @memberjunction/queue@2.36.1
  - @memberjunction/sqlserver-dataprovider@2.36.1
  - @memberjunction/templates@2.36.1
  - @memberjunction/ai-vectors-pinecone@2.36.1
  - @memberjunction/core-actions@2.36.1
  - @memberjunction/entity-communications-server@2.36.1
  - @memberjunction/doc-utils@2.36.1
  - @memberjunction/external-change-detection@2.36.1
  - @memberjunction/graphql-dataprovider@2.36.1
  - @memberjunction/core-entities@2.36.1
  - @memberjunction/data-context@2.36.1
  - @memberjunction/storage@2.36.1
  - @memberjunction/skip-types@2.36.1
  - @memberjunction/data-context-server@2.36.1
  - @memberjunction/global@2.36.1

## 2.36.0

### Minor Changes

- 920867c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table
- 2e6fd3c: This PR mainly introduces the components to wire up the new Skip Learning Cycle. It also includes the addition of several reasoning models. Changes include:Additions to the AskSkipResolver.ts file: Includes methods to build the necessary entities for a call to the learning cycle API, the actual call to the API, and post-processing of resulting note changes.Addition of a LearningCycleScheduler: This class handles the asynchronous calls to the learning cycle API on an interval that defaults to 60 minutes.Reasoning models from OpenAI and Gemini added to AI Models tableNew field "SupportsEffortLevel" added to AI Models table

### Patch Changes

- 917a4ac: Proposed REST server implementation - Claude Code
- Updated dependencies [920867c]
- Updated dependencies [2e6fd3c]
- Updated dependencies [160f24f]
  - @memberjunction/entity-communications-server@2.36.0
  - @memberjunction/ai-vectors-pinecone@2.36.0
  - @memberjunction/external-change-detection@2.36.0
  - @memberjunction/sqlserver-dataprovider@2.36.0
  - @memberjunction/ai-mistral@2.36.0
  - @memberjunction/ai-openai@2.36.0
  - @memberjunction/core-actions@2.36.0
  - @memberjunction/graphql-dataprovider@2.36.0
  - @memberjunction/data-context-server@2.36.0
  - @memberjunction/templates@2.36.0
  - @memberjunction/actions@2.36.0
  - @memberjunction/core-entities@2.36.0
  - @memberjunction/data-context@2.36.0
  - @memberjunction/aiengine@2.36.0
  - @memberjunction/storage@2.36.0
  - @memberjunction/skip-types@2.36.0
  - @memberjunction/doc-utils@2.36.0
  - @memberjunction/global@2.36.0
  - @memberjunction/ai@2.36.0
  - @memberjunction/queue@2.36.0
  - @memberjunction/core@2.36.0

## 2.35.1

### Patch Changes

- Updated dependencies [3e7ec64]
  - @memberjunction/core@2.35.1
  - @memberjunction/sqlserver-dataprovider@2.35.1
  - @memberjunction/aiengine@2.35.1
  - @memberjunction/ai-vectors-pinecone@2.35.1
  - @memberjunction/core-actions@2.35.1
  - @memberjunction/actions@2.35.1
  - @memberjunction/entity-communications-server@2.35.1
  - @memberjunction/doc-utils@2.35.1
  - @memberjunction/external-change-detection@2.35.1
  - @memberjunction/graphql-dataprovider@2.35.1
  - @memberjunction/core-entities@2.35.1
  - @memberjunction/data-context@2.35.1
  - @memberjunction/queue@2.35.1
  - @memberjunction/storage@2.35.1
  - @memberjunction/templates@2.35.1
  - @memberjunction/skip-types@2.35.1
  - @memberjunction/data-context-server@2.35.1
  - @memberjunction/ai@2.35.1
  - @memberjunction/ai-mistral@2.35.1
  - @memberjunction/ai-openai@2.35.1
  - @memberjunction/global@2.35.1

## 2.35.0

### Patch Changes

- 8863e80: Minor tweaks for Skip UI stuff
- 4dae30c: Removed HTML QA Agent from MJServer
- Updated dependencies [989a9b8]
- Updated dependencies [364f754]
  - @memberjunction/ai-openai@2.35.0
  - @memberjunction/core-actions@2.35.0
  - @memberjunction/sqlserver-dataprovider@2.35.0
  - @memberjunction/external-change-detection@2.35.0
  - @memberjunction/ai@2.35.0
  - @memberjunction/aiengine@2.35.0
  - @memberjunction/ai-mistral@2.35.0
  - @memberjunction/ai-vectors-pinecone@2.35.0
  - @memberjunction/actions@2.35.0
  - @memberjunction/entity-communications-server@2.35.0
  - @memberjunction/doc-utils@2.35.0
  - @memberjunction/graphql-dataprovider@2.35.0
  - @memberjunction/core@2.35.0
  - @memberjunction/core-entities@2.35.0
  - @memberjunction/data-context@2.35.0
  - @memberjunction/data-context-server@2.35.0
  - @memberjunction/global@2.35.0
  - @memberjunction/queue@2.35.0
  - @memberjunction/storage@2.35.0
  - @memberjunction/skip-types@2.35.0
  - @memberjunction/templates@2.35.0

## 2.34.2

### Patch Changes

- ae5d495: Fix migration script
  - @memberjunction/ai@2.34.2
  - @memberjunction/aiengine@2.34.2
  - @memberjunction/ai-mistral@2.34.2
  - @memberjunction/ai-openai@2.34.2
  - @memberjunction/ai-vectors-pinecone@2.34.2
  - @memberjunction/core-actions@2.34.2
  - @memberjunction/actions@2.34.2
  - @memberjunction/entity-communications-server@2.34.2
  - @memberjunction/doc-utils@2.34.2
  - @memberjunction/external-change-detection@2.34.2
  - @memberjunction/graphql-dataprovider@2.34.2
  - @memberjunction/core@2.34.2
  - @memberjunction/core-entities@2.34.2
  - @memberjunction/data-context@2.34.2
  - @memberjunction/data-context-server@2.34.2
  - @memberjunction/global@2.34.2
  - @memberjunction/queue@2.34.2
  - @memberjunction/storage@2.34.2
  - @memberjunction/sqlserver-dataprovider@2.34.2
  - @memberjunction/skip-types@2.34.2
  - @memberjunction/templates@2.34.2

## 2.34.1

### Patch Changes

- 5e4dd59: Fixed broken import syntax
  - @memberjunction/ai@2.34.1
  - @memberjunction/aiengine@2.34.1
  - @memberjunction/ai-mistral@2.34.1
  - @memberjunction/ai-openai@2.34.1
  - @memberjunction/ai-vectors-pinecone@2.34.1
  - @memberjunction/core-actions@2.34.1
  - @memberjunction/actions@2.34.1
  - @memberjunction/entity-communications-server@2.34.1
  - @memberjunction/doc-utils@2.34.1
  - @memberjunction/external-change-detection@2.34.1
  - @memberjunction/graphql-dataprovider@2.34.1
  - @memberjunction/core@2.34.1
  - @memberjunction/core-entities@2.34.1
  - @memberjunction/data-context@2.34.1
  - @memberjunction/data-context-server@2.34.1
  - @memberjunction/global@2.34.1
  - @memberjunction/queue@2.34.1
  - @memberjunction/storage@2.34.1
  - @memberjunction/sqlserver-dataprovider@2.34.1
  - @memberjunction/skip-types@2.34.1
  - @memberjunction/templates@2.34.1

## 2.34.0

### Patch Changes

- Updated dependencies [e60f326]
- Updated dependencies [4c80a28]
- Updated dependencies [785f06a]
- Updated dependencies [b48d6b4]
- Updated dependencies [4c7f532]
- Updated dependencies [54ac86c]
  - @memberjunction/core-entities@2.34.0
  - @memberjunction/skip-types@2.34.0
  - @memberjunction/storage@2.34.0
  - @memberjunction/core@2.34.0
  - @memberjunction/ai@2.34.0
  - @memberjunction/ai-mistral@2.34.0
  - @memberjunction/ai-openai@2.34.0
  - @memberjunction/aiengine@2.34.0
  - @memberjunction/core-actions@2.34.0
  - @memberjunction/actions@2.34.0
  - @memberjunction/entity-communications-server@2.34.0
  - @memberjunction/doc-utils@2.34.0
  - @memberjunction/external-change-detection@2.34.0
  - @memberjunction/graphql-dataprovider@2.34.0
  - @memberjunction/data-context@2.34.0
  - @memberjunction/queue@2.34.0
  - @memberjunction/sqlserver-dataprovider@2.34.0
  - @memberjunction/templates@2.34.0
  - @memberjunction/ai-vectors-pinecone@2.34.0
  - @memberjunction/data-context-server@2.34.0
  - @memberjunction/global@2.34.0

## 2.33.0

### Patch Changes

- 02d7391: Claude Code Performance Optimizations for MJServer and SQLServerDataProvider as proposed
- fa7239f: Fix import syntax
- 9537497: Implement infra to handle action and entity action invocation from anywhere via GQL and added to User View Grid.
- 64f95ce: Fixed duplicate KeyValuePairInput class issue
- efafd0e: Readme documentation, courtesy of Claude
- Updated dependencies [02d7391]
- Updated dependencies [9537497]
- Updated dependencies [efafd0e]
  - @memberjunction/sqlserver-dataprovider@2.33.0
  - @memberjunction/graphql-dataprovider@2.33.0
  - @memberjunction/ai@2.33.0
  - @memberjunction/ai-mistral@2.33.0
  - @memberjunction/ai-openai@2.33.0
  - @memberjunction/ai-vectors-pinecone@2.33.0
  - @memberjunction/external-change-detection@2.33.0
  - @memberjunction/aiengine@2.33.0
  - @memberjunction/actions@2.33.0
  - @memberjunction/queue@2.33.0
  - @memberjunction/templates@2.33.0
  - @memberjunction/core-actions@2.33.0
  - @memberjunction/entity-communications-server@2.33.0
  - @memberjunction/doc-utils@2.33.0
  - @memberjunction/core@2.33.0
  - @memberjunction/core-entities@2.33.0
  - @memberjunction/data-context@2.33.0
  - @memberjunction/data-context-server@2.33.0
  - @memberjunction/global@2.33.0
  - @memberjunction/storage@2.33.0
  - @memberjunction/skip-types@2.33.0

## 2.32.2

### Patch Changes

- Updated dependencies [3788339]
  - @memberjunction/storage@2.32.2
  - @memberjunction/ai@2.32.2
  - @memberjunction/aiengine@2.32.2
  - @memberjunction/ai-mistral@2.32.2
  - @memberjunction/ai-openai@2.32.2
  - @memberjunction/ai-vectors-pinecone@2.32.2
  - @memberjunction/core-actions@2.32.2
  - @memberjunction/actions@2.32.2
  - @memberjunction/entity-communications-server@2.32.2
  - @memberjunction/doc-utils@2.32.2
  - @memberjunction/external-change-detection@2.32.2
  - @memberjunction/graphql-dataprovider@2.32.2
  - @memberjunction/core@2.32.2
  - @memberjunction/core-entities@2.32.2
  - @memberjunction/data-context@2.32.2
  - @memberjunction/data-context-server@2.32.2
  - @memberjunction/global@2.32.2
  - @memberjunction/queue@2.32.2
  - @memberjunction/sqlserver-dataprovider@2.32.2
  - @memberjunction/skip-types@2.32.2
  - @memberjunction/templates@2.32.2

## 2.32.1

### Patch Changes

- Updated dependencies [7f4a5b8]
  - @memberjunction/storage@2.32.1
  - @memberjunction/ai@2.32.1
  - @memberjunction/aiengine@2.32.1
  - @memberjunction/ai-mistral@2.32.1
  - @memberjunction/ai-openai@2.32.1
  - @memberjunction/ai-vectors-pinecone@2.32.1
  - @memberjunction/core-actions@2.32.1
  - @memberjunction/actions@2.32.1
  - @memberjunction/entity-communications-server@2.32.1
  - @memberjunction/doc-utils@2.32.1
  - @memberjunction/external-change-detection@2.32.1
  - @memberjunction/graphql-dataprovider@2.32.1
  - @memberjunction/core@2.32.1
  - @memberjunction/core-entities@2.32.1
  - @memberjunction/data-context@2.32.1
  - @memberjunction/data-context-server@2.32.1
  - @memberjunction/global@2.32.1
  - @memberjunction/queue@2.32.1
  - @memberjunction/sqlserver-dataprovider@2.32.1
  - @memberjunction/skip-types@2.32.1
  - @memberjunction/templates@2.32.1

## 2.32.0

### Patch Changes

- Updated dependencies [0d01e52]
- Updated dependencies [59b6f89]
  - @memberjunction/storage@2.32.0
  - @memberjunction/ai@2.32.0
  - @memberjunction/aiengine@2.32.0
  - @memberjunction/ai-mistral@2.32.0
  - @memberjunction/ai-openai@2.32.0
  - @memberjunction/ai-vectors-pinecone@2.32.0
  - @memberjunction/core-actions@2.32.0
  - @memberjunction/actions@2.32.0
  - @memberjunction/entity-communications-server@2.32.0
  - @memberjunction/doc-utils@2.32.0
  - @memberjunction/external-change-detection@2.32.0
  - @memberjunction/graphql-dataprovider@2.32.0
  - @memberjunction/core@2.32.0
  - @memberjunction/core-entities@2.32.0
  - @memberjunction/data-context@2.32.0
  - @memberjunction/data-context-server@2.32.0
  - @memberjunction/global@2.32.0
  - @memberjunction/queue@2.32.0
  - @memberjunction/sqlserver-dataprovider@2.32.0
  - @memberjunction/skip-types@2.32.0
  - @memberjunction/templates@2.32.0

## 2.31.0

### Minor Changes

- 946b64e: Added new metadata for Report Versions and Report User States, added plumbing for them and various bug fixes

### Patch Changes

- f3bf773: SkipTypes - further cleanup to normalize for HTML Report that won't use a sub process
- Updated dependencies [566d2f0]
- Updated dependencies [67c0b7f]
- Updated dependencies [7862d2a]
- Updated dependencies [b86a75d]
- Updated dependencies [f3bf773]
  - @memberjunction/skip-types@2.31.0
  - @memberjunction/aiengine@2.31.0
  - @memberjunction/templates@2.31.0
  - @memberjunction/graphql-dataprovider@2.31.0
  - @memberjunction/data-context@2.31.0
  - @memberjunction/data-context-server@2.31.0
  - @memberjunction/ai-vectors-pinecone@2.31.0
  - @memberjunction/actions@2.31.0
  - @memberjunction/queue@2.31.0
  - @memberjunction/sqlserver-dataprovider@2.31.0
  - @memberjunction/core-actions@2.31.0
  - @memberjunction/external-change-detection@2.31.0
  - @memberjunction/entity-communications-server@2.31.0
  - @memberjunction/ai@2.31.0
  - @memberjunction/ai-mistral@2.31.0
  - @memberjunction/ai-openai@2.31.0
  - @memberjunction/doc-utils@2.31.0
  - @memberjunction/core@2.31.0
  - @memberjunction/core-entities@2.31.0
  - @memberjunction/global@2.31.0
  - @memberjunction/storage@2.31.0

## 2.30.0

### Minor Changes

- a3ab749: Updated CodeGen for more generalized CHECK constraint validation function generation and built new metadata constructs to hold generated code for future needs as well.

### Patch Changes

- Updated dependencies [97c69b4]
- Updated dependencies [8f71da0]
- Updated dependencies [a3ab749]
- Updated dependencies [63dc5a9]
  - @memberjunction/ai-mistral@2.30.0
  - @memberjunction/actions@2.30.0
  - @memberjunction/aiengine@2.30.0
  - @memberjunction/core-entities@2.30.0
  - @memberjunction/global@2.30.0
  - @memberjunction/core-actions@2.30.0
  - @memberjunction/sqlserver-dataprovider@2.30.0
  - @memberjunction/ai-vectors-pinecone@2.30.0
  - @memberjunction/queue@2.30.0
  - @memberjunction/templates@2.30.0
  - @memberjunction/entity-communications-server@2.30.0
  - @memberjunction/doc-utils@2.30.0
  - @memberjunction/external-change-detection@2.30.0
  - @memberjunction/graphql-dataprovider@2.30.0
  - @memberjunction/data-context@2.30.0
  - @memberjunction/storage@2.30.0
  - @memberjunction/skip-types@2.30.0
  - @memberjunction/ai@2.30.0
  - @memberjunction/ai-openai@2.30.0
  - @memberjunction/core@2.30.0
  - @memberjunction/data-context-server@2.30.0

## 2.29.2

### Patch Changes

- 07bde92: New CodeGen Advanced Generation Functionality and supporting metadata schema changes
- 64aa7f0: New query for 2.29.0 to get version history since we aren't using an entity for flyway data anymore. Improvements to query execution to support query execution by name as well as by ID, and general cleanup (code wasn't working before as query ID wasn't enclosed in quotes from days of INT ID types)
- Updated dependencies [07bde92]
- Updated dependencies [64aa7f0]
- Updated dependencies [69c3505]
  - @memberjunction/core@2.29.2
  - @memberjunction/core-entities@2.29.2
  - @memberjunction/graphql-dataprovider@2.29.2
  - @memberjunction/sqlserver-dataprovider@2.29.2
  - @memberjunction/aiengine@2.29.2
  - @memberjunction/ai-vectors-pinecone@2.29.2
  - @memberjunction/core-actions@2.29.2
  - @memberjunction/actions@2.29.2
  - @memberjunction/entity-communications-server@2.29.2
  - @memberjunction/doc-utils@2.29.2
  - @memberjunction/external-change-detection@2.29.2
  - @memberjunction/data-context@2.29.2
  - @memberjunction/queue@2.29.2
  - @memberjunction/storage@2.29.2
  - @memberjunction/templates@2.29.2
  - @memberjunction/skip-types@2.29.2
  - @memberjunction/data-context-server@2.29.2
  - @memberjunction/ai@2.29.2
  - @memberjunction/ai-mistral@2.29.2
  - @memberjunction/ai-openai@2.29.2
  - @memberjunction/global@2.29.2

## 2.28.0

### Patch Changes

- Updated dependencies [8259093]
  - @memberjunction/core@2.28.0
  - @memberjunction/aiengine@2.28.0
  - @memberjunction/ai-vectors-pinecone@2.28.0
  - @memberjunction/core-actions@2.28.0
  - @memberjunction/actions@2.28.0
  - @memberjunction/entity-communications-server@2.28.0
  - @memberjunction/doc-utils@2.28.0
  - @memberjunction/external-change-detection@2.28.0
  - @memberjunction/graphql-dataprovider@2.28.0
  - @memberjunction/core-entities@2.28.0
  - @memberjunction/data-context@2.28.0
  - @memberjunction/queue@2.28.0
  - @memberjunction/storage@2.28.0
  - @memberjunction/sqlserver-dataprovider@2.28.0
  - @memberjunction/templates@2.28.0
  - @memberjunction/skip-types@2.28.0
  - @memberjunction/data-context-server@2.28.0
  - @memberjunction/ai@2.28.0
  - @memberjunction/ai-mistral@2.28.0
  - @memberjunction/ai-openai@2.28.0
  - @memberjunction/global@2.28.0

## 2.27.1

### Patch Changes

- aceeef2: Fixed Cloud Logging issues in MJServer, modified functionality for thumbs up/down in Skip Chat component
  - @memberjunction/ai@2.27.1
  - @memberjunction/aiengine@2.27.1
  - @memberjunction/ai-mistral@2.27.1
  - @memberjunction/ai-openai@2.27.1
  - @memberjunction/ai-vectors-pinecone@2.27.1
  - @memberjunction/core-actions@2.27.1
  - @memberjunction/actions@2.27.1
  - @memberjunction/entity-communications-server@2.27.1
  - @memberjunction/doc-utils@2.27.1
  - @memberjunction/external-change-detection@2.27.1
  - @memberjunction/graphql-dataprovider@2.27.1
  - @memberjunction/core@2.27.1
  - @memberjunction/core-entities@2.27.1
  - @memberjunction/data-context@2.27.1
  - @memberjunction/data-context-server@2.27.1
  - @memberjunction/global@2.27.1
  - @memberjunction/queue@2.27.1
  - @memberjunction/storage@2.27.1
  - @memberjunction/sqlserver-dataprovider@2.27.1
  - @memberjunction/skip-types@2.27.1
  - @memberjunction/templates@2.27.1

## 2.27.0

### Patch Changes

- c48d3b7: Added logging for Debug/Events to ResolverBase
- 5a81451: Added a UserID column to the Conversation Details Entity for the future extensibility of multi-user conversations with Skip.
- Updated dependencies [54ab868]
- Updated dependencies [b4d3cbc]
- Updated dependencies [5a81451]
  - @memberjunction/core@2.27.0
  - @memberjunction/ai@2.27.0
  - @memberjunction/core-entities@2.27.0
  - @memberjunction/templates@2.27.0
  - @memberjunction/aiengine@2.27.0
  - @memberjunction/ai-vectors-pinecone@2.27.0
  - @memberjunction/core-actions@2.27.0
  - @memberjunction/actions@2.27.0
  - @memberjunction/entity-communications-server@2.27.0
  - @memberjunction/doc-utils@2.27.0
  - @memberjunction/external-change-detection@2.27.0
  - @memberjunction/graphql-dataprovider@2.27.0
  - @memberjunction/data-context@2.27.0
  - @memberjunction/queue@2.27.0
  - @memberjunction/storage@2.27.0
  - @memberjunction/sqlserver-dataprovider@2.27.0
  - @memberjunction/ai-mistral@2.27.0
  - @memberjunction/ai-openai@2.27.0
  - @memberjunction/skip-types@2.27.0
  - @memberjunction/data-context-server@2.27.0
  - @memberjunction/global@2.27.0

## 2.26.1

### Patch Changes

- @memberjunction/ai@2.26.1
- @memberjunction/aiengine@2.26.1
- @memberjunction/ai-mistral@2.26.1
- @memberjunction/ai-openai@2.26.1
- @memberjunction/ai-vectors-pinecone@2.26.1
- @memberjunction/core-actions@2.26.1
- @memberjunction/actions@2.26.1
- @memberjunction/entity-communications-server@2.26.1
- @memberjunction/doc-utils@2.26.1
- @memberjunction/external-change-detection@2.26.1
- @memberjunction/graphql-dataprovider@2.26.1
- @memberjunction/core@2.26.1
- @memberjunction/core-entities@2.26.1
- @memberjunction/data-context@2.26.1
- @memberjunction/data-context-server@2.26.1
- @memberjunction/global@2.26.1
- @memberjunction/queue@2.26.1
- @memberjunction/storage@2.26.1
- @memberjunction/sqlserver-dataprovider@2.26.1
- @memberjunction/skip-types@2.26.1
- @memberjunction/templates@2.26.1

## 2.26.0

### Minor Changes

- 23801c5: Changes to use of TransactionGroup to use await at all times.Fixed up some metadata bugs in the \_\_mj schema that somehow existed from prior builds.Cleaned up SQL Server Data Provider handling of virtual fields in track record changesFixed CodeGen to not emit null wrapped as a string that was happening in some casesHardened MJCore.BaseEntity to treat a string with the word null in it as same as a true null value (in case someone throws that into the DB)

### Patch Changes

- 7171f2b: logging for cloud events
- Updated dependencies [23801c5]
  - @memberjunction/core@2.26.0
  - @memberjunction/data-context@2.26.0
  - @memberjunction/data-context-server@2.26.0
  - @memberjunction/sqlserver-dataprovider@2.26.0
  - @memberjunction/aiengine@2.26.0
  - @memberjunction/ai-vectors-pinecone@2.26.0
  - @memberjunction/core-actions@2.26.0
  - @memberjunction/actions@2.26.0
  - @memberjunction/entity-communications-server@2.26.0
  - @memberjunction/doc-utils@2.26.0
  - @memberjunction/external-change-detection@2.26.0
  - @memberjunction/graphql-dataprovider@2.26.0
  - @memberjunction/core-entities@2.26.0
  - @memberjunction/queue@2.26.0
  - @memberjunction/storage@2.26.0
  - @memberjunction/templates@2.26.0
  - @memberjunction/skip-types@2.26.0
  - @memberjunction/ai@2.26.0
  - @memberjunction/ai-mistral@2.26.0
  - @memberjunction/ai-openai@2.26.0
  - @memberjunction/global@2.26.0

## 2.25.0

### Patch Changes

- 824eca2: Transaction Group improvements
- 86e6d3b: Finished debug for Variables support in transaction groups!
- 801a9db: assert -> with
- Updated dependencies [0647504]
- Updated dependencies [fd07dcd]
- Updated dependencies [26c990d]
- Updated dependencies [824eca2]
- Updated dependencies [86e6d3b]
  - @memberjunction/sqlserver-dataprovider@2.25.0
  - @memberjunction/core@2.25.0
  - @memberjunction/graphql-dataprovider@2.25.0
  - @memberjunction/external-change-detection@2.25.0
  - @memberjunction/aiengine@2.25.0
  - @memberjunction/ai-vectors-pinecone@2.25.0
  - @memberjunction/core-actions@2.25.0
  - @memberjunction/actions@2.25.0
  - @memberjunction/entity-communications-server@2.25.0
  - @memberjunction/doc-utils@2.25.0
  - @memberjunction/core-entities@2.25.0
  - @memberjunction/data-context@2.25.0
  - @memberjunction/queue@2.25.0
  - @memberjunction/storage@2.25.0
  - @memberjunction/templates@2.25.0
  - @memberjunction/skip-types@2.25.0
  - @memberjunction/data-context-server@2.25.0
  - @memberjunction/ai@2.25.0
  - @memberjunction/ai-mistral@2.25.0
  - @memberjunction/ai-openai@2.25.0
  - @memberjunction/global@2.25.0

## 2.24.1

### Patch Changes

- ff327ff: Fix module import syntax
- b59c0ac: fix logic in ask skip entity packing
  - @memberjunction/ai@2.24.1
  - @memberjunction/aiengine@2.24.1
  - @memberjunction/ai-mistral@2.24.1
  - @memberjunction/ai-openai@2.24.1
  - @memberjunction/ai-vectors-pinecone@2.24.1
  - @memberjunction/core-actions@2.24.1
  - @memberjunction/actions@2.24.1
  - @memberjunction/entity-communications-server@2.24.1
  - @memberjunction/doc-utils@2.24.1
  - @memberjunction/external-change-detection@2.24.1
  - @memberjunction/graphql-dataprovider@2.24.1
  - @memberjunction/core@2.24.1
  - @memberjunction/core-entities@2.24.1
  - @memberjunction/data-context@2.24.1
  - @memberjunction/data-context-server@2.24.1
  - @memberjunction/global@2.24.1
  - @memberjunction/queue@2.24.1
  - @memberjunction/storage@2.24.1
  - @memberjunction/sqlserver-dataprovider@2.24.1
  - @memberjunction/skip-types@2.24.1
  - @memberjunction/templates@2.24.1

## 2.24.0

### Minor Changes

- 7c6ff41: Updates to support a new Description field in the DataContextItem entity and flow from the Skip API response where Skip can add new items separately from the DATA_REQUESTED response phase via the new GetData GQL query that MJ Server now supports.
- 32331a6: Run codegen to genreate new resolvers for MJ Server with read + read/write datasources

### Patch Changes

- 85e4bbe: Change instance to static variables for MJServer Cloud Events functionality to prevent multiple subs as instances of Resolver Base are created/destroyed
- 3fa9e9a: Event raising for MJServer
- Updated dependencies [9cb85cc]
- Updated dependencies [7c6ff41]
  - @memberjunction/global@2.24.0
  - @memberjunction/core-entities@2.24.0
  - @memberjunction/data-context@2.24.0
  - @memberjunction/ai@2.24.0
  - @memberjunction/aiengine@2.24.0
  - @memberjunction/ai-mistral@2.24.0
  - @memberjunction/ai-openai@2.24.0
  - @memberjunction/ai-vectors-pinecone@2.24.0
  - @memberjunction/core-actions@2.24.0
  - @memberjunction/actions@2.24.0
  - @memberjunction/entity-communications-server@2.24.0
  - @memberjunction/doc-utils@2.24.0
  - @memberjunction/external-change-detection@2.24.0
  - @memberjunction/graphql-dataprovider@2.24.0
  - @memberjunction/core@2.24.0
  - @memberjunction/data-context-server@2.24.0
  - @memberjunction/queue@2.24.0
  - @memberjunction/storage@2.24.0
  - @memberjunction/sqlserver-dataprovider@2.24.0
  - @memberjunction/templates@2.24.0
  - @memberjunction/skip-types@2.24.0

## 2.23.2

### Patch Changes

- d69811b: Fix bug in RunView
  - @memberjunction/ai@2.23.2
  - @memberjunction/aiengine@2.23.2
  - @memberjunction/ai-mistral@2.23.2
  - @memberjunction/ai-openai@2.23.2
  - @memberjunction/ai-vectors-pinecone@2.23.2
  - @memberjunction/core-actions@2.23.2
  - @memberjunction/actions@2.23.2
  - @memberjunction/entity-communications-server@2.23.2
  - @memberjunction/doc-utils@2.23.2
  - @memberjunction/external-change-detection@2.23.2
  - @memberjunction/graphql-dataprovider@2.23.2
  - @memberjunction/core@2.23.2
  - @memberjunction/core-entities@2.23.2
  - @memberjunction/data-context@2.23.2
  - @memberjunction/data-context-server@2.23.2
  - @memberjunction/global@2.23.2
  - @memberjunction/queue@2.23.2
  - @memberjunction/storage@2.23.2
  - @memberjunction/sqlserver-dataprovider@2.23.2
  - @memberjunction/skip-types@2.23.2
  - @memberjunction/templates@2.23.2

## 2.23.1

### Patch Changes

- 3d67b82: Auto detect changes to data via SyncData/SyncUsersAndRoles and auto refresh the respective cache
  - @memberjunction/ai@2.23.1
  - @memberjunction/aiengine@2.23.1
  - @memberjunction/ai-mistral@2.23.1
  - @memberjunction/ai-openai@2.23.1
  - @memberjunction/ai-vectors-pinecone@2.23.1
  - @memberjunction/core-actions@2.23.1
  - @memberjunction/actions@2.23.1
  - @memberjunction/entity-communications-server@2.23.1
  - @memberjunction/doc-utils@2.23.1
  - @memberjunction/external-change-detection@2.23.1
  - @memberjunction/graphql-dataprovider@2.23.1
  - @memberjunction/core@2.23.1
  - @memberjunction/core-entities@2.23.1
  - @memberjunction/data-context@2.23.1
  - @memberjunction/data-context-server@2.23.1
  - @memberjunction/global@2.23.1
  - @memberjunction/queue@2.23.1
  - @memberjunction/storage@2.23.1
  - @memberjunction/sqlserver-dataprovider@2.23.1
  - @memberjunction/skip-types@2.23.1
  - @memberjunction/templates@2.23.1

## 2.23.0

### Patch Changes

- Updated dependencies [09d3fa9]
- Updated dependencies [38b7507]
  - @memberjunction/sqlserver-dataprovider@2.23.0
  - @memberjunction/global@2.23.0
  - @memberjunction/external-change-detection@2.23.0
  - @memberjunction/ai@2.23.0
  - @memberjunction/aiengine@2.23.0
  - @memberjunction/ai-mistral@2.23.0
  - @memberjunction/ai-openai@2.23.0
  - @memberjunction/ai-vectors-pinecone@2.23.0
  - @memberjunction/core-actions@2.23.0
  - @memberjunction/actions@2.23.0
  - @memberjunction/entity-communications-server@2.23.0
  - @memberjunction/doc-utils@2.23.0
  - @memberjunction/graphql-dataprovider@2.23.0
  - @memberjunction/core@2.23.0
  - @memberjunction/core-entities@2.23.0
  - @memberjunction/data-context@2.23.0
  - @memberjunction/data-context-server@2.23.0
  - @memberjunction/queue@2.23.0
  - @memberjunction/storage@2.23.0
  - @memberjunction/templates@2.23.0
  - @memberjunction/skip-types@2.23.0

## 2.22.2

### Patch Changes

- Updated dependencies [94ebf81]
  - @memberjunction/core@2.22.2
  - @memberjunction/aiengine@2.22.2
  - @memberjunction/ai-vectors-pinecone@2.22.2
  - @memberjunction/core-actions@2.22.2
  - @memberjunction/actions@2.22.2
  - @memberjunction/entity-communications-server@2.22.2
  - @memberjunction/doc-utils@2.22.2
  - @memberjunction/external-change-detection@2.22.2
  - @memberjunction/graphql-dataprovider@2.22.2
  - @memberjunction/core-entities@2.22.2
  - @memberjunction/data-context@2.22.2
  - @memberjunction/queue@2.22.2
  - @memberjunction/storage@2.22.2
  - @memberjunction/sqlserver-dataprovider@2.22.2
  - @memberjunction/templates@2.22.2
  - @memberjunction/skip-types@2.22.2
  - @memberjunction/data-context-server@2.22.2
  - @memberjunction/ai@2.22.2
  - @memberjunction/ai-mistral@2.22.2
  - @memberjunction/ai-openai@2.22.2
  - @memberjunction/global@2.22.2

## 2.22.1

### Patch Changes

- e8b3632: Updates to lockfile and publishing
  - @memberjunction/ai@2.22.1
  - @memberjunction/aiengine@2.22.1
  - @memberjunction/ai-mistral@2.22.1
  - @memberjunction/ai-openai@2.22.1
  - @memberjunction/ai-vectors-pinecone@2.22.1
  - @memberjunction/core-actions@2.22.1
  - @memberjunction/actions@2.22.1
  - @memberjunction/entity-communications-server@2.22.1
  - @memberjunction/doc-utils@2.22.1
  - @memberjunction/external-change-detection@2.22.1
  - @memberjunction/graphql-dataprovider@2.22.1
  - @memberjunction/core@2.22.1
  - @memberjunction/core-entities@2.22.1
  - @memberjunction/data-context@2.22.1
  - @memberjunction/data-context-server@2.22.1
  - @memberjunction/global@2.22.1
  - @memberjunction/queue@2.22.1
  - @memberjunction/storage@2.22.1
  - @memberjunction/sqlserver-dataprovider@2.22.1
  - @memberjunction/skip-types@2.22.1
  - @memberjunction/templates@2.22.1

## 2.22.0

### Patch Changes

- e9a6c78: Lock types/ws package to specific patch version
- Updated dependencies [12d2186]
- Updated dependencies [a598f1a]
- Updated dependencies [9660275]
  - @memberjunction/graphql-dataprovider@2.22.0
  - @memberjunction/core@2.22.0
  - @memberjunction/global@2.22.0
  - @memberjunction/aiengine@2.22.0
  - @memberjunction/ai-vectors-pinecone@2.22.0
  - @memberjunction/core-actions@2.22.0
  - @memberjunction/actions@2.22.0
  - @memberjunction/entity-communications-server@2.22.0
  - @memberjunction/doc-utils@2.22.0
  - @memberjunction/external-change-detection@2.22.0
  - @memberjunction/core-entities@2.22.0
  - @memberjunction/data-context@2.22.0
  - @memberjunction/queue@2.22.0
  - @memberjunction/storage@2.22.0
  - @memberjunction/sqlserver-dataprovider@2.22.0
  - @memberjunction/templates@2.22.0
  - @memberjunction/ai@2.22.0
  - @memberjunction/ai-mistral@2.22.0
  - @memberjunction/ai-openai@2.22.0
  - @memberjunction/data-context-server@2.22.0
  - @memberjunction/skip-types@2.22.0

This log was last generated on Thu, 06 Feb 2025 05:11:44 GMT and should not be manually modified.

<!-- Start content -->

## 2.21.0

Thu, 06 Feb 2025 05:11:44 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.21.0
- Bump @memberjunction/ai to v2.21.0
- Bump @memberjunction/ai-mistral to v2.21.0
- Bump @memberjunction/ai-openai to v2.21.0
- Bump @memberjunction/ai-vectors-pinecone to v2.21.0
- Bump @memberjunction/aiengine to v2.21.0
- Bump @memberjunction/core to v2.21.0
- Bump @memberjunction/core-actions to v2.21.0
- Bump @memberjunction/core-entities to v2.21.0
- Bump @memberjunction/data-context to v2.21.0
- Bump @memberjunction/data-context-server to v2.21.0
- Bump @memberjunction/doc-utils to v2.21.0
- Bump @memberjunction/entity-communications-server to v2.21.0
- Bump @memberjunction/external-change-detection to v2.21.0
- Bump @memberjunction/global to v2.21.0
- Bump @memberjunction/graphql-dataprovider to v2.21.0
- Bump @memberjunction/queue to v2.21.0
- Bump @memberjunction/skip-types to v2.21.0
- Bump @memberjunction/sqlserver-dataprovider to v2.21.0
- Bump @memberjunction/storage to v2.21.0
- Bump @memberjunction/templates to v2.21.0

## 2.20.3

Thu, 06 Feb 2025 04:34:26 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.20.3
- Bump @memberjunction/ai to v2.20.3
- Bump @memberjunction/ai-mistral to v2.20.3
- Bump @memberjunction/ai-openai to v2.20.3
- Bump @memberjunction/ai-vectors-pinecone to v2.20.3
- Bump @memberjunction/aiengine to v2.20.3
- Bump @memberjunction/core to v2.20.3
- Bump @memberjunction/core-actions to v2.20.3
- Bump @memberjunction/core-entities to v2.20.3
- Bump @memberjunction/data-context to v2.20.3
- Bump @memberjunction/data-context-server to v2.20.3
- Bump @memberjunction/doc-utils to v2.20.3
- Bump @memberjunction/entity-communications-server to v2.20.3
- Bump @memberjunction/external-change-detection to v2.20.3
- Bump @memberjunction/global to v2.20.3
- Bump @memberjunction/graphql-dataprovider to v2.20.3
- Bump @memberjunction/queue to v2.20.3
- Bump @memberjunction/skip-types to v2.20.3
- Bump @memberjunction/sqlserver-dataprovider to v2.20.3
- Bump @memberjunction/storage to v2.20.3
- Bump @memberjunction/templates to v2.20.3

## 2.20.2

Mon, 03 Feb 2025 01:16:07 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.20.2
- Bump @memberjunction/ai to v2.20.2
- Bump @memberjunction/ai-mistral to v2.20.2
- Bump @memberjunction/ai-openai to v2.20.2
- Bump @memberjunction/ai-vectors-pinecone to v2.20.2
- Bump @memberjunction/aiengine to v2.20.2
- Bump @memberjunction/core to v2.20.2
- Bump @memberjunction/core-actions to v2.20.2
- Bump @memberjunction/core-entities to v2.20.2
- Bump @memberjunction/data-context to v2.20.2
- Bump @memberjunction/data-context-server to v2.20.2
- Bump @memberjunction/doc-utils to v2.20.2
- Bump @memberjunction/entity-communications-server to v2.20.2
- Bump @memberjunction/external-change-detection to v2.20.2
- Bump @memberjunction/global to v2.20.2
- Bump @memberjunction/graphql-dataprovider to v2.20.2
- Bump @memberjunction/queue to v2.20.2
- Bump @memberjunction/skip-types to v2.20.2
- Bump @memberjunction/sqlserver-dataprovider to v2.20.2
- Bump @memberjunction/storage to v2.20.2
- Bump @memberjunction/templates to v2.20.2

## 2.20.1

Mon, 27 Jan 2025 02:32:09 GMT

### Patches

- Bump @memberjunction/actions to v2.20.1
- Bump @memberjunction/ai to v2.20.1
- Bump @memberjunction/ai-mistral to v2.20.1
- Bump @memberjunction/ai-openai to v2.20.1
- Bump @memberjunction/ai-vectors-pinecone to v2.20.1
- Bump @memberjunction/aiengine to v2.20.1
- Bump @memberjunction/core to v2.20.1
- Bump @memberjunction/core-actions to v2.20.1
- Bump @memberjunction/core-entities to v2.20.1
- Bump @memberjunction/data-context to v2.20.1
- Bump @memberjunction/data-context-server to v2.20.1
- Bump @memberjunction/doc-utils to v2.20.1
- Bump @memberjunction/entity-communications-server to v2.20.1
- Bump @memberjunction/external-change-detection to v2.20.1
- Bump @memberjunction/global to v2.20.1
- Bump @memberjunction/graphql-dataprovider to v2.20.1
- Bump @memberjunction/queue to v2.20.1
- Bump @memberjunction/skip-types to v2.20.1
- Bump @memberjunction/sqlserver-dataprovider to v2.20.1
- Bump @memberjunction/storage to v2.20.1
- Bump @memberjunction/templates to v2.20.1

## 2.20.0

Sun, 26 Jan 2025 20:07:03 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.20.0
- Bump @memberjunction/ai to v2.20.0
- Bump @memberjunction/ai-mistral to v2.20.0
- Bump @memberjunction/ai-openai to v2.20.0
- Bump @memberjunction/ai-vectors-pinecone to v2.20.0
- Bump @memberjunction/aiengine to v2.20.0
- Bump @memberjunction/core to v2.20.0
- Bump @memberjunction/core-actions to v2.20.0
- Bump @memberjunction/core-entities to v2.20.0
- Bump @memberjunction/data-context to v2.20.0
- Bump @memberjunction/data-context-server to v2.20.0
- Bump @memberjunction/doc-utils to v2.20.0
- Bump @memberjunction/entity-communications-server to v2.20.0
- Bump @memberjunction/external-change-detection to v2.20.0
- Bump @memberjunction/global to v2.20.0
- Bump @memberjunction/graphql-dataprovider to v2.20.0
- Bump @memberjunction/queue to v2.20.0
- Bump @memberjunction/skip-types to v2.20.0
- Bump @memberjunction/sqlserver-dataprovider to v2.20.0
- Bump @memberjunction/storage to v2.20.0
- Bump @memberjunction/templates to v2.20.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.19.5

Thu, 23 Jan 2025 21:51:08 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.19.5
- Bump @memberjunction/ai to v2.19.5
- Bump @memberjunction/ai-mistral to v2.19.5
- Bump @memberjunction/ai-openai to v2.19.5
- Bump @memberjunction/ai-vectors-pinecone to v2.19.5
- Bump @memberjunction/aiengine to v2.19.5
- Bump @memberjunction/core to v2.19.5
- Bump @memberjunction/core-actions to v2.19.5
- Bump @memberjunction/core-entities to v2.19.5
- Bump @memberjunction/data-context to v2.19.5
- Bump @memberjunction/data-context-server to v2.19.5
- Bump @memberjunction/doc-utils to v2.19.5
- Bump @memberjunction/entity-communications-server to v2.19.5
- Bump @memberjunction/external-change-detection to v2.19.5
- Bump @memberjunction/global to v2.19.5
- Bump @memberjunction/graphql-dataprovider to v2.19.5
- Bump @memberjunction/queue to v2.19.5
- Bump @memberjunction/skip-types to v2.19.5
- Bump @memberjunction/sqlserver-dataprovider to v2.19.5
- Bump @memberjunction/storage to v2.19.5
- Bump @memberjunction/templates to v2.19.5

## 2.19.4

Thu, 23 Jan 2025 17:28:51 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.19.4
- Bump @memberjunction/ai to v2.19.4
- Bump @memberjunction/ai-mistral to v2.19.4
- Bump @memberjunction/ai-openai to v2.19.4
- Bump @memberjunction/ai-vectors-pinecone to v2.19.4
- Bump @memberjunction/aiengine to v2.19.4
- Bump @memberjunction/core to v2.19.4
- Bump @memberjunction/core-actions to v2.19.4
- Bump @memberjunction/core-entities to v2.19.4
- Bump @memberjunction/data-context to v2.19.4
- Bump @memberjunction/data-context-server to v2.19.4
- Bump @memberjunction/doc-utils to v2.19.4
- Bump @memberjunction/entity-communications-server to v2.19.4
- Bump @memberjunction/external-change-detection to v2.19.4
- Bump @memberjunction/global to v2.19.4
- Bump @memberjunction/graphql-dataprovider to v2.19.4
- Bump @memberjunction/queue to v2.19.4
- Bump @memberjunction/skip-types to v2.19.4
- Bump @memberjunction/sqlserver-dataprovider to v2.19.4
- Bump @memberjunction/storage to v2.19.4
- Bump @memberjunction/templates to v2.19.4

## 2.19.3

Wed, 22 Jan 2025 21:05:42 GMT

### Patches

- Bump @memberjunction/actions to v2.19.3
- Bump @memberjunction/ai to v2.19.3
- Bump @memberjunction/ai-mistral to v2.19.3
- Bump @memberjunction/ai-openai to v2.19.3
- Bump @memberjunction/ai-vectors-pinecone to v2.19.3
- Bump @memberjunction/aiengine to v2.19.3
- Bump @memberjunction/core to v2.19.3
- Bump @memberjunction/core-actions to v2.19.3
- Bump @memberjunction/core-entities to v2.19.3
- Bump @memberjunction/data-context to v2.19.3
- Bump @memberjunction/data-context-server to v2.19.3
- Bump @memberjunction/doc-utils to v2.19.3
- Bump @memberjunction/entity-communications-server to v2.19.3
- Bump @memberjunction/external-change-detection to v2.19.3
- Bump @memberjunction/global to v2.19.3
- Bump @memberjunction/graphql-dataprovider to v2.19.3
- Bump @memberjunction/queue to v2.19.3
- Bump @memberjunction/skip-types to v2.19.3
- Bump @memberjunction/sqlserver-dataprovider to v2.19.3
- Bump @memberjunction/storage to v2.19.3
- Bump @memberjunction/templates to v2.19.3

## 2.19.2

Wed, 22 Jan 2025 16:39:41 GMT

### Patches

- Bump @memberjunction/actions to v2.19.2
- Bump @memberjunction/ai to v2.19.2
- Bump @memberjunction/ai-mistral to v2.19.2
- Bump @memberjunction/ai-openai to v2.19.2
- Bump @memberjunction/ai-vectors-pinecone to v2.19.2
- Bump @memberjunction/aiengine to v2.19.2
- Bump @memberjunction/core to v2.19.2
- Bump @memberjunction/core-actions to v2.19.2
- Bump @memberjunction/core-entities to v2.19.2
- Bump @memberjunction/data-context to v2.19.2
- Bump @memberjunction/data-context-server to v2.19.2
- Bump @memberjunction/doc-utils to v2.19.2
- Bump @memberjunction/entity-communications-server to v2.19.2
- Bump @memberjunction/external-change-detection to v2.19.2
- Bump @memberjunction/global to v2.19.2
- Bump @memberjunction/graphql-dataprovider to v2.19.2
- Bump @memberjunction/queue to v2.19.2
- Bump @memberjunction/skip-types to v2.19.2
- Bump @memberjunction/sqlserver-dataprovider to v2.19.2
- Bump @memberjunction/storage to v2.19.2
- Bump @memberjunction/templates to v2.19.2

## 2.19.1

Tue, 21 Jan 2025 14:07:27 GMT

### Patches

- Bump @memberjunction/actions to v2.19.1
- Bump @memberjunction/ai to v2.19.1
- Bump @memberjunction/ai-mistral to v2.19.1
- Bump @memberjunction/ai-openai to v2.19.1
- Bump @memberjunction/ai-vectors-pinecone to v2.19.1
- Bump @memberjunction/aiengine to v2.19.1
- Bump @memberjunction/core to v2.19.1
- Bump @memberjunction/core-actions to v2.19.1
- Bump @memberjunction/core-entities to v2.19.1
- Bump @memberjunction/data-context to v2.19.1
- Bump @memberjunction/data-context-server to v2.19.1
- Bump @memberjunction/doc-utils to v2.19.1
- Bump @memberjunction/entity-communications-server to v2.19.1
- Bump @memberjunction/external-change-detection to v2.19.1
- Bump @memberjunction/global to v2.19.1
- Bump @memberjunction/graphql-dataprovider to v2.19.1
- Bump @memberjunction/queue to v2.19.1
- Bump @memberjunction/skip-types to v2.19.1
- Bump @memberjunction/sqlserver-dataprovider to v2.19.1
- Bump @memberjunction/storage to v2.19.1
- Bump @memberjunction/templates to v2.19.1

## 2.19.0

Tue, 21 Jan 2025 00:15:47 GMT

### Minor changes

- Bump minor version (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.19.0
- Bump @memberjunction/ai to v2.19.0
- Bump @memberjunction/ai-mistral to v2.19.0
- Bump @memberjunction/ai-openai to v2.19.0
- Bump @memberjunction/ai-vectors-pinecone to v2.19.0
- Bump @memberjunction/aiengine to v2.19.0
- Bump @memberjunction/core to v2.19.0
- Bump @memberjunction/core-actions to v2.19.0
- Bump @memberjunction/core-entities to v2.19.0
- Bump @memberjunction/data-context to v2.19.0
- Bump @memberjunction/data-context-server to v2.19.0
- Bump @memberjunction/doc-utils to v2.19.0
- Bump @memberjunction/entity-communications-server to v2.19.0
- Bump @memberjunction/external-change-detection to v2.19.0
- Bump @memberjunction/global to v2.19.0
- Bump @memberjunction/graphql-dataprovider to v2.19.0
- Bump @memberjunction/queue to v2.19.0
- Bump @memberjunction/skip-types to v2.19.0
- Bump @memberjunction/sqlserver-dataprovider to v2.19.0
- Bump @memberjunction/storage to v2.19.0
- Bump @memberjunction/templates to v2.19.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.18.3

Fri, 17 Jan 2025 01:58:34 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.18.3
- Bump @memberjunction/ai to v2.18.3
- Bump @memberjunction/ai-mistral to v2.18.3
- Bump @memberjunction/ai-openai to v2.18.3
- Bump @memberjunction/ai-vectors-pinecone to v2.18.3
- Bump @memberjunction/aiengine to v2.18.3
- Bump @memberjunction/core to v2.18.3
- Bump @memberjunction/core-actions to v2.18.3
- Bump @memberjunction/core-entities to v2.18.3
- Bump @memberjunction/data-context to v2.18.3
- Bump @memberjunction/data-context-server to v2.18.3
- Bump @memberjunction/doc-utils to v2.18.3
- Bump @memberjunction/entity-communications-server to v2.18.3
- Bump @memberjunction/external-change-detection to v2.18.3
- Bump @memberjunction/global to v2.18.3
- Bump @memberjunction/graphql-dataprovider to v2.18.3
- Bump @memberjunction/queue to v2.18.3
- Bump @memberjunction/skip-types to v2.18.3
- Bump @memberjunction/sqlserver-dataprovider to v2.18.3
- Bump @memberjunction/storage to v2.18.3
- Bump @memberjunction/templates to v2.18.3

## 2.18.2

Thu, 16 Jan 2025 22:06:37 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.18.2
- Bump @memberjunction/ai to v2.18.2
- Bump @memberjunction/ai-mistral to v2.18.2
- Bump @memberjunction/ai-openai to v2.18.2
- Bump @memberjunction/ai-vectors-pinecone to v2.18.2
- Bump @memberjunction/aiengine to v2.18.2
- Bump @memberjunction/core to v2.18.2
- Bump @memberjunction/core-actions to v2.18.2
- Bump @memberjunction/core-entities to v2.18.2
- Bump @memberjunction/data-context to v2.18.2
- Bump @memberjunction/data-context-server to v2.18.2
- Bump @memberjunction/doc-utils to v2.18.2
- Bump @memberjunction/entity-communications-server to v2.18.2
- Bump @memberjunction/external-change-detection to v2.18.2
- Bump @memberjunction/global to v2.18.2
- Bump @memberjunction/graphql-dataprovider to v2.18.2
- Bump @memberjunction/queue to v2.18.2
- Bump @memberjunction/skip-types to v2.18.2
- Bump @memberjunction/sqlserver-dataprovider to v2.18.2
- Bump @memberjunction/storage to v2.18.2
- Bump @memberjunction/templates to v2.18.2

## 2.18.1

Thu, 16 Jan 2025 16:25:06 GMT

### Patches

- Bump @memberjunction/actions to v2.18.1
- Bump @memberjunction/ai to v2.18.1
- Bump @memberjunction/ai-mistral to v2.18.1
- Bump @memberjunction/ai-openai to v2.18.1
- Bump @memberjunction/ai-vectors-pinecone to v2.18.1
- Bump @memberjunction/aiengine to v2.18.1
- Bump @memberjunction/core to v2.18.1
- Bump @memberjunction/core-actions to v2.18.1
- Bump @memberjunction/core-entities to v2.18.1
- Bump @memberjunction/data-context to v2.18.1
- Bump @memberjunction/data-context-server to v2.18.1
- Bump @memberjunction/doc-utils to v2.18.1
- Bump @memberjunction/entity-communications-server to v2.18.1
- Bump @memberjunction/external-change-detection to v2.18.1
- Bump @memberjunction/global to v2.18.1
- Bump @memberjunction/graphql-dataprovider to v2.18.1
- Bump @memberjunction/queue to v2.18.1
- Bump @memberjunction/skip-types to v2.18.1
- Bump @memberjunction/sqlserver-dataprovider to v2.18.1
- Bump @memberjunction/storage to v2.18.1
- Bump @memberjunction/templates to v2.18.1

## 2.18.0

Thu, 16 Jan 2025 06:06:20 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.18.0
- Bump @memberjunction/ai to v2.18.0
- Bump @memberjunction/ai-mistral to v2.18.0
- Bump @memberjunction/ai-openai to v2.18.0
- Bump @memberjunction/ai-vectors-pinecone to v2.18.0
- Bump @memberjunction/aiengine to v2.18.0
- Bump @memberjunction/core to v2.18.0
- Bump @memberjunction/core-actions to v2.18.0
- Bump @memberjunction/core-entities to v2.18.0
- Bump @memberjunction/data-context to v2.18.0
- Bump @memberjunction/data-context-server to v2.18.0
- Bump @memberjunction/doc-utils to v2.18.0
- Bump @memberjunction/entity-communications-server to v2.18.0
- Bump @memberjunction/external-change-detection to v2.18.0
- Bump @memberjunction/global to v2.18.0
- Bump @memberjunction/graphql-dataprovider to v2.18.0
- Bump @memberjunction/queue to v2.18.0
- Bump @memberjunction/skip-types to v2.18.0
- Bump @memberjunction/sqlserver-dataprovider to v2.18.0
- Bump @memberjunction/storage to v2.18.0
- Bump @memberjunction/templates to v2.18.0

## 2.17.0

Wed, 15 Jan 2025 03:17:07 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.17.0
- Bump @memberjunction/ai to v2.17.0
- Bump @memberjunction/ai-mistral to v2.17.0
- Bump @memberjunction/ai-openai to v2.17.0
- Bump @memberjunction/ai-vectors-pinecone to v2.17.0
- Bump @memberjunction/aiengine to v2.17.0
- Bump @memberjunction/core to v2.17.0
- Bump @memberjunction/core-actions to v2.17.0
- Bump @memberjunction/core-entities to v2.17.0
- Bump @memberjunction/data-context to v2.17.0
- Bump @memberjunction/data-context-server to v2.17.0
- Bump @memberjunction/doc-utils to v2.17.0
- Bump @memberjunction/entity-communications-server to v2.17.0
- Bump @memberjunction/external-change-detection to v2.17.0
- Bump @memberjunction/global to v2.17.0
- Bump @memberjunction/graphql-dataprovider to v2.17.0
- Bump @memberjunction/queue to v2.17.0
- Bump @memberjunction/skip-types to v2.17.0
- Bump @memberjunction/sqlserver-dataprovider to v2.17.0
- Bump @memberjunction/storage to v2.17.0
- Bump @memberjunction/templates to v2.17.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.16.1

Tue, 14 Jan 2025 14:12:27 GMT

### Patches

- Fix for SQL scripts (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.16.1
- Bump @memberjunction/ai to v2.16.1
- Bump @memberjunction/ai-mistral to v2.16.1
- Bump @memberjunction/ai-openai to v2.16.1
- Bump @memberjunction/ai-vectors-pinecone to v2.16.1
- Bump @memberjunction/aiengine to v2.16.1
- Bump @memberjunction/core to v2.16.1
- Bump @memberjunction/core-actions to v2.16.1
- Bump @memberjunction/core-entities to v2.16.1
- Bump @memberjunction/data-context to v2.16.1
- Bump @memberjunction/data-context-server to v2.16.1
- Bump @memberjunction/doc-utils to v2.16.1
- Bump @memberjunction/entity-communications-server to v2.16.1
- Bump @memberjunction/external-change-detection to v2.16.1
- Bump @memberjunction/global to v2.16.1
- Bump @memberjunction/graphql-dataprovider to v2.16.1
- Bump @memberjunction/queue to v2.16.1
- Bump @memberjunction/skip-types to v2.16.1
- Bump @memberjunction/sqlserver-dataprovider to v2.16.1
- Bump @memberjunction/storage to v2.16.1
- Bump @memberjunction/templates to v2.16.1

## 2.16.0

Tue, 14 Jan 2025 03:59:31 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.16.0
- Bump @memberjunction/ai to v2.16.0
- Bump @memberjunction/ai-mistral to v2.16.0
- Bump @memberjunction/ai-openai to v2.16.0
- Bump @memberjunction/ai-vectors-pinecone to v2.16.0
- Bump @memberjunction/aiengine to v2.16.0
- Bump @memberjunction/core to v2.16.0
- Bump @memberjunction/core-actions to v2.16.0
- Bump @memberjunction/core-entities to v2.16.0
- Bump @memberjunction/data-context to v2.16.0
- Bump @memberjunction/data-context-server to v2.16.0
- Bump @memberjunction/doc-utils to v2.16.0
- Bump @memberjunction/entity-communications-server to v2.16.0
- Bump @memberjunction/external-change-detection to v2.16.0
- Bump @memberjunction/global to v2.16.0
- Bump @memberjunction/graphql-dataprovider to v2.16.0
- Bump @memberjunction/queue to v2.16.0
- Bump @memberjunction/skip-types to v2.16.0
- Bump @memberjunction/sqlserver-dataprovider to v2.16.0
- Bump @memberjunction/storage to v2.16.0
- Bump @memberjunction/templates to v2.16.0

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)

## 2.15.2

Mon, 13 Jan 2025 18:14:27 GMT

### Patches

- Bump patch version (craig@memberjunction.com)
- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump patch version (craig@memberjunction.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Bump @memberjunction/actions to v2.15.2
- Bump @memberjunction/ai to v2.15.2
- Bump @memberjunction/ai-mistral to v2.15.2
- Bump @memberjunction/ai-openai to v2.15.2
- Bump @memberjunction/ai-vectors-pinecone to v2.15.2
- Bump @memberjunction/aiengine to v2.15.2
- Bump @memberjunction/core to v2.15.2
- Bump @memberjunction/core-actions to v2.15.2
- Bump @memberjunction/core-entities to v2.15.2
- Bump @memberjunction/data-context to v2.15.2
- Bump @memberjunction/data-context-server to v2.15.2
- Bump @memberjunction/doc-utils to v2.15.2
- Bump @memberjunction/entity-communications-server to v2.15.2
- Bump @memberjunction/external-change-detection to v2.15.2
- Bump @memberjunction/global to v2.15.2
- Bump @memberjunction/queue to v2.15.2
- Bump @memberjunction/skip-types to v2.15.2
- Bump @memberjunction/sqlserver-dataprovider to v2.15.2
- Bump @memberjunction/graphql-dataprovider to v2.15.2
- Bump @memberjunction/storage to v2.15.2
- Bump @memberjunction/templates to v2.15.2

## 2.14.0

Wed, 08 Jan 2025 04:33:32 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.14.0
- Bump @memberjunction/ai to v2.14.0
- Bump @memberjunction/ai-mistral to v2.14.0
- Bump @memberjunction/ai-openai to v2.14.0
- Bump @memberjunction/ai-vectors-pinecone to v2.14.0
- Bump @memberjunction/aiengine to v2.14.0
- Bump @memberjunction/core to v2.14.0
- Bump @memberjunction/core-actions to v2.14.0
- Bump @memberjunction/core-entities to v2.14.0
- Bump @memberjunction/data-context to v2.14.0
- Bump @memberjunction/data-context-server to v2.14.0
- Bump @memberjunction/doc-utils to v2.14.0
- Bump @memberjunction/entity-communications-server to v2.14.0
- Bump @memberjunction/external-change-detection to v2.14.0
- Bump @memberjunction/global to v2.14.0
- Bump @memberjunction/queue to v2.14.0
- Bump @memberjunction/skip-types to v2.14.0
- Bump @memberjunction/sqlserver-dataprovider to v2.14.0
- Bump @memberjunction/graphql-dataprovider to v2.14.0
- Bump @memberjunction/storage to v2.14.0
- Bump @memberjunction/templates to v2.14.0

## 2.13.4

Sun, 22 Dec 2024 04:19:34 GMT

### Patches

- Bump @memberjunction/actions to v2.13.4
- Bump @memberjunction/ai to v2.13.4
- Bump @memberjunction/ai-mistral to v2.13.4
- Bump @memberjunction/ai-openai to v2.13.4
- Bump @memberjunction/ai-vectors-pinecone to v2.13.4
- Bump @memberjunction/aiengine to v2.13.4
- Bump @memberjunction/core to v2.13.4
- Bump @memberjunction/core-actions to v2.13.4
- Bump @memberjunction/core-entities to v2.13.4
- Bump @memberjunction/data-context to v2.13.4
- Bump @memberjunction/data-context-server to v2.13.4
- Bump @memberjunction/doc-utils to v2.13.4
- Bump @memberjunction/entity-communications-server to v2.13.4
- Bump @memberjunction/external-change-detection to v2.13.4
- Bump @memberjunction/global to v2.13.4
- Bump @memberjunction/queue to v2.13.4
- Bump @memberjunction/skip-types to v2.13.4
- Bump @memberjunction/sqlserver-dataprovider to v2.13.4
- Bump @memberjunction/graphql-dataprovider to v2.13.4
- Bump @memberjunction/storage to v2.13.4
- Bump @memberjunction/templates to v2.13.4

## 2.13.3

Sat, 21 Dec 2024 21:46:44 GMT

### Patches

- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (craig@memberjunction.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.13.3
- Bump @memberjunction/ai to v2.13.3
- Bump @memberjunction/ai-mistral to v2.13.3
- Bump @memberjunction/ai-openai to v2.13.3
- Bump @memberjunction/ai-vectors-pinecone to v2.13.3
- Bump @memberjunction/aiengine to v2.13.3
- Bump @memberjunction/core to v2.13.3
- Bump @memberjunction/core-actions to v2.13.3
- Bump @memberjunction/core-entities to v2.13.3
- Bump @memberjunction/data-context to v2.13.3
- Bump @memberjunction/data-context-server to v2.13.3
- Bump @memberjunction/doc-utils to v2.13.3
- Bump @memberjunction/entity-communications-server to v2.13.3
- Bump @memberjunction/external-change-detection to v2.13.3
- Bump @memberjunction/global to v2.13.3
- Bump @memberjunction/queue to v2.13.3
- Bump @memberjunction/skip-types to v2.13.3
- Bump @memberjunction/sqlserver-dataprovider to v2.13.3
- Bump @memberjunction/graphql-dataprovider to v2.13.3
- Bump @memberjunction/storage to v2.13.3
- Bump @memberjunction/templates to v2.13.3

## 2.13.2

Tue, 03 Dec 2024 23:30:43 GMT

### Patches

- Bump @memberjunction/actions to v2.13.2
- Bump @memberjunction/ai to v2.13.2
- Bump @memberjunction/ai-mistral to v2.13.2
- Bump @memberjunction/ai-openai to v2.13.2
- Bump @memberjunction/ai-vectors-pinecone to v2.13.2
- Bump @memberjunction/aiengine to v2.13.2
- Bump @memberjunction/core to v2.13.2
- Bump @memberjunction/core-actions to v2.13.2
- Bump @memberjunction/core-entities to v2.13.2
- Bump @memberjunction/data-context to v2.13.2
- Bump @memberjunction/data-context-server to v2.13.2
- Bump @memberjunction/doc-utils to v2.13.2
- Bump @memberjunction/entity-communications-server to v2.13.2
- Bump @memberjunction/external-change-detection to v2.13.2
- Bump @memberjunction/global to v2.13.2
- Bump @memberjunction/queue to v2.13.2
- Bump @memberjunction/skip-types to v2.13.2
- Bump @memberjunction/sqlserver-dataprovider to v2.13.2
- Bump @memberjunction/graphql-dataprovider to v2.13.2
- Bump @memberjunction/storage to v2.13.2
- Bump @memberjunction/templates to v2.13.2

## 2.13.1

Wed, 27 Nov 2024 20:42:53 GMT

### Patches

- Bump @memberjunction/actions to v2.13.1
- Bump @memberjunction/ai to v2.13.1
- Bump @memberjunction/ai-mistral to v2.13.1
- Bump @memberjunction/ai-openai to v2.13.1
- Bump @memberjunction/ai-vectors-pinecone to v2.13.1
- Bump @memberjunction/aiengine to v2.13.1
- Bump @memberjunction/core to v2.13.1
- Bump @memberjunction/core-actions to v2.13.1
- Bump @memberjunction/core-entities to v2.13.1
- Bump @memberjunction/data-context to v2.13.1
- Bump @memberjunction/data-context-server to v2.13.1
- Bump @memberjunction/doc-utils to v2.13.1
- Bump @memberjunction/entity-communications-server to v2.13.1
- Bump @memberjunction/external-change-detection to v2.13.1
- Bump @memberjunction/global to v2.13.1
- Bump @memberjunction/queue to v2.13.1
- Bump @memberjunction/skip-types to v2.13.1
- Bump @memberjunction/sqlserver-dataprovider to v2.13.1
- Bump @memberjunction/graphql-dataprovider to v2.13.1
- Bump @memberjunction/storage to v2.13.1
- Bump @memberjunction/templates to v2.13.1

## 2.13.0

Wed, 20 Nov 2024 19:21:35 GMT

### Minor changes

- Bump @memberjunction/actions to v2.13.0
- Bump @memberjunction/ai to v2.13.0
- Bump @memberjunction/ai-mistral to v2.13.0
- Bump @memberjunction/ai-openai to v2.13.0
- Bump @memberjunction/ai-vectors-pinecone to v2.13.0
- Bump @memberjunction/aiengine to v2.13.0
- Bump @memberjunction/core to v2.13.0
- Bump @memberjunction/core-actions to v2.13.0
- Bump @memberjunction/core-entities to v2.13.0
- Bump @memberjunction/data-context to v2.13.0
- Bump @memberjunction/data-context-server to v2.13.0
- Bump @memberjunction/doc-utils to v2.13.0
- Bump @memberjunction/entity-communications-server to v2.13.0
- Bump @memberjunction/external-change-detection to v2.13.0
- Bump @memberjunction/global to v2.13.0
- Bump @memberjunction/queue to v2.13.0
- Bump @memberjunction/skip-types to v2.13.0
- Bump @memberjunction/sqlserver-dataprovider to v2.13.0
- Bump @memberjunction/graphql-dataprovider to v2.13.0
- Bump @memberjunction/storage to v2.13.0
- Bump @memberjunction/templates to v2.13.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.12.0

Mon, 04 Nov 2024 23:07:22 GMT

### Minor changes

- Bump @memberjunction/actions to v2.12.0
- Bump @memberjunction/ai to v2.12.0
- Bump @memberjunction/ai-mistral to v2.12.0
- Bump @memberjunction/ai-openai to v2.12.0
- Bump @memberjunction/ai-vectors-pinecone to v2.12.0
- Bump @memberjunction/aiengine to v2.12.0
- Bump @memberjunction/core to v2.12.0
- Bump @memberjunction/core-actions to v2.12.0
- Bump @memberjunction/core-entities to v2.12.0
- Bump @memberjunction/data-context to v2.12.0
- Bump @memberjunction/data-context-server to v2.12.0
- Bump @memberjunction/doc-utils to v2.12.0
- Bump @memberjunction/entity-communications-server to v2.12.0
- Bump @memberjunction/external-change-detection to v2.12.0
- Bump @memberjunction/global to v2.12.0
- Bump @memberjunction/queue to v2.12.0
- Bump @memberjunction/skip-types to v2.12.0
- Bump @memberjunction/sqlserver-dataprovider to v2.12.0
- Bump @memberjunction/graphql-dataprovider to v2.12.0
- Bump @memberjunction/storage to v2.12.0
- Bump @memberjunction/templates to v2.12.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)

## 2.11.0

Thu, 24 Oct 2024 15:33:07 GMT

### Minor changes

- Bump @memberjunction/actions to v2.11.0
- Bump @memberjunction/ai to v2.11.0
- Bump @memberjunction/ai-mistral to v2.11.0
- Bump @memberjunction/ai-openai to v2.11.0
- Bump @memberjunction/ai-vectors-pinecone to v2.11.0
- Bump @memberjunction/aiengine to v2.11.0
- Bump @memberjunction/core to v2.11.0
- Bump @memberjunction/core-actions to v2.11.0
- Bump @memberjunction/core-entities to v2.11.0
- Bump @memberjunction/data-context to v2.11.0
- Bump @memberjunction/data-context-server to v2.11.0
- Bump @memberjunction/doc-utils to v2.11.0
- Bump @memberjunction/entity-communications-server to v2.11.0
- Bump @memberjunction/external-change-detection to v2.11.0
- Bump @memberjunction/global to v2.11.0
- Bump @memberjunction/queue to v2.11.0
- Bump @memberjunction/skip-types to v2.11.0
- Bump @memberjunction/sqlserver-dataprovider to v2.11.0
- Bump @memberjunction/graphql-dataprovider to v2.11.0
- Bump @memberjunction/storage to v2.11.0
- Bump @memberjunction/templates to v2.11.0

### Patches

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)

## 2.10.0

Wed, 23 Oct 2024 22:49:59 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.10.0
- Bump @memberjunction/ai to v2.10.0
- Bump @memberjunction/ai-mistral to v2.10.0
- Bump @memberjunction/ai-openai to v2.10.0
- Bump @memberjunction/ai-vectors-pinecone to v2.10.0
- Bump @memberjunction/aiengine to v2.10.0
- Bump @memberjunction/core to v2.10.0
- Bump @memberjunction/core-actions to v2.10.0
- Bump @memberjunction/core-entities to v2.10.0
- Bump @memberjunction/data-context to v2.10.0
- Bump @memberjunction/data-context-server to v2.10.0
- Bump @memberjunction/doc-utils to v2.10.0
- Bump @memberjunction/entity-communications-server to v2.10.0
- Bump @memberjunction/external-change-detection to v2.10.0
- Bump @memberjunction/global to v2.10.0
- Bump @memberjunction/queue to v2.10.0
- Bump @memberjunction/skip-types to v2.10.0
- Bump @memberjunction/sqlserver-dataprovider to v2.10.0
- Bump @memberjunction/graphql-dataprovider to v2.10.0
- Bump @memberjunction/storage to v2.10.0
- Bump @memberjunction/templates to v2.10.0

## 2.9.0

Tue, 22 Oct 2024 14:57:08 GMT

### Minor changes

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)
- Bump @memberjunction/actions to v2.9.0
- Bump @memberjunction/ai to v2.9.0
- Bump @memberjunction/ai-mistral to v2.9.0
- Bump @memberjunction/ai-openai to v2.9.0
- Bump @memberjunction/ai-vectors-pinecone to v2.9.0
- Bump @memberjunction/aiengine to v2.9.0
- Bump @memberjunction/core to v2.9.0
- Bump @memberjunction/core-actions to v2.9.0
- Bump @memberjunction/core-entities to v2.9.0
- Bump @memberjunction/data-context to v2.9.0
- Bump @memberjunction/data-context-server to v2.9.0
- Bump @memberjunction/doc-utils to v2.9.0
- Bump @memberjunction/entity-communications-server to v2.9.0
- Bump @memberjunction/external-change-detection to v2.9.0
- Bump @memberjunction/global to v2.9.0
- Bump @memberjunction/queue to v2.9.0
- Bump @memberjunction/skip-types to v2.9.0
- Bump @memberjunction/sqlserver-dataprovider to v2.9.0
- Bump @memberjunction/graphql-dataprovider to v2.9.0
- Bump @memberjunction/storage to v2.9.0
- Bump @memberjunction/templates to v2.9.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.8.0

Tue, 15 Oct 2024 17:01:03 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.8.0
- Bump @memberjunction/ai to v2.8.0
- Bump @memberjunction/ai-mistral to v2.8.0
- Bump @memberjunction/ai-openai to v2.8.0
- Bump @memberjunction/ai-vectors-pinecone to v2.8.0
- Bump @memberjunction/aiengine to v2.8.0
- Bump @memberjunction/core to v2.8.0
- Bump @memberjunction/core-actions to v2.8.0
- Bump @memberjunction/core-entities to v2.8.0
- Bump @memberjunction/data-context to v2.8.0
- Bump @memberjunction/data-context-server to v2.8.0
- Bump @memberjunction/doc-utils to v2.8.0
- Bump @memberjunction/entity-communications-server to v2.8.0
- Bump @memberjunction/external-change-detection to v2.8.0
- Bump @memberjunction/global to v2.8.0
- Bump @memberjunction/queue to v2.8.0
- Bump @memberjunction/skip-types to v2.8.0
- Bump @memberjunction/sqlserver-dataprovider to v2.8.0
- Bump @memberjunction/graphql-dataprovider to v2.8.0
- Bump @memberjunction/storage to v2.8.0
- Bump @memberjunction/templates to v2.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.7.1

Tue, 08 Oct 2024 22:16:58 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.7.1
- Bump @memberjunction/ai to v2.7.1
- Bump @memberjunction/ai-mistral to v2.7.1
- Bump @memberjunction/ai-openai to v2.7.1
- Bump @memberjunction/ai-vectors-pinecone to v2.7.1
- Bump @memberjunction/aiengine to v2.7.1
- Bump @memberjunction/core to v2.7.1
- Bump @memberjunction/core-actions to v2.7.1
- Bump @memberjunction/core-entities to v2.7.1
- Bump @memberjunction/data-context to v2.7.1
- Bump @memberjunction/data-context-server to v2.7.1
- Bump @memberjunction/doc-utils to v2.7.1
- Bump @memberjunction/entity-communications-server to v2.7.1
- Bump @memberjunction/external-change-detection to v2.7.1
- Bump @memberjunction/global to v2.7.1
- Bump @memberjunction/queue to v2.7.1
- Bump @memberjunction/skip-types to v2.7.1
- Bump @memberjunction/sqlserver-dataprovider to v2.7.1
- Bump @memberjunction/graphql-dataprovider to v2.7.1
- Bump @memberjunction/storage to v2.7.1
- Bump @memberjunction/templates to v2.7.1

## 2.7.0

Thu, 03 Oct 2024 23:03:31 GMT

### Minor changes

- Bump minor version (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.7.0
- Bump @memberjunction/ai to v2.7.0
- Bump @memberjunction/ai-mistral to v2.7.0
- Bump @memberjunction/ai-openai to v2.7.0
- Bump @memberjunction/ai-vectors-pinecone to v2.7.0
- Bump @memberjunction/aiengine to v2.7.0
- Bump @memberjunction/core to v2.7.0
- Bump @memberjunction/core-actions to v2.7.0
- Bump @memberjunction/core-entities to v2.7.0
- Bump @memberjunction/data-context to v2.7.0
- Bump @memberjunction/data-context-server to v2.7.0
- Bump @memberjunction/doc-utils to v2.7.0
- Bump @memberjunction/entity-communications-server to v2.7.0
- Bump @memberjunction/external-change-detection to v2.7.0
- Bump @memberjunction/global to v2.7.0
- Bump @memberjunction/queue to v2.7.0
- Bump @memberjunction/skip-types to v2.7.0
- Bump @memberjunction/sqlserver-dataprovider to v2.7.0
- Bump @memberjunction/graphql-dataprovider to v2.7.0
- Bump @memberjunction/storage to v2.7.0
- Bump @memberjunction/templates to v2.7.0

### Patches

- Applying package updates [skip ci] (nico.ortiz@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.6.1

Mon, 30 Sep 2024 15:55:48 GMT

### Patches

- Bump @memberjunction/actions to v2.6.1
- Bump @memberjunction/ai to v2.6.1
- Bump @memberjunction/ai-mistral to v2.6.1
- Bump @memberjunction/ai-openai to v2.6.1
- Bump @memberjunction/ai-vectors-pinecone to v2.6.1
- Bump @memberjunction/aiengine to v2.6.1
- Bump @memberjunction/core to v2.6.1
- Bump @memberjunction/core-actions to v2.6.1
- Bump @memberjunction/core-entities to v2.6.1
- Bump @memberjunction/data-context to v2.6.1
- Bump @memberjunction/data-context-server to v2.6.1
- Bump @memberjunction/doc-utils to v2.6.1
- Bump @memberjunction/entity-communications-server to v2.6.1
- Bump @memberjunction/external-change-detection to v2.6.1
- Bump @memberjunction/global to v2.6.1
- Bump @memberjunction/queue to v2.6.1
- Bump @memberjunction/skip-types to v2.6.1
- Bump @memberjunction/sqlserver-dataprovider to v2.6.1
- Bump @memberjunction/graphql-dataprovider to v2.6.1
- Bump @memberjunction/storage to v2.6.1
- Bump @memberjunction/templates to v2.6.1

## 2.6.0

Sat, 28 Sep 2024 00:19:39 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.6.0
- Bump @memberjunction/ai to v2.6.0
- Bump @memberjunction/ai-mistral to v2.6.0
- Bump @memberjunction/ai-openai to v2.6.0
- Bump @memberjunction/ai-vectors-pinecone to v2.6.0
- Bump @memberjunction/aiengine to v2.6.0
- Bump @memberjunction/core to v2.6.0
- Bump @memberjunction/core-actions to v2.6.0
- Bump @memberjunction/core-entities to v2.6.0
- Bump @memberjunction/data-context to v2.6.0
- Bump @memberjunction/data-context-server to v2.6.0
- Bump @memberjunction/doc-utils to v2.6.0
- Bump @memberjunction/entity-communications-server to v2.6.0
- Bump @memberjunction/external-change-detection to v2.6.0
- Bump @memberjunction/global to v2.6.0
- Bump @memberjunction/queue to v2.6.0
- Bump @memberjunction/skip-types to v2.6.0
- Bump @memberjunction/sqlserver-dataprovider to v2.6.0
- Bump @memberjunction/graphql-dataprovider to v2.6.0
- Bump @memberjunction/storage to v2.6.0
- Bump @memberjunction/templates to v2.6.0

## 2.5.2

Sat, 28 Sep 2024 00:06:02 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.5.2
- Bump @memberjunction/ai to v2.5.2
- Bump @memberjunction/ai-mistral to v2.5.2
- Bump @memberjunction/ai-openai to v2.5.2
- Bump @memberjunction/ai-vectors-pinecone to v2.5.2
- Bump @memberjunction/aiengine to v2.5.2
- Bump @memberjunction/core to v2.5.2
- Bump @memberjunction/core-actions to v2.5.2
- Bump @memberjunction/core-entities to v2.5.2
- Bump @memberjunction/data-context to v2.5.2
- Bump @memberjunction/data-context-server to v2.5.2
- Bump @memberjunction/doc-utils to v2.5.2
- Bump @memberjunction/entity-communications-server to v2.5.2
- Bump @memberjunction/external-change-detection to v2.5.2
- Bump @memberjunction/global to v2.5.2
- Bump @memberjunction/queue to v2.5.2
- Bump @memberjunction/skip-types to v2.5.2
- Bump @memberjunction/sqlserver-dataprovider to v2.5.2
- Bump @memberjunction/graphql-dataprovider to v2.5.2
- Bump @memberjunction/storage to v2.5.2
- Bump @memberjunction/templates to v2.5.2

## 2.5.1

Fri, 20 Sep 2024 17:51:58 GMT

### Patches

- Bump @memberjunction/actions to v2.5.1
- Bump @memberjunction/ai to v2.5.1
- Bump @memberjunction/ai-mistral to v2.5.1
- Bump @memberjunction/ai-openai to v2.5.1
- Bump @memberjunction/ai-vectors-pinecone to v2.5.1
- Bump @memberjunction/aiengine to v2.5.1
- Bump @memberjunction/core to v2.5.1
- Bump @memberjunction/core-actions to v2.5.1
- Bump @memberjunction/core-entities to v2.5.1
- Bump @memberjunction/data-context to v2.5.1
- Bump @memberjunction/data-context-server to v2.5.1
- Bump @memberjunction/doc-utils to v2.5.1
- Bump @memberjunction/entity-communications-server to v2.5.1
- Bump @memberjunction/external-change-detection to v2.5.1
- Bump @memberjunction/global to v2.5.1
- Bump @memberjunction/queue to v2.5.1
- Bump @memberjunction/skip-types to v2.5.1
- Bump @memberjunction/sqlserver-dataprovider to v2.5.1
- Bump @memberjunction/graphql-dataprovider to v2.5.1
- Bump @memberjunction/storage to v2.5.1
- Bump @memberjunction/templates to v2.5.1

## 2.5.0

Fri, 20 Sep 2024 16:17:06 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.5.0
- Bump @memberjunction/ai to v2.5.0
- Bump @memberjunction/ai-mistral to v2.5.0
- Bump @memberjunction/ai-openai to v2.5.0
- Bump @memberjunction/ai-vectors-pinecone to v2.5.0
- Bump @memberjunction/aiengine to v2.5.0
- Bump @memberjunction/core to v2.5.0
- Bump @memberjunction/core-actions to v2.5.0
- Bump @memberjunction/core-entities to v2.5.0
- Bump @memberjunction/data-context to v2.5.0
- Bump @memberjunction/data-context-server to v2.5.0
- Bump @memberjunction/doc-utils to v2.5.0
- Bump @memberjunction/entity-communications-server to v2.5.0
- Bump @memberjunction/external-change-detection to v2.5.0
- Bump @memberjunction/global to v2.5.0
- Bump @memberjunction/queue to v2.5.0
- Bump @memberjunction/skip-types to v2.5.0
- Bump @memberjunction/sqlserver-dataprovider to v2.5.0
- Bump @memberjunction/graphql-dataprovider to v2.5.0
- Bump @memberjunction/storage to v2.5.0
- Bump @memberjunction/templates to v2.5.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

## 2.4.1

Sun, 08 Sep 2024 19:33:23 GMT

### Patches

- Bump @memberjunction/actions to v2.4.1
- Bump @memberjunction/ai to v2.4.1
- Bump @memberjunction/ai-mistral to v2.4.1
- Bump @memberjunction/ai-openai to v2.4.1
- Bump @memberjunction/ai-vectors-pinecone to v2.4.1
- Bump @memberjunction/aiengine to v2.4.1
- Bump @memberjunction/core to v2.4.1
- Bump @memberjunction/core-actions to v2.4.1
- Bump @memberjunction/core-entities to v2.4.1
- Bump @memberjunction/data-context to v2.4.1
- Bump @memberjunction/data-context-server to v2.4.1
- Bump @memberjunction/doc-utils to v2.4.1
- Bump @memberjunction/entity-communications-server to v2.4.1
- Bump @memberjunction/external-change-detection to v2.4.1
- Bump @memberjunction/global to v2.4.1
- Bump @memberjunction/queue to v2.4.1
- Bump @memberjunction/skip-types to v2.4.1
- Bump @memberjunction/sqlserver-dataprovider to v2.4.1
- Bump @memberjunction/graphql-dataprovider to v2.4.1
- Bump @memberjunction/storage to v2.4.1
- Bump @memberjunction/templates to v2.4.1

## 2.4.0

Sat, 07 Sep 2024 18:07:40 GMT

### Minor changes

- Bump minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.4.0
- Bump @memberjunction/ai to v2.4.0
- Bump @memberjunction/ai-mistral to v2.4.0
- Bump @memberjunction/ai-openai to v2.4.0
- Bump @memberjunction/ai-vectors-pinecone to v2.4.0
- Bump @memberjunction/aiengine to v2.4.0
- Bump @memberjunction/core to v2.4.0
- Bump @memberjunction/core-actions to v2.4.0
- Bump @memberjunction/core-entities to v2.4.0
- Bump @memberjunction/data-context to v2.4.0
- Bump @memberjunction/data-context-server to v2.4.0
- Bump @memberjunction/doc-utils to v2.4.0
- Bump @memberjunction/entity-communications-server to v2.4.0
- Bump @memberjunction/external-change-detection to v2.4.0
- Bump @memberjunction/global to v2.4.0
- Bump @memberjunction/queue to v2.4.0
- Bump @memberjunction/skip-types to v2.4.0
- Bump @memberjunction/sqlserver-dataprovider to v2.4.0
- Bump @memberjunction/graphql-dataprovider to v2.4.0
- Bump @memberjunction/storage to v2.4.0
- Bump @memberjunction/templates to v2.4.0

## 2.3.3

Sat, 07 Sep 2024 17:28:16 GMT

### Patches

- Bump @memberjunction/actions to v2.3.3
- Bump @memberjunction/ai to v2.3.3
- Bump @memberjunction/ai-mistral to v2.3.3
- Bump @memberjunction/ai-openai to v2.3.3
- Bump @memberjunction/ai-vectors-pinecone to v2.3.3
- Bump @memberjunction/aiengine to v2.3.3
- Bump @memberjunction/core to v2.3.3
- Bump @memberjunction/core-actions to v2.3.3
- Bump @memberjunction/core-entities to v2.3.3
- Bump @memberjunction/data-context to v2.3.3
- Bump @memberjunction/data-context-server to v2.3.3
- Bump @memberjunction/doc-utils to v2.3.3
- Bump @memberjunction/entity-communications-server to v2.3.3
- Bump @memberjunction/external-change-detection to v2.3.3
- Bump @memberjunction/global to v2.3.3
- Bump @memberjunction/queue to v2.3.3
- Bump @memberjunction/skip-types to v2.3.3
- Bump @memberjunction/sqlserver-dataprovider to v2.3.3
- Bump @memberjunction/graphql-dataprovider to v2.3.3
- Bump @memberjunction/storage to v2.3.3
- Bump @memberjunction/templates to v2.3.3

## 2.3.2

Fri, 30 Aug 2024 18:25:54 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.3.2
- Bump @memberjunction/ai to v2.3.2
- Bump @memberjunction/ai-mistral to v2.3.2
- Bump @memberjunction/ai-openai to v2.3.2
- Bump @memberjunction/ai-vectors-pinecone to v2.3.2
- Bump @memberjunction/aiengine to v2.3.2
- Bump @memberjunction/core to v2.3.2
- Bump @memberjunction/core-actions to v2.3.2
- Bump @memberjunction/core-entities to v2.3.2
- Bump @memberjunction/data-context to v2.3.2
- Bump @memberjunction/data-context-server to v2.3.2
- Bump @memberjunction/doc-utils to v2.3.2
- Bump @memberjunction/entity-communications-server to v2.3.2
- Bump @memberjunction/external-change-detection to v2.3.2
- Bump @memberjunction/global to v2.3.2
- Bump @memberjunction/queue to v2.3.2
- Bump @memberjunction/skip-types to v2.3.2
- Bump @memberjunction/sqlserver-dataprovider to v2.3.2
- Bump @memberjunction/graphql-dataprovider to v2.3.2
- Bump @memberjunction/storage to v2.3.2
- Bump @memberjunction/templates to v2.3.2

## 2.3.1

Fri, 16 Aug 2024 03:57:15 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.3.1
- Bump @memberjunction/ai to v2.3.1
- Bump @memberjunction/ai-mistral to v2.3.1
- Bump @memberjunction/ai-openai to v2.3.1
- Bump @memberjunction/ai-vectors-pinecone to v2.3.1
- Bump @memberjunction/aiengine to v2.3.1
- Bump @memberjunction/core to v2.3.1
- Bump @memberjunction/core-actions to v2.3.1
- Bump @memberjunction/core-entities to v2.3.1
- Bump @memberjunction/data-context to v2.3.1
- Bump @memberjunction/data-context-server to v2.3.1
- Bump @memberjunction/doc-utils to v2.3.1
- Bump @memberjunction/entity-communications-server to v2.3.1
- Bump @memberjunction/external-change-detection to v2.3.1
- Bump @memberjunction/global to v2.3.1
- Bump @memberjunction/queue to v2.3.1
- Bump @memberjunction/skip-types to v2.3.1
- Bump @memberjunction/sqlserver-dataprovider to v2.3.1
- Bump @memberjunction/graphql-dataprovider to v2.3.1
- Bump @memberjunction/storage to v2.3.1
- Bump @memberjunction/templates to v2.3.1

## 2.3.0

Fri, 16 Aug 2024 03:10:41 GMT

### Minor changes

- Bump @memberjunction/actions to v2.3.0
- Bump @memberjunction/ai to v2.3.0
- Bump @memberjunction/ai-mistral to v2.3.0
- Bump @memberjunction/ai-openai to v2.3.0
- Bump @memberjunction/ai-vectors-pinecone to v2.3.0
- Bump @memberjunction/aiengine to v2.3.0
- Bump @memberjunction/core to v2.2.2
- Bump @memberjunction/core-actions to v2.3.0
- Bump @memberjunction/core-entities to v2.3.0
- Bump @memberjunction/data-context to v2.3.0
- Bump @memberjunction/data-context-server to v2.3.0
- Bump @memberjunction/doc-utils to v2.3.0
- Bump @memberjunction/entity-communications-server to v2.3.0
- Bump @memberjunction/external-change-detection to v2.3.0
- Bump @memberjunction/global to v2.3.0
- Bump @memberjunction/queue to v2.3.0
- Bump @memberjunction/skip-types to v2.3.0
- Bump @memberjunction/sqlserver-dataprovider to v2.3.0
- Bump @memberjunction/graphql-dataprovider to v2.3.0
- Bump @memberjunction/storage to v2.3.0
- Bump @memberjunction/templates to v2.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 2.2.1

Fri, 09 Aug 2024 01:29:44 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v2.2.1
- Bump @memberjunction/ai to v2.2.1
- Bump @memberjunction/ai-mistral to v2.2.1
- Bump @memberjunction/ai-openai to v2.2.1
- Bump @memberjunction/ai-vectors-pinecone to v2.2.1
- Bump @memberjunction/aiengine to v2.2.1
- Bump @memberjunction/core to v2.2.1
- Bump @memberjunction/core-actions to v2.2.1
- Bump @memberjunction/core-entities to v2.2.1
- Bump @memberjunction/data-context to v2.2.1
- Bump @memberjunction/data-context-server to v2.2.1
- Bump @memberjunction/doc-utils to v2.2.1
- Bump @memberjunction/entity-communications-server to v2.2.1
- Bump @memberjunction/external-change-detection to v2.2.1
- Bump @memberjunction/global to v2.2.1
- Bump @memberjunction/queue to v2.2.1
- Bump @memberjunction/skip-types to v2.2.1
- Bump @memberjunction/sqlserver-dataprovider to v2.2.1
- Bump @memberjunction/graphql-dataprovider to v2.2.1
- Bump @memberjunction/storage to v2.2.1
- Bump @memberjunction/templates to v2.2.1

## 2.2.0

Thu, 08 Aug 2024 02:53:16 GMT

### Minor changes

- Bump @memberjunction/actions to v2.2.0
- Bump @memberjunction/ai to v2.2.0
- Bump @memberjunction/ai-mistral to v2.2.0
- Bump @memberjunction/ai-openai to v2.2.0
- Bump @memberjunction/ai-vectors-pinecone to v2.2.0
- Bump @memberjunction/aiengine to v2.2.0
- Bump @memberjunction/core to v2.2.0
- Bump @memberjunction/core-actions to v2.2.0
- Bump @memberjunction/core-entities to v2.1.6
- Bump @memberjunction/data-context to v2.2.0
- Bump @memberjunction/data-context-server to v2.2.0
- Bump @memberjunction/doc-utils to v2.2.0
- Bump @memberjunction/entity-communications-server to v2.2.0
- Bump @memberjunction/external-change-detection to v2.2.0
- Bump @memberjunction/global to v2.2.0
- Bump @memberjunction/queue to v2.2.0
- Bump @memberjunction/skip-types to v2.2.0
- Bump @memberjunction/sqlserver-dataprovider to v2.2.0
- Bump @memberjunction/graphql-dataprovider to v2.2.0
- Bump @memberjunction/storage to v2.2.0
- Bump @memberjunction/templates to v2.2.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)

## 2.1.5

Thu, 01 Aug 2024 17:23:11 GMT

### Patches

- Bump @memberjunction/actions to v2.1.5
- Bump @memberjunction/ai to v2.1.5
- Bump @memberjunction/ai-mistral to v2.1.5
- Bump @memberjunction/ai-openai to v2.1.5
- Bump @memberjunction/ai-vectors-pinecone to v2.1.5
- Bump @memberjunction/aiengine to v2.1.5
- Bump @memberjunction/core to v2.1.5
- Bump @memberjunction/core-actions to v2.1.5
- Bump @memberjunction/core-entities to v2.1.5
- Bump @memberjunction/data-context to v2.1.5
- Bump @memberjunction/data-context-server to v2.1.5
- Bump @memberjunction/doc-utils to v2.1.5
- Bump @memberjunction/entity-communications-server to v2.1.5
- Bump @memberjunction/external-change-detection to v2.1.5
- Bump @memberjunction/global to v2.1.5
- Bump @memberjunction/queue to v2.1.5
- Bump @memberjunction/skip-types to v2.1.5
- Bump @memberjunction/sqlserver-dataprovider to v2.1.5
- Bump @memberjunction/graphql-dataprovider to v2.1.5
- Bump @memberjunction/storage to v2.1.5
- Bump @memberjunction/templates to v2.1.5

## 2.1.4

Thu, 01 Aug 2024 14:43:41 GMT

### Patches

- Bump @memberjunction/actions to v2.1.4
- Bump @memberjunction/ai to v2.1.4
- Bump @memberjunction/ai-mistral to v2.1.4
- Bump @memberjunction/ai-openai to v2.1.4
- Bump @memberjunction/ai-vectors-pinecone to v2.1.4
- Bump @memberjunction/aiengine to v2.1.4
- Bump @memberjunction/core to v2.1.4
- Bump @memberjunction/core-actions to v2.1.4
- Bump @memberjunction/core-entities to v2.1.4
- Bump @memberjunction/data-context to v2.1.4
- Bump @memberjunction/data-context-server to v2.1.4
- Bump @memberjunction/doc-utils to v2.1.4
- Bump @memberjunction/entity-communications-server to v2.1.4
- Bump @memberjunction/external-change-detection to v2.1.4
- Bump @memberjunction/global to v2.1.4
- Bump @memberjunction/queue to v2.1.4
- Bump @memberjunction/skip-types to v2.1.4
- Bump @memberjunction/sqlserver-dataprovider to v2.1.4
- Bump @memberjunction/graphql-dataprovider to v2.1.4
- Bump @memberjunction/storage to v2.1.4
- Bump @memberjunction/templates to v2.1.4

## 2.1.3

Wed, 31 Jul 2024 19:36:47 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.1.3
- Bump @memberjunction/ai to v2.1.3
- Bump @memberjunction/ai-mistral to v2.1.3
- Bump @memberjunction/ai-openai to v2.1.3
- Bump @memberjunction/ai-vectors-pinecone to v2.1.3
- Bump @memberjunction/aiengine to v2.1.3
- Bump @memberjunction/core to v2.1.3
- Bump @memberjunction/core-actions to v2.1.3
- Bump @memberjunction/core-entities to v2.1.3
- Bump @memberjunction/data-context to v2.1.3
- Bump @memberjunction/data-context-server to v2.1.3
- Bump @memberjunction/doc-utils to v2.1.3
- Bump @memberjunction/entity-communications-server to v2.1.3
- Bump @memberjunction/external-change-detection to v2.1.3
- Bump @memberjunction/global to v2.1.3
- Bump @memberjunction/queue to v2.1.3
- Bump @memberjunction/skip-types to v2.1.3
- Bump @memberjunction/sqlserver-dataprovider to v2.1.3
- Bump @memberjunction/graphql-dataprovider to v2.1.3
- Bump @memberjunction/storage to v2.1.3
- Bump @memberjunction/templates to v2.1.3

## 2.1.2

Mon, 29 Jul 2024 22:52:11 GMT

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v2.1.2
- Bump @memberjunction/ai to v2.1.2
- Bump @memberjunction/ai-mistral to v2.1.2
- Bump @memberjunction/ai-openai to v2.1.2
- Bump @memberjunction/ai-vectors-pinecone to v2.1.2
- Bump @memberjunction/aiengine to v2.1.2
- Bump @memberjunction/core to v2.1.2
- Bump @memberjunction/core-actions to v2.1.2
- Bump @memberjunction/core-entities to v2.1.2
- Bump @memberjunction/data-context to v2.1.2
- Bump @memberjunction/data-context-server to v2.1.2
- Bump @memberjunction/doc-utils to v2.1.2
- Bump @memberjunction/entity-communications-server to v2.1.2
- Bump @memberjunction/external-change-detection to v2.1.2
- Bump @memberjunction/global to v2.1.2
- Bump @memberjunction/queue to v2.1.2
- Bump @memberjunction/skip-types to v2.1.2
- Bump @memberjunction/sqlserver-dataprovider to v2.1.2
- Bump @memberjunction/storage to v2.1.2
- Bump @memberjunction/templates to v2.1.2

## 2.1.1

Fri, 26 Jul 2024 17:54:29 GMT

### Patches

- Bump @memberjunction/actions to v2.1.1
- Bump @memberjunction/ai to v2.1.1
- Bump @memberjunction/ai-mistral to v2.1.1
- Bump @memberjunction/ai-openai to v2.1.1
- Bump @memberjunction/ai-vectors-pinecone to v2.1.1
- Bump @memberjunction/aiengine to v2.1.1
- Bump @memberjunction/core to v2.1.1
- Bump @memberjunction/core-actions to v2.1.1
- Bump @memberjunction/core-entities to v2.1.1
- Bump @memberjunction/data-context to v2.1.1
- Bump @memberjunction/data-context-server to v2.1.1
- Bump @memberjunction/doc-utils to v2.1.1
- Bump @memberjunction/entity-communications-server to v2.1.1
- Bump @memberjunction/external-change-detection to v2.1.1
- Bump @memberjunction/global to v2.1.1
- Bump @memberjunction/queue to v2.1.1
- Bump @memberjunction/skip-types to v2.1.1
- Bump @memberjunction/sqlserver-dataprovider to v2.1.1
- Bump @memberjunction/storage to v2.1.1
- Bump @memberjunction/templates to v2.1.1

## 1.8.1

Fri, 21 Jun 2024 13:15:28 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v1.8.1
- Bump @memberjunction/ai to v1.8.1
- Bump @memberjunction/ai-mistral to v1.8.1
- Bump @memberjunction/ai-openai to v1.8.1
- Bump @memberjunction/ai-vectors-pinecone to v1.8.1
- Bump @memberjunction/aiengine to v1.8.1
- Bump @memberjunction/core to v1.8.1
- Bump @memberjunction/core-actions to v1.8.1
- Bump @memberjunction/core-entities to v1.8.1
- Bump @memberjunction/data-context to v1.8.1
- Bump @memberjunction/data-context-server to v1.8.1
- Bump @memberjunction/doc-utils to v1.8.1
- Bump @memberjunction/global to v1.8.1
- Bump @memberjunction/queue to v1.8.1
- Bump @memberjunction/skip-types to v1.8.1
- Bump @memberjunction/sqlserver-dataprovider to v1.8.1
- Bump @memberjunction/storage to v1.8.1
- Bump @memberjunction/templates to v1.8.1
- Bump @memberjunction/external-change-detection to v1.8.1
- Bump @memberjunction/entity-communications-server to v1.8.1

## 1.8.0

Wed, 19 Jun 2024 16:32:43 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (jonathan.stfelix@bluecypress.io)
- Bump @memberjunction/actions to v1.8.0
- Bump @memberjunction/ai to v1.8.0
- Bump @memberjunction/ai-mistral to v1.8.0
- Bump @memberjunction/ai-openai to v1.8.0
- Bump @memberjunction/ai-vectors-pinecone to v1.8.0
- Bump @memberjunction/aiengine to v1.8.0
- Bump @memberjunction/core to v1.8.0
- Bump @memberjunction/core-actions to v1.8.0
- Bump @memberjunction/core-entities to v1.8.0
- Bump @memberjunction/data-context to v1.8.0
- Bump @memberjunction/data-context-server to v1.8.0
- Bump @memberjunction/doc-utils to v1.8.0
- Bump @memberjunction/global to v1.8.0
- Bump @memberjunction/queue to v1.8.0
- Bump @memberjunction/skip-types to v1.8.0
- Bump @memberjunction/sqlserver-dataprovider to v1.8.0
- Bump @memberjunction/storage to v1.8.0
- Bump @memberjunction/templates to v1.8.0
- Bump @memberjunction/external-change-detection to v1.8.0
- Bump @memberjunction/entity-communications-server to v1.8.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.7.1

Wed, 12 Jun 2024 20:13:28 GMT

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v1.7.1
- Bump @memberjunction/ai to v1.7.1
- Bump @memberjunction/ai-mistral to v1.7.1
- Bump @memberjunction/ai-openai to v1.7.1
- Bump @memberjunction/ai-vectors-pinecone to v1.7.1
- Bump @memberjunction/aiengine to v1.7.1
- Bump @memberjunction/core to v1.7.1
- Bump @memberjunction/core-actions to v1.7.1
- Bump @memberjunction/core-entities to v1.7.1
- Bump @memberjunction/data-context to v1.7.1
- Bump @memberjunction/data-context-server to v1.7.1
- Bump @memberjunction/doc-utils to v1.7.1
- Bump @memberjunction/global to v1.7.1
- Bump @memberjunction/queue to v1.7.1
- Bump @memberjunction/skip-types to v1.7.1
- Bump @memberjunction/sqlserver-dataprovider to v1.7.1
- Bump @memberjunction/storage to v1.7.1
- Bump @memberjunction/templates to v1.7.1
- Bump @memberjunction/external-change-detection to v1.7.1
- Bump @memberjunction/entity-communications-server to v1.7.1

## 1.7.0

Wed, 12 Jun 2024 18:53:39 GMT

### Minor changes

- Bump @memberjunction/actions to v1.7.0
- Bump @memberjunction/ai to v1.7.0
- Bump @memberjunction/ai-mistral to v1.7.0
- Bump @memberjunction/ai-openai to v1.7.0
- Bump @memberjunction/ai-vectors-pinecone to v1.7.0
- Bump @memberjunction/aiengine to v1.7.0
- Bump @memberjunction/core to v1.7.0
- Bump @memberjunction/core-actions to v1.7.0
- Bump @memberjunction/core-entities to v1.7.0
- Bump @memberjunction/data-context to v1.7.0
- Bump @memberjunction/data-context-server to v1.7.0
- Bump @memberjunction/doc-utils to v1.7.0
- Bump @memberjunction/global to v1.7.0
- Bump @memberjunction/queue to v1.7.0
- Bump @memberjunction/skip-types to v1.7.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.2
- Bump @memberjunction/storage to v1.7.0
- Bump @memberjunction/templates to v1.7.0
- Bump @memberjunction/external-change-detection to v1.7.0
- Bump @memberjunction/entity-communications-server to v1.7.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.6.1

Tue, 11 Jun 2024 06:50:06 GMT

### Patches

- Bump @memberjunction/actions to v1.6.1
- Bump @memberjunction/ai to v1.6.1
- Bump @memberjunction/ai-mistral to v1.6.1
- Bump @memberjunction/ai-openai to v1.6.1
- Bump @memberjunction/ai-vectors-pinecone to v1.6.1
- Bump @memberjunction/aiengine to v1.6.1
- Bump @memberjunction/core to v1.6.1
- Bump @memberjunction/core-actions to v1.6.1
- Bump @memberjunction/core-entities to v1.6.1
- Bump @memberjunction/data-context to v1.6.1
- Bump @memberjunction/data-context-server to v1.6.1
- Bump @memberjunction/doc-utils to v1.6.1
- Bump @memberjunction/global to v1.6.1
- Bump @memberjunction/queue to v1.6.1
- Bump @memberjunction/skip-types to v1.6.1
- Bump @memberjunction/sqlserver-dataprovider to v1.6.1
- Bump @memberjunction/storage to v1.6.1
- Bump @memberjunction/templates to v1.6.1
- Bump @memberjunction/entity-communications-server to v1.6.1

## 1.6.0

Tue, 11 Jun 2024 04:59:29 GMT

### Minor changes

- Bump @memberjunction/actions to v1.6.0
- Bump @memberjunction/ai to v1.6.0
- Bump @memberjunction/ai-mistral to v1.6.0
- Bump @memberjunction/ai-openai to v1.6.0
- Bump @memberjunction/ai-vectors-pinecone to v1.6.0
- Bump @memberjunction/aiengine to v1.6.0
- Bump @memberjunction/core to v1.6.0
- Bump @memberjunction/core-actions to v1.6.0
- Bump @memberjunction/core-entities to v1.6.0
- Bump @memberjunction/data-context to v1.6.0
- Bump @memberjunction/data-context-server to v1.6.0
- Bump @memberjunction/doc-utils to v1.6.0
- Bump @memberjunction/global to v1.6.0
- Bump @memberjunction/queue to v1.6.0
- Bump @memberjunction/skip-types to v1.6.0
- Bump @memberjunction/sqlserver-dataprovider to v1.6.0
- Bump @memberjunction/storage to v1.6.0
- Bump @memberjunction/templates to v1.6.0
- Bump @memberjunction/entity-communications-server to v1.6.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.5.3

Tue, 11 Jun 2024 04:01:37 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v1.5.3
- Bump @memberjunction/ai to v1.5.3
- Bump @memberjunction/ai-mistral to v1.5.3
- Bump @memberjunction/ai-openai to v1.5.3
- Bump @memberjunction/ai-vectors-pinecone to v1.5.3
- Bump @memberjunction/aiengine to v1.5.3
- Bump @memberjunction/core to v1.5.3
- Bump @memberjunction/core-actions to v1.5.3
- Bump @memberjunction/core-entities to v1.5.3
- Bump @memberjunction/data-context to v1.5.3
- Bump @memberjunction/data-context-server to v1.5.3
- Bump @memberjunction/doc-utils to v1.5.3
- Bump @memberjunction/global to v1.5.3
- Bump @memberjunction/queue to v1.5.3
- Bump @memberjunction/skip-types to v1.5.3
- Bump @memberjunction/sqlserver-dataprovider to v1.5.3
- Bump @memberjunction/storage to v1.5.3
- Bump @memberjunction/templates to v1.5.3
- Bump @memberjunction/entity-communications-server to v1.5.3

## 1.5.2

Fri, 07 Jun 2024 15:05:21 GMT

### Patches

- Bump @memberjunction/actions to v1.5.2
- Bump @memberjunction/core-actions to v1.5.2
- Bump @memberjunction/ai to v1.5.2
- Bump @memberjunction/ai-openai to v1.5.2
- Bump @memberjunction/aiengine to v1.5.2
- Bump @memberjunction/ai-mistral to v1.5.2
- Bump @memberjunction/ai-vectors-pinecone to v1.5.2
- Bump @memberjunction/core to v1.5.2
- Bump @memberjunction/core-entities to v1.5.2
- Bump @memberjunction/communication-core to v1.5.2
- Bump @memberjunction/doc-utils to v1.5.2
- Bump @memberjunction/templates to v1.5.2
- Bump @memberjunction/data-context to v1.5.2
- Bump @memberjunction/data-context-server to v1.5.2
- Bump @memberjunction/global to v1.5.2
- Bump @memberjunction/storage to v1.5.2
- Bump @memberjunction/queue to v1.5.2
- Bump @memberjunction/sqlserver-dataprovider to v1.5.2
- Bump @memberjunction/skip-types to v1.5.2

## 1.5.1

Fri, 07 Jun 2024 14:26:47 GMT

### Patches

- Bump @memberjunction/actions to v1.5.1
- Bump @memberjunction/core-actions to v1.5.1
- Bump @memberjunction/ai to v1.5.1
- Bump @memberjunction/ai-openai to v1.5.1
- Bump @memberjunction/aiengine to v1.5.1
- Bump @memberjunction/ai-mistral to v1.5.1
- Bump @memberjunction/ai-vectors-pinecone to v1.5.1
- Bump @memberjunction/core to v1.5.1
- Bump @memberjunction/core-entities to v1.5.1
- Bump @memberjunction/communication-core to v1.5.1
- Bump @memberjunction/doc-utils to v1.5.1
- Bump @memberjunction/templates to v1.5.1
- Bump @memberjunction/data-context to v1.5.1
- Bump @memberjunction/data-context-server to v1.5.1
- Bump @memberjunction/global to v1.5.1
- Bump @memberjunction/storage to v1.5.1
- Bump @memberjunction/queue to v1.5.1
- Bump @memberjunction/sqlserver-dataprovider to v1.5.1
- Bump @memberjunction/skip-types to v1.5.1

## 1.5.0

Fri, 07 Jun 2024 05:45:57 GMT

### Minor changes

- Update minor version (craig.adam@bluecypress.io)
- Bump @memberjunction/actions to v1.5.0
- Bump @memberjunction/core-actions to v1.5.0
- Bump @memberjunction/ai to v1.5.0
- Bump @memberjunction/ai-openai to v1.5.0
- Bump @memberjunction/aiengine to v1.5.0
- Bump @memberjunction/ai-mistral to v1.5.0
- Bump @memberjunction/ai-vectors-pinecone to v1.5.0
- Bump @memberjunction/core to v1.5.0
- Bump @memberjunction/core-entities to v1.5.0
- Bump @memberjunction/communication-core to v1.5.0
- Bump @memberjunction/doc-utils to v1.5.0
- Bump @memberjunction/templates to v1.5.0
- Bump @memberjunction/data-context to v1.5.0
- Bump @memberjunction/data-context-server to v1.5.0
- Bump @memberjunction/global to v1.5.0
- Bump @memberjunction/storage to v1.5.0
- Bump @memberjunction/queue to v1.5.0
- Bump @memberjunction/sqlserver-dataprovider to v1.5.0
- Bump @memberjunction/skip-types to v1.5.0

## 1.4.1

Fri, 07 Jun 2024 04:36:53 GMT

### Minor changes

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)

### Patches

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/actions to v1.4.1
- Bump @memberjunction/core-actions to v1.4.1
- Bump @memberjunction/ai to v1.4.1
- Bump @memberjunction/ai-openai to v1.4.1
- Bump @memberjunction/aiengine to v1.4.1
- Bump @memberjunction/ai-mistral to v1.4.1
- Bump @memberjunction/ai-vectors-pinecone to v1.4.1
- Bump @memberjunction/core to v1.4.1
- Bump @memberjunction/core-entities to v1.4.1
- Bump @memberjunction/communication-core to v1.4.1
- Bump @memberjunction/doc-utils to v1.4.1
- Bump @memberjunction/templates to v1.4.1
- Bump @memberjunction/data-context to v1.4.1
- Bump @memberjunction/data-context-server to v1.4.1
- Bump @memberjunction/global to v1.4.1
- Bump @memberjunction/storage to v1.4.1
- Bump @memberjunction/queue to v1.4.1
- Bump @memberjunction/sqlserver-dataprovider to v1.4.1
- Bump @memberjunction/skip-types to v1.4.1

## 1.4.0

Sat, 25 May 2024 15:30:17 GMT

### Minor changes

- Updates to SQL scripts (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.4.0
- Bump @memberjunction/ai-openai to v1.4.0
- Bump @memberjunction/aiengine to v1.4.0
- Bump @memberjunction/ai-mistral to v1.4.0
- Bump @memberjunction/ai-vectors-pinecone to v1.4.0
- Bump @memberjunction/core to v1.4.0
- Bump @memberjunction/core-entities to v1.4.0
- Bump @memberjunction/data-context to v1.4.0
- Bump @memberjunction/data-context-server to v1.4.0
- Bump @memberjunction/global to v1.4.0
- Bump @memberjunction/storage to v1.4.0
- Bump @memberjunction/queue to v1.4.0
- Bump @memberjunction/sqlserver-dataprovider to v1.4.0
- Bump @memberjunction/skip-types to v1.4.0

### Patches

- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.3.3

Thu, 23 May 2024 18:35:52 GMT

### Patches

- Bump @memberjunction/ai to v1.3.3
- Bump @memberjunction/ai-openai to v1.3.3
- Bump @memberjunction/aiengine to v1.3.3
- Bump @memberjunction/ai-mistral to v1.3.3
- Bump @memberjunction/ai-vectors-pinecone to v1.3.3
- Bump @memberjunction/core to v1.3.3
- Bump @memberjunction/core-entities to v1.3.3
- Bump @memberjunction/data-context to v1.3.3
- Bump @memberjunction/data-context-server to v1.3.3
- Bump @memberjunction/global to v1.3.3
- Bump @memberjunction/storage to v1.3.3
- Bump @memberjunction/queue to v1.3.3
- Bump @memberjunction/sqlserver-dataprovider to v1.3.3
- Bump @memberjunction/skip-types to v1.3.3

## 1.3.2

Thu, 23 May 2024 14:19:50 GMT

### Patches

- Bump @memberjunction/ai to v1.3.2
- Bump @memberjunction/ai-openai to v1.3.2
- Bump @memberjunction/aiengine to v1.3.2
- Bump @memberjunction/ai-mistral to v1.3.2
- Bump @memberjunction/ai-vectors-pinecone to v1.3.2
- Bump @memberjunction/core to v1.3.2
- Bump @memberjunction/core-entities to v1.3.2
- Bump @memberjunction/data-context to v1.3.2
- Bump @memberjunction/data-context-server to v1.3.2
- Bump @memberjunction/global to v1.3.2
- Bump @memberjunction/storage to v1.3.2
- Bump @memberjunction/queue to v1.3.2
- Bump @memberjunction/sqlserver-dataprovider to v1.3.2
- Bump @memberjunction/skip-types to v1.3.2

## 1.3.1

Thu, 23 May 2024 02:29:25 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.1
- Bump @memberjunction/ai-openai to v1.3.1
- Bump @memberjunction/aiengine to v1.3.1
- Bump @memberjunction/ai-mistral to v1.3.1
- Bump @memberjunction/ai-vectors-pinecone to v1.3.1
- Bump @memberjunction/core to v1.3.1
- Bump @memberjunction/core-entities to v1.3.1
- Bump @memberjunction/data-context to v1.3.1
- Bump @memberjunction/data-context-server to v1.3.1
- Bump @memberjunction/global to v1.3.1
- Bump @memberjunction/storage to v1.3.1
- Bump @memberjunction/queue to v1.3.1
- Bump @memberjunction/sqlserver-dataprovider to v1.3.1
- Bump @memberjunction/skip-types to v1.3.1

## 1.3.0

Wed, 22 May 2024 02:26:03 GMT

### Minor changes

- Applying package updates [skip ci] (craig.adam@bluecypress.io)
- Overhaul the way we vectorize records (155523863+JS-BC@users.noreply.github.com)
- Applying package updates [skip ci] (155523863+JS-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.3.0
- Bump @memberjunction/ai-openai to v1.3.0
- Bump @memberjunction/aiengine to v1.3.0
- Bump @memberjunction/ai-mistral to v1.3.0
- Bump @memberjunction/ai-vectors-pinecone to v1.3.0
- Bump @memberjunction/core to v1.3.0
- Bump @memberjunction/core-entities to v1.3.0
- Bump @memberjunction/data-context to v1.3.0
- Bump @memberjunction/data-context-server to v1.3.0
- Bump @memberjunction/global to v1.3.0
- Bump @memberjunction/storage to v1.3.0
- Bump @memberjunction/queue to v1.3.0
- Bump @memberjunction/sqlserver-dataprovider to v1.3.0
- Bump @memberjunction/skip-types to v1.3.0

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)

## 1.2.2

Thu, 02 May 2024 19:46:38 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.2.2
- Bump @memberjunction/ai-openai to v1.2.2
- Bump @memberjunction/aiengine to v1.2.2
- Bump @memberjunction/core to v1.2.2
- Bump @memberjunction/core-entities to v1.2.2
- Bump @memberjunction/data-context to v1.2.2
- Bump @memberjunction/data-context-server to v1.2.2
- Bump @memberjunction/global to v1.2.2
- Bump @memberjunction/storage to v1.2.2
- Bump @memberjunction/queue to v1.2.2
- Bump @memberjunction/sqlserver-dataprovider to v1.2.2
- Bump @memberjunction/skip-types to v1.2.2

## 1.2.1

Thu, 02 May 2024 16:46:11 GMT

### Patches

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.2.1
- Bump @memberjunction/ai-openai to v1.2.1
- Bump @memberjunction/aiengine to v1.2.1
- Bump @memberjunction/core to v1.2.1
- Bump @memberjunction/core-entities to v1.2.1
- Bump @memberjunction/data-context to v1.2.1
- Bump @memberjunction/data-context-server to v1.2.1
- Bump @memberjunction/global to v1.2.1
- Bump @memberjunction/storage to v1.2.1
- Bump @memberjunction/queue to v1.2.1
- Bump @memberjunction/sqlserver-dataprovider to v1.2.1
- Bump @memberjunction/skip-types to v1.2.1

## 1.2.0

Mon, 29 Apr 2024 18:51:58 GMT

### Minor changes

- Applying package updates [skip ci] (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.2.0
- Bump @memberjunction/ai-openai to v1.2.0
- Bump @memberjunction/aiengine to v1.2.0
- Bump @memberjunction/core to v1.2.0
- Bump @memberjunction/core-entities to v1.2.0
- Bump @memberjunction/data-context to v1.2.0
- Bump @memberjunction/data-context-server to v1.2.0
- Bump @memberjunction/global to v1.2.0
- Bump @memberjunction/storage to v1.2.0
- Bump @memberjunction/queue to v1.2.0
- Bump @memberjunction/sqlserver-dataprovider to v1.2.0
- Bump @memberjunction/skip-types to v1.2.0

## 1.1.3

Fri, 26 Apr 2024 23:48:54 GMT

### Patches

- Bump @memberjunction/ai to v1.1.3
- Bump @memberjunction/ai-openai to v1.1.3
- Bump @memberjunction/aiengine to v1.1.3
- Bump @memberjunction/core to v1.1.3
- Bump @memberjunction/core-entities to v1.1.3
- Bump @memberjunction/data-context to v1.1.3
- Bump @memberjunction/data-context-server to v1.1.3
- Bump @memberjunction/global to v1.1.3
- Bump @memberjunction/storage to v1.1.3
- Bump @memberjunction/queue to v1.1.3
- Bump @memberjunction/sqlserver-dataprovider to v1.1.3
- Bump @memberjunction/skip-types to v1.1.3

## 1.1.2

Fri, 26 Apr 2024 21:11:21 GMT

### Patches

- Bump @memberjunction/ai to v1.1.2
- Bump @memberjunction/ai-openai to v1.1.2
- Bump @memberjunction/aiengine to v1.1.2
- Bump @memberjunction/core to v1.1.2
- Bump @memberjunction/core-entities to v1.1.2
- Bump @memberjunction/data-context to v1.1.2
- Bump @memberjunction/data-context-server to v1.1.2
- Bump @memberjunction/global to v1.1.2
- Bump @memberjunction/storage to v1.1.2
- Bump @memberjunction/queue to v1.1.2
- Bump @memberjunction/sqlserver-dataprovider to v1.1.2
- Bump @memberjunction/skip-types to v1.1.2

## 1.1.1

Fri, 26 Apr 2024 17:57:09 GMT

### Patches

- Bump @memberjunction/ai to v1.1.1
- Bump @memberjunction/ai-openai to v1.1.1
- Bump @memberjunction/aiengine to v1.1.1
- Bump @memberjunction/core to v1.1.1
- Bump @memberjunction/core-entities to v1.1.1
- Bump @memberjunction/data-context to v1.1.1
- Bump @memberjunction/data-context-server to v1.1.1
- Bump @memberjunction/global to v1.1.1
- Bump @memberjunction/storage to v1.1.1
- Bump @memberjunction/queue to v1.1.1
- Bump @memberjunction/sqlserver-dataprovider to v1.1.1
- Bump @memberjunction/skip-types to v1.1.1

## 1.1.0

Fri, 26 Apr 2024 15:23:26 GMT

### Minor changes

- Bump @memberjunction/ai to v1.1.0
- Bump @memberjunction/ai-openai to v1.1.0
- Bump @memberjunction/aiengine to v1.1.0
- Bump @memberjunction/core to v1.1.0
- Bump @memberjunction/core-entities to v1.1.0
- Bump @memberjunction/data-context to v1.1.0
- Bump @memberjunction/data-context-server to v1.1.0
- Bump @memberjunction/global to v1.1.0
- Bump @memberjunction/storage to v1.1.0
- Bump @memberjunction/queue to v1.1.0
- Bump @memberjunction/sqlserver-dataprovider to v1.1.0
- Bump @memberjunction/skip-types to v1.1.0

## 1.0.11

Wed, 24 Apr 2024 20:57:42 GMT

### Patches

- - Created mj-form-field component in the ng-base-forms package which is a higher order way of binding to a given field on an entity and it dynamically selects the needed control. Provides several advantages including the ability to easily upgrade functionality on forms and to conditionally render fields in their entirety only when needed (e.g. not show them at all when read only field and new record). _ Updated CodeGenLib to emit this new style of Angular Code _ Ran Code Gen (97354817+AN-BC@users.noreply.github.com)
- - bug fixes in Skip UI \* added exception handling to ReportResolver (97354817+AN-BC@users.noreply.github.com)
- Bump @memberjunction/ai to v1.0.11
- Bump @memberjunction/ai-openai to v1.0.11
- Bump @memberjunction/aiengine to v1.0.11
- Bump @memberjunction/core to v1.0.11
- Bump @memberjunction/core-entities to v1.0.11
- Bump @memberjunction/data-context to v1.0.11
- Bump @memberjunction/data-context-server to v1.0.11
- Bump @memberjunction/global to v1.0.11
- Bump @memberjunction/storage to v1.0.11
- Bump @memberjunction/queue to v1.0.11
- Bump @memberjunction/sqlserver-dataprovider to v1.0.11
- Bump @memberjunction/skip-types to v1.0.11

## 1.0.9

Sun, 14 Apr 2024 15:50:05 GMT

### Patches

- Bump @memberjunction/ai to v1.0.9
- Bump @memberjunction/ai-openai to v1.0.9
- Bump @memberjunction/aiengine to v1.0.9
- Bump @memberjunction/core to v1.0.9
- Bump @memberjunction/core-entities to v1.0.9
- Bump @memberjunction/data-context to v1.0.9
- Bump @memberjunction/data-context-server to v1.0.9
- Bump @memberjunction/global to v1.0.9
- Bump @memberjunction/storage to v1.0.9
- Bump @memberjunction/queue to v1.0.9
- Bump @memberjunction/sqlserver-dataprovider to v1.0.9
- Bump @memberjunction/skip-types to v1.0.9

## 1.0.8

Sat, 13 Apr 2024 02:32:44 GMT

### Patches

- Update build and publish automation (craig.adam@bluecypress.io)
- Bump @memberjunction/ai to v1.0.8
- Bump @memberjunction/ai-openai to v1.0.8
- Bump @memberjunction/aiengine to v1.0.8
- Bump @memberjunction/core to v1.0.8
- Bump @memberjunction/core-entities to v1.0.8
- Bump @memberjunction/data-context to v1.0.8
- Bump @memberjunction/data-context-server to v1.0.8
- Bump @memberjunction/global to v1.0.8
- Bump @memberjunction/storage to v1.0.8
- Bump @memberjunction/queue to v1.0.8
- Bump @memberjunction/sqlserver-dataprovider to v1.0.8
- Bump @memberjunction/skip-types to v1.0.8
