# @memberjunction/server-bootstrap

## 6.1.15

### Patch Changes

- a5688af: Security fix in encrypted field handling. `MJ: Credentials.Values` and the other core secret fields (`IsProtectedEncryptedField` in `@memberjunction/core`) are now used only by server-side code, which still reads them decrypted; API callers and sandboxed Runtime actions get the placeholder `[!ENCRYPTED$]`, whatever the field's settings say. Cache-invalidation broadcasts and CloudEvents leave out the row of any entity with an encrypted field the API may not decrypt; CloudEvents carry only its key instead. Changing a field's encryption settings on `MJ: Entity Fields` is now Owner-only. The credential form shows that values are stored and replaces them only when asked. An API client that read `MJ: Credentials.Values` has to move that read to the server.
- 989fa01: Harden template compilation, action authorization, transport boundaries, entity write policies, and runtime resource limits on the `lts/6.1` release line:
  - **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) on `{% AIPrompt %}` tags; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts and message templates to render for end users and widget guests (passing `ContextUser` from server callers including `AIPromptRunner`, `ProcessedMessageServer`, vector sync/dedup, routines, RAG, harness, and field rules); parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across workspace consumers and installer templates.
  - **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and workflow task-graph action steps (passing `Provider` in `TaskGraphActionRunner` and supporting `RunNestedAction` for fixed server-declared helper actions, schema-declared child→parent wrappers, approved Runtime action allowlists, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; **scheduled jobs now run as their owner (`OwnerUserID`) instead of the scheduler's user** (a job whose owner is inactive will fail, and one whose owner has fewer permissions may fail) — startup backfills NULL-owner shipped jobs (active and inactive) to the System user even when `scheduledJobs.systemUserEmail` names a custom user, Owners activating an ownerless job auto-assign ownership, scheduler poll ticks and task-graph passes run as fresh action roots (`RunAsActionRoot`), and non-Owner hijacking of other users' jobs is refused; support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
  - **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution (`RefuseWebSocketExecute`) and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (**upgrade note:** when multi-tenancy is enabled, admins now require a valid tenant header for tenant-scoped entities, while unscoped shared core entities remain readable and writable without a tenant context); guard all four `IntegrationDiscoveryResolver` mutations (using `Provider.VerifyRecordRLS` for Update/Delete RLS) and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations via `RequireAdministrativeAccess` (**upgrade note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while allowing Owners to revoke deactivated users' keys; add `Owner`-only server guards on core configuration entities (artifact types, MCP servers with system-user bookkeeping for `LastSyncAt`, action filters, entity action parameters, and authentication providers) and entity-permission-backed template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
  - **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses while emitting deduplicated server-side warnings; redact raw database driver errors and unmarked application resolver errors across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/composition/conflict/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification; keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true`), keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); add `usage` and client-scoped read-limit (`limits.resourceGuards`) settings with default per-user daily caps of `$10` AI cost (`usage.DailyCostUsd`, enforced via token/model-price-based daily AI usage reservations across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags, exempting system-key callers consistently) and `100` message recipients (`usage.DailyRecipients`, alongside multi-channel recipient policy on `send-single-message` with a standalone default policy for CLI hosts; when Send Single Message is refused by a send policy, the server log now records the user ID, recipient count, and refusal reason without recipient addresses, while the caller still receives the generic refusal; see "Usage and read limits" in the MJServer README for defaults and configuration), and client-request read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) scoped to GraphQL/REST/MCP/A2A read roots with `ServerOperationScopeManager.RunWithUnboundedRead` for `BaseEngine`, Predictive Studio training/scoring, and trusted server scans plus full-refresh fallback for differential cache overflow; gate the CodeGen database pool behind Runtime Schema Update enablement; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities.

- Updated dependencies [a5688af]
- Updated dependencies [989fa01]
  - @memberjunction/core@6.1.15
  - @memberjunction/core-entities-server@6.1.15
  - @memberjunction/core-actions@6.1.15
  - @memberjunction/action-runtime-host@6.1.15
  - @memberjunction/server@6.1.15
  - @memberjunction/ai-agents@6.1.15
  - @memberjunction/encryption@6.1.15
  - @memberjunction/actions@6.1.15
  - @memberjunction/actions-base@6.1.15
  - @memberjunction/ai-agent-harness@6.1.15
  - @memberjunction/ai-prompts@6.1.15
  - @memberjunction/ai-vector-dupe@6.1.15
  - @memberjunction/codegen-lib@6.1.15
  - @memberjunction/communication-ms-graph@6.1.15
  - @memberjunction/communication-types@6.1.15
  - @memberjunction/generic-database-provider@6.1.15
  - @memberjunction/predictive-studio@6.1.15
  - @memberjunction/record-set-processor@6.1.15
  - @memberjunction/scheduling-actions@6.1.15
  - @memberjunction/scheduling-engine@6.1.15
  - @memberjunction/search-engine@6.1.15
  - @memberjunction/templates@6.1.15
  - @memberjunction/ai-agent-manager@6.1.15
  - @memberjunction/ai-engine-base@6.1.15
  - @memberjunction/ai-core-plus@6.1.15
  - @memberjunction/database-designer-actions@6.1.15
  - @memberjunction/database-designer-core@6.1.15
  - @memberjunction/ai-form-builder@6.1.15
  - @memberjunction/tag-engine-base@6.1.15
  - @memberjunction/computer-use-engine@6.1.15
  - @memberjunction/ai-recommendations-rex@6.1.15
  - @memberjunction/ai-bridge-livekit@6.1.15
  - @memberjunction/ai-bridge-ringcentral@6.1.15
  - @memberjunction/ai-bridge-teams@6.1.15
  - @memberjunction/ai-bridge-twilio@6.1.15
  - @memberjunction/ai-bridge-vonage@6.1.15
  - @memberjunction/ai-bridge-server@6.1.15
  - @memberjunction/remote-browser-selfhost@6.1.15
  - @memberjunction/remote-browser-server@6.1.15
  - @memberjunction/ai-reranker@6.1.15
  - @memberjunction/ai-segmentation@6.1.15
  - @memberjunction/ai-vectors-memory@6.1.15
  - @memberjunction/ai-vectors-pinecone@6.1.15
  - @memberjunction/ai-vectors-qdrant@6.1.15
  - @memberjunction/ai-vectors-sqlserver@6.1.15
  - @memberjunction/ai-vectors-pgvector@6.1.15
  - @memberjunction/actions-apollo@6.1.15
  - @memberjunction/actions-bizapps-accounting@6.1.15
  - @memberjunction/actions-bizapps-crm@6.1.15
  - @memberjunction/actions-bizapps-formbuilders@6.1.15
  - @memberjunction/actions-bizapps-lms@6.1.15
  - @memberjunction/actions-bizapps-social@6.1.15
  - @memberjunction/actions-content-autotag@6.1.15
  - @memberjunction/archiving-action@6.1.15
  - @memberjunction/archiving-engine@6.1.15
  - @memberjunction/auth-providers@6.1.15
  - @memberjunction/entity-communications-base@6.1.15
  - @memberjunction/communication-sendgrid@6.1.15
  - @memberjunction/content-autotagging@6.1.15
  - @memberjunction/doc-utils@6.1.15
  - @memberjunction/external-data-sources@6.1.15
  - @memberjunction/external-data-source-databricks@6.1.15
  - @memberjunction/external-data-source-mongodb@6.1.15
  - @memberjunction/external-data-source-mysql@6.1.15
  - @memberjunction/external-data-source-oracle@6.1.15
  - @memberjunction/external-data-source-postgres@6.1.15
  - @memberjunction/external-data-source-sqlserver@6.1.15
  - @memberjunction/external-data-source-snowflake@6.1.15
  - @memberjunction/integration-actions@6.1.15
  - @memberjunction/integration-engine@6.1.15
  - @memberjunction/core-entities@6.1.15
  - @memberjunction/data-context-server@6.1.15
  - @memberjunction/queue@6.1.15
  - @memberjunction/storage@6.1.15
  - @memberjunction/messaging-adapters@6.1.15
  - @memberjunction/react-linter@6.1.15
  - @memberjunction/record-comparison@6.1.15
  - @memberjunction/scheduling-engine-base@6.1.15
  - @memberjunction/server-extensions-core@6.1.15
  - @memberjunction/task-graph@6.1.15
  - @memberjunction/testing-engine@6.1.15
  - @memberjunction/testing-integration@6.1.15
  - @memberjunction/esignature@6.1.15
  - @memberjunction/geo-core@6.1.15
  - @memberjunction/ai-anthropic@6.1.15
  - @memberjunction/ai-assemblyai@6.1.15
  - @memberjunction/ai-azure@6.1.15
  - @memberjunction/ai-bedrock@6.1.15
  - @memberjunction/ai-betty-bot@6.1.15
  - @memberjunction/ai-blackforestlabs@6.1.15
  - @memberjunction/ai-cerebras@6.1.15
  - @memberjunction/ai-cohere@6.1.15
  - @memberjunction/ai-elevenlabs@6.1.15
  - @memberjunction/ai-fireworks@6.1.15
  - @memberjunction/ai-gemini@6.1.15
  - @memberjunction/ai-groq@6.1.15
  - @memberjunction/ai-heygen@6.1.15
  - @memberjunction/ai-huggingface@6.1.15
  - @memberjunction/ai-inception@6.1.15
  - @memberjunction/ai-inworld@6.1.15
  - @memberjunction/ai-lmstudio@6.1.15
  - @memberjunction/ai-llamacpp@6.1.15
  - @memberjunction/ai-local-embeddings@6.1.15
  - @memberjunction/ai-minimax@6.1.15
  - @memberjunction/ai-mistral@6.1.15
  - @memberjunction/ai-ollama@6.1.15
  - @memberjunction/ai-openai@6.1.15
  - @memberjunction/ai-openrouter@6.1.15
  - @memberjunction/ai-vertex@6.1.15
  - @memberjunction/ai-zhipu@6.1.15
  - @memberjunction/ai-xai@6.1.15
  - @memberjunction/esignature-docusign@6.1.15
  - @memberjunction/esignature-dropboxsign@6.1.15
  - @memberjunction/esignature-pandadoc@6.1.15
  - @memberjunction/ai-provider-bundle@6.1.15
  - @memberjunction/dynamic-packages@6.1.15

## 6.1.14

### Patch Changes

- cdd712c: Security fix in task saves (follow-up).
  - New `MJTaskTypeEntityServer` (`MJ: Task Types`). The `AI Workflow` task type can only be renamed or deleted by the system user, and only the system user can rename another task type to that name. Creating it, and every other task type, are unchanged. The task-type lookup in `MJTaskEntityServer` now reads past the cache.
  - New `MJTaskDependencyEntityServer` (`MJ: Task Dependencies`). A dependency whose task is a workflow or workflow step can only be created, changed or deleted through the task graph. Dependencies of other tasks are unchanged.
  - `MJTaskEntityServer` now refuses deleting a workflow or workflow step outside the task graph. `@memberjunction/task-graph` exports `DeleteAsTaskGraph`, the delete counterpart of `SaveAsTaskGraph`, and the integration checks' teardowns use it.
  - `MJAIAgentRequestEntityServer`: a request naming a workflow step (`OriginatingTaskID`) can only be created through the task graph, and `OriginatingTaskID` cannot change once a request exists. Outside the task graph, such a request can only be changed by the user it is for (or an Owner-type user), its `Request` and `ResponseSchema` cannot change, `Response` and `ResponseData` are written only by the save that answers it, and its answer cannot change once given.
  - The task-graph service saves its dependency edges, and the service and dispatcher save their requests, inside `SaveAsTaskGraph`.
  - `@memberjunction/server` always loads the stored row before an update of `MJ: Task Dependencies`, `MJ: Task Types` or `MJ: AI Agent Requests`. The server class-registration manifests are regenerated to include the two new classes.

- 40a23fe: Security fix in task saves.
  - New `MJTaskEntityServer` (`MJ: Tasks`). Workflows and workflow steps can only be created through the task graph: creating one, adding a child to a workflow, or turning a task into either with an ordinary save is refused. Any child of a workflow counts as a step, whatever its type, and a task cannot be saved under a parent the saving user cannot read.
  - The task graph's fields can only be changed through the task graph. On a step: `InputPayload`, `OutputPayload`, `Name`, `Description`, `Status`, `UserID`, `StepType`, `ActionID`, `AgentID`, `PromptID`, `ParentID`, `TypeID` and `Configuration` (apart from its `layout` key). On a workflow: `InputPayload`, `OutputPayload`, `AgentRunID`, `AgentID`, `UserID`, `ConversationDetailID`, `TypeID`, `EnvironmentID`, `StepType`, `ParentID` and `Configuration`. This applies to every user, Owner-type and system users included. Other fields, and tasks outside workflows, are unchanged.
  - Completing a Human step: in a workflow started by an agent, the assignee answers the request in their inbox, as before. In a workflow with no agent (for example one submitted with `TaskGraph.Submit`), the assignee may still save their own Pending Human step as `Complete` or `Failed` with an output; none of the other step fields above may change in that save.
  - Server code that creates or changes workflow rows must save them with `SaveAsTaskGraph` from `@memberjunction/task-graph`, as the task graph and the integration checks now do. `@memberjunction/ai-core-plus` exports `TASK_GRAPH_WORKFLOW_TYPE_NAME` and `TASK_GRAPH_WRITE_SCOPE_STORE_KEY`. The server class-registration manifests are regenerated to include `MJTaskEntityServer`.
  - `@memberjunction/server` always loads the stored `MJ: Tasks` row before an update.

- Updated dependencies [bb1ac0b]
- Updated dependencies [2491d68]
- Updated dependencies [0844834]
- Updated dependencies [eb853b7]
- Updated dependencies [eb8a961]
- Updated dependencies [29ab4b1]
- Updated dependencies [0c03e98]
- Updated dependencies [4b5b31c]
- Updated dependencies [7acf386]
- Updated dependencies [75f7ec9]
- Updated dependencies [3765ef3]
- Updated dependencies [29884f6]
- Updated dependencies [cdd712c]
- Updated dependencies [0ec3e9b]
- Updated dependencies [40a23fe]
- Updated dependencies [954c743]
- Updated dependencies [6ce6293]
  - @memberjunction/core@6.1.14
  - @memberjunction/actions-base@6.1.14
  - @memberjunction/communication-types@6.1.14
  - @memberjunction/core-entities-server@6.1.14
  - @memberjunction/encryption@6.1.14
  - @memberjunction/server@6.1.14
  - @memberjunction/ai-agent-harness@6.1.14
  - @memberjunction/generic-database-provider@6.1.14
  - @memberjunction/core-entities@6.1.14
  - @memberjunction/core-actions@6.1.14
  - @memberjunction/actions@6.1.14
  - @memberjunction/ai-agent-manager@6.1.14
  - @memberjunction/ai-agents@6.1.14
  - @memberjunction/record-comparison@6.1.14
  - @memberjunction/scheduling-actions@6.1.14
  - @memberjunction/templates@6.1.14
  - @memberjunction/entity-communications-base@6.1.14
  - @memberjunction/task-graph@6.1.14
  - @memberjunction/ai-core-plus@6.1.14
  - @memberjunction/ai-prompts@6.1.14
  - @memberjunction/codegen-lib@6.1.14
  - @memberjunction/queue@6.1.14
  - @memberjunction/scheduling-engine@6.1.14
  - @memberjunction/ai-engine-base@6.1.14
  - @memberjunction/database-designer-actions@6.1.14
  - @memberjunction/database-designer-core@6.1.14
  - @memberjunction/ai-form-builder@6.1.14
  - @memberjunction/tag-engine-base@6.1.14
  - @memberjunction/computer-use-engine@6.1.14
  - @memberjunction/predictive-studio@6.1.14
  - @memberjunction/ai-recommendations-rex@6.1.14
  - @memberjunction/ai-bridge-livekit@6.1.14
  - @memberjunction/ai-bridge-ringcentral@6.1.14
  - @memberjunction/ai-bridge-teams@6.1.14
  - @memberjunction/ai-bridge-twilio@6.1.14
  - @memberjunction/ai-bridge-vonage@6.1.14
  - @memberjunction/ai-bridge-server@6.1.14
  - @memberjunction/remote-browser-selfhost@6.1.14
  - @memberjunction/remote-browser-server@6.1.14
  - @memberjunction/ai-reranker@6.1.14
  - @memberjunction/ai-segmentation@6.1.14
  - @memberjunction/ai-vector-dupe@6.1.14
  - @memberjunction/ai-vectors-memory@6.1.14
  - @memberjunction/ai-vectors-pinecone@6.1.14
  - @memberjunction/ai-vectors-qdrant@6.1.14
  - @memberjunction/ai-vectors-sqlserver@6.1.14
  - @memberjunction/ai-vectors-pgvector@6.1.14
  - @memberjunction/actions-apollo@6.1.14
  - @memberjunction/actions-bizapps-accounting@6.1.14
  - @memberjunction/actions-bizapps-crm@6.1.14
  - @memberjunction/actions-bizapps-formbuilders@6.1.14
  - @memberjunction/actions-bizapps-lms@6.1.14
  - @memberjunction/actions-bizapps-social@6.1.14
  - @memberjunction/actions-content-autotag@6.1.14
  - @memberjunction/action-runtime-host@6.1.14
  - @memberjunction/archiving-action@6.1.14
  - @memberjunction/archiving-engine@6.1.14
  - @memberjunction/auth-providers@6.1.14
  - @memberjunction/communication-ms-graph@6.1.14
  - @memberjunction/communication-sendgrid@6.1.14
  - @memberjunction/content-autotagging@6.1.14
  - @memberjunction/doc-utils@6.1.14
  - @memberjunction/external-data-sources@6.1.14
  - @memberjunction/external-data-source-databricks@6.1.14
  - @memberjunction/external-data-source-mongodb@6.1.14
  - @memberjunction/external-data-source-mysql@6.1.14
  - @memberjunction/external-data-source-oracle@6.1.14
  - @memberjunction/external-data-source-postgres@6.1.14
  - @memberjunction/external-data-source-sqlserver@6.1.14
  - @memberjunction/external-data-source-snowflake@6.1.14
  - @memberjunction/integration-actions@6.1.14
  - @memberjunction/integration-engine@6.1.14
  - @memberjunction/data-context-server@6.1.14
  - @memberjunction/storage@6.1.14
  - @memberjunction/messaging-adapters@6.1.14
  - @memberjunction/react-linter@6.1.14
  - @memberjunction/record-set-processor@6.1.14
  - @memberjunction/scheduling-engine-base@6.1.14
  - @memberjunction/search-engine@6.1.14
  - @memberjunction/server-extensions-core@6.1.14
  - @memberjunction/testing-engine@6.1.14
  - @memberjunction/testing-integration@6.1.14
  - @memberjunction/esignature@6.1.14
  - @memberjunction/geo-core@6.1.14
  - @memberjunction/ai-anthropic@6.1.14
  - @memberjunction/ai-assemblyai@6.1.14
  - @memberjunction/ai-azure@6.1.14
  - @memberjunction/ai-bedrock@6.1.14
  - @memberjunction/ai-betty-bot@6.1.14
  - @memberjunction/ai-blackforestlabs@6.1.14
  - @memberjunction/ai-cerebras@6.1.14
  - @memberjunction/ai-cohere@6.1.14
  - @memberjunction/ai-elevenlabs@6.1.14
  - @memberjunction/ai-fireworks@6.1.14
  - @memberjunction/ai-gemini@6.1.14
  - @memberjunction/ai-groq@6.1.14
  - @memberjunction/ai-heygen@6.1.14
  - @memberjunction/ai-huggingface@6.1.14
  - @memberjunction/ai-inception@6.1.14
  - @memberjunction/ai-inworld@6.1.14
  - @memberjunction/ai-lmstudio@6.1.14
  - @memberjunction/ai-llamacpp@6.1.14
  - @memberjunction/ai-local-embeddings@6.1.14
  - @memberjunction/ai-minimax@6.1.14
  - @memberjunction/ai-mistral@6.1.14
  - @memberjunction/ai-ollama@6.1.14
  - @memberjunction/ai-openai@6.1.14
  - @memberjunction/ai-openrouter@6.1.14
  - @memberjunction/ai-vertex@6.1.14
  - @memberjunction/ai-zhipu@6.1.14
  - @memberjunction/ai-xai@6.1.14
  - @memberjunction/esignature-docusign@6.1.14
  - @memberjunction/esignature-dropboxsign@6.1.14
  - @memberjunction/esignature-pandadoc@6.1.14
  - @memberjunction/ai-provider-bundle@6.1.14
  - @memberjunction/dynamic-packages@6.1.14

## 6.1.13

### Patch Changes

- 8e4f9a4: Security fix in file storage access (backport of #5175).
- 3fa1f82: Only an Owner may now create, change or delete the records that define access: Entity Permissions, Entity Field Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles, and only an Owner may turn an entity's EnableFieldLevelSecurity on or off. On MJ: Users, no save or delete may leave the platform without an active Owner other than the system user, and only an Owner may change the EmployeeID, LinkedRecordType, LinkedEntityID and LinkedEntityRecordID links on a user record. Metadata sync and CodeGen run as the system user and are unaffected. Deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.
- Updated dependencies [8e4f9a4]
- Updated dependencies [9e6d005]
- Updated dependencies [7f658bc]
- Updated dependencies [1a1be62]
- Updated dependencies [a632e2d]
- Updated dependencies [4fe0685]
- Updated dependencies [656c48c]
- Updated dependencies [3e9049f]
- Updated dependencies [ce4ac8b]
- Updated dependencies [f8c91c3]
- Updated dependencies [3fa1f82]
- Updated dependencies [61aac48]
- Updated dependencies [849e9c6]
- Updated dependencies [3504ef6]
- Updated dependencies [c7fed43]
- Updated dependencies [aac2d8c]
- Updated dependencies [7c67ee6]
- Updated dependencies [1f0aad2]
- Updated dependencies [8e2aa00]
- Updated dependencies [fb4f72b]
- Updated dependencies [330836f]
- Updated dependencies [fd24b36]
- Updated dependencies [15a657f]
- Updated dependencies [120569d]
- Updated dependencies [242cb86]
  - @memberjunction/storage@6.1.13
  - @memberjunction/server@6.1.13
  - @memberjunction/search-engine@6.1.13
  - @memberjunction/core-actions@6.1.13
  - @memberjunction/core-entities-server@6.1.13
  - @memberjunction/ai-agents@6.1.13
  - @memberjunction/core-entities@6.1.13
  - @memberjunction/actions-base@6.1.13
  - @memberjunction/task-graph@6.1.13
  - @memberjunction/doc-utils@6.1.13
  - @memberjunction/core@6.1.13
  - @memberjunction/messaging-adapters@6.1.13
  - @memberjunction/generic-database-provider@6.1.13
  - @memberjunction/archiving-engine@6.1.13
  - @memberjunction/content-autotagging@6.1.13
  - @memberjunction/esignature@6.1.13
  - @memberjunction/actions-content-autotag@6.1.13
  - @memberjunction/codegen-lib@6.1.13
  - @memberjunction/ai-agent-harness@6.1.13
  - @memberjunction/ai-agent-manager@6.1.13
  - @memberjunction/database-designer-core@6.1.13
  - @memberjunction/ai-form-builder@6.1.13
  - @memberjunction/predictive-studio@6.1.13
  - @memberjunction/action-runtime-host@6.1.13
  - @memberjunction/record-set-processor@6.1.13
  - @memberjunction/scheduling-engine@6.1.13
  - @memberjunction/testing-engine@6.1.13
  - @memberjunction/computer-use-engine@6.1.13
  - @memberjunction/ai-prompts@6.1.13
  - @memberjunction/ai-reranker@6.1.13
  - @memberjunction/ai-segmentation@6.1.13
  - @memberjunction/ai-vector-dupe@6.1.13
  - @memberjunction/ai-vectors-pinecone@6.1.13
  - @memberjunction/communication-ms-graph@6.1.13
  - @memberjunction/queue@6.1.13
  - @memberjunction/templates@6.1.13
  - @memberjunction/testing-integration@6.1.13
  - @memberjunction/ai-engine-base@6.1.13
  - @memberjunction/ai-core-plus@6.1.13
  - @memberjunction/database-designer-actions@6.1.13
  - @memberjunction/tag-engine-base@6.1.13
  - @memberjunction/ai-recommendations-rex@6.1.13
  - @memberjunction/ai-bridge-livekit@6.1.13
  - @memberjunction/ai-bridge-ringcentral@6.1.13
  - @memberjunction/ai-bridge-teams@6.1.13
  - @memberjunction/ai-bridge-twilio@6.1.13
  - @memberjunction/ai-bridge-vonage@6.1.13
  - @memberjunction/ai-bridge-server@6.1.13
  - @memberjunction/remote-browser-server@6.1.13
  - @memberjunction/actions-apollo@6.1.13
  - @memberjunction/actions-bizapps-accounting@6.1.13
  - @memberjunction/actions-bizapps-crm@6.1.13
  - @memberjunction/actions-bizapps-formbuilders@6.1.13
  - @memberjunction/actions-bizapps-lms@6.1.13
  - @memberjunction/actions-bizapps-social@6.1.13
  - @memberjunction/actions@6.1.13
  - @memberjunction/communication-types@6.1.13
  - @memberjunction/entity-communications-base@6.1.13
  - @memberjunction/communication-sendgrid@6.1.13
  - @memberjunction/encryption@6.1.13
  - @memberjunction/external-data-sources@6.1.13
  - @memberjunction/external-data-source-databricks@6.1.13
  - @memberjunction/external-data-source-mongodb@6.1.13
  - @memberjunction/external-data-source-mysql@6.1.13
  - @memberjunction/external-data-source-oracle@6.1.13
  - @memberjunction/external-data-source-postgres@6.1.13
  - @memberjunction/external-data-source-sqlserver@6.1.13
  - @memberjunction/external-data-source-snowflake@6.1.13
  - @memberjunction/integration-actions@6.1.13
  - @memberjunction/integration-engine@6.1.13
  - @memberjunction/react-linter@6.1.13
  - @memberjunction/record-comparison@6.1.13
  - @memberjunction/scheduling-actions@6.1.13
  - @memberjunction/scheduling-engine-base@6.1.13
  - @memberjunction/geo-core@6.1.13
  - @memberjunction/archiving-action@6.1.13
  - @memberjunction/remote-browser-selfhost@6.1.13
  - @memberjunction/ai-vectors-memory@6.1.13
  - @memberjunction/ai-vectors-qdrant@6.1.13
  - @memberjunction/ai-vectors-sqlserver@6.1.13
  - @memberjunction/ai-vectors-pgvector@6.1.13
  - @memberjunction/auth-providers@6.1.13
  - @memberjunction/data-context-server@6.1.13
  - @memberjunction/server-extensions-core@6.1.13
  - @memberjunction/esignature-docusign@6.1.13
  - @memberjunction/esignature-dropboxsign@6.1.13
  - @memberjunction/esignature-pandadoc@6.1.13
  - @memberjunction/ai-provider-bundle@6.1.13
  - @memberjunction/ai-anthropic@6.1.13
  - @memberjunction/ai-assemblyai@6.1.13
  - @memberjunction/ai-azure@6.1.13
  - @memberjunction/ai-bedrock@6.1.13
  - @memberjunction/ai-betty-bot@6.1.13
  - @memberjunction/ai-blackforestlabs@6.1.13
  - @memberjunction/ai-cerebras@6.1.13
  - @memberjunction/ai-cohere@6.1.13
  - @memberjunction/ai-elevenlabs@6.1.13
  - @memberjunction/ai-fireworks@6.1.13
  - @memberjunction/ai-gemini@6.1.13
  - @memberjunction/ai-groq@6.1.13
  - @memberjunction/ai-heygen@6.1.13
  - @memberjunction/ai-huggingface@6.1.13
  - @memberjunction/ai-inception@6.1.13
  - @memberjunction/ai-inworld@6.1.13
  - @memberjunction/ai-lmstudio@6.1.13
  - @memberjunction/ai-llamacpp@6.1.13
  - @memberjunction/ai-local-embeddings@6.1.13
  - @memberjunction/ai-minimax@6.1.13
  - @memberjunction/ai-mistral@6.1.13
  - @memberjunction/ai-ollama@6.1.13
  - @memberjunction/ai-openai@6.1.13
  - @memberjunction/ai-openrouter@6.1.13
  - @memberjunction/ai-vertex@6.1.13
  - @memberjunction/ai-zhipu@6.1.13
  - @memberjunction/ai-xai@6.1.13
  - @memberjunction/dynamic-packages@6.1.13

## 6.1.12

### Patch Changes

- 634c80a: Security fix in realtime agent sessions for anonymous visitors (backport of #5997).
- Updated dependencies [634c80a]
- Updated dependencies [240be1a]
  - @memberjunction/core@6.1.12
  - @memberjunction/core-entities-server@6.1.12
  - @memberjunction/server@6.1.12
  - @memberjunction/generic-database-provider@6.1.12
  - @memberjunction/codegen-lib@6.1.12
  - @memberjunction/ai-agent-harness@6.1.12
  - @memberjunction/ai-agent-manager@6.1.12
  - @memberjunction/ai-agents@6.1.12
  - @memberjunction/ai-engine-base@6.1.12
  - @memberjunction/ai-core-plus@6.1.12
  - @memberjunction/database-designer-actions@6.1.12
  - @memberjunction/database-designer-core@6.1.12
  - @memberjunction/ai-form-builder@6.1.12
  - @memberjunction/tag-engine-base@6.1.12
  - @memberjunction/computer-use-engine@6.1.12
  - @memberjunction/predictive-studio@6.1.12
  - @memberjunction/ai-prompts@6.1.12
  - @memberjunction/ai-recommendations-rex@6.1.12
  - @memberjunction/ai-bridge-livekit@6.1.12
  - @memberjunction/ai-bridge-ringcentral@6.1.12
  - @memberjunction/ai-bridge-teams@6.1.12
  - @memberjunction/ai-bridge-twilio@6.1.12
  - @memberjunction/ai-bridge-vonage@6.1.12
  - @memberjunction/ai-bridge-server@6.1.12
  - @memberjunction/remote-browser-selfhost@6.1.12
  - @memberjunction/remote-browser-server@6.1.12
  - @memberjunction/ai-reranker@6.1.12
  - @memberjunction/ai-segmentation@6.1.12
  - @memberjunction/ai-vector-dupe@6.1.12
  - @memberjunction/ai-vectors-memory@6.1.12
  - @memberjunction/ai-vectors-pinecone@6.1.12
  - @memberjunction/ai-vectors-qdrant@6.1.12
  - @memberjunction/ai-vectors-sqlserver@6.1.12
  - @memberjunction/ai-vectors-pgvector@6.1.12
  - @memberjunction/actions-apollo@6.1.12
  - @memberjunction/actions-base@6.1.12
  - @memberjunction/actions-bizapps-accounting@6.1.12
  - @memberjunction/actions-bizapps-crm@6.1.12
  - @memberjunction/actions-bizapps-formbuilders@6.1.12
  - @memberjunction/actions-bizapps-lms@6.1.12
  - @memberjunction/actions-bizapps-social@6.1.12
  - @memberjunction/actions-content-autotag@6.1.12
  - @memberjunction/core-actions@6.1.12
  - @memberjunction/actions@6.1.12
  - @memberjunction/action-runtime-host@6.1.12
  - @memberjunction/archiving-action@6.1.12
  - @memberjunction/archiving-engine@6.1.12
  - @memberjunction/auth-providers@6.1.12
  - @memberjunction/communication-types@6.1.12
  - @memberjunction/entity-communications-base@6.1.12
  - @memberjunction/communication-ms-graph@6.1.12
  - @memberjunction/communication-sendgrid@6.1.12
  - @memberjunction/content-autotagging@6.1.12
  - @memberjunction/doc-utils@6.1.12
  - @memberjunction/encryption@6.1.12
  - @memberjunction/external-data-sources@6.1.12
  - @memberjunction/external-data-source-databricks@6.1.12
  - @memberjunction/external-data-source-mongodb@6.1.12
  - @memberjunction/external-data-source-mysql@6.1.12
  - @memberjunction/external-data-source-oracle@6.1.12
  - @memberjunction/external-data-source-postgres@6.1.12
  - @memberjunction/external-data-source-sqlserver@6.1.12
  - @memberjunction/external-data-source-snowflake@6.1.12
  - @memberjunction/integration-actions@6.1.12
  - @memberjunction/integration-engine@6.1.12
  - @memberjunction/core-entities@6.1.12
  - @memberjunction/data-context-server@6.1.12
  - @memberjunction/queue@6.1.12
  - @memberjunction/storage@6.1.12
  - @memberjunction/messaging-adapters@6.1.12
  - @memberjunction/react-linter@6.1.12
  - @memberjunction/record-comparison@6.1.12
  - @memberjunction/record-set-processor@6.1.12
  - @memberjunction/scheduling-actions@6.1.12
  - @memberjunction/scheduling-engine-base@6.1.12
  - @memberjunction/scheduling-engine@6.1.12
  - @memberjunction/search-engine@6.1.12
  - @memberjunction/server-extensions-core@6.1.12
  - @memberjunction/task-graph@6.1.12
  - @memberjunction/templates@6.1.12
  - @memberjunction/testing-engine@6.1.12
  - @memberjunction/testing-integration@6.1.12
  - @memberjunction/esignature@6.1.12
  - @memberjunction/geo-core@6.1.12
  - @memberjunction/ai-provider-bundle@6.1.12
  - @memberjunction/esignature-docusign@6.1.12
  - @memberjunction/esignature-dropboxsign@6.1.12
  - @memberjunction/esignature-pandadoc@6.1.12
  - @memberjunction/ai-anthropic@6.1.12
  - @memberjunction/ai-assemblyai@6.1.12
  - @memberjunction/ai-azure@6.1.12
  - @memberjunction/ai-bedrock@6.1.12
  - @memberjunction/ai-betty-bot@6.1.12
  - @memberjunction/ai-blackforestlabs@6.1.12
  - @memberjunction/ai-cerebras@6.1.12
  - @memberjunction/ai-cohere@6.1.12
  - @memberjunction/ai-elevenlabs@6.1.12
  - @memberjunction/ai-fireworks@6.1.12
  - @memberjunction/ai-gemini@6.1.12
  - @memberjunction/ai-groq@6.1.12
  - @memberjunction/ai-heygen@6.1.12
  - @memberjunction/ai-huggingface@6.1.12
  - @memberjunction/ai-inception@6.1.12
  - @memberjunction/ai-inworld@6.1.12
  - @memberjunction/ai-lmstudio@6.1.12
  - @memberjunction/ai-llamacpp@6.1.12
  - @memberjunction/ai-local-embeddings@6.1.12
  - @memberjunction/ai-minimax@6.1.12
  - @memberjunction/ai-mistral@6.1.12
  - @memberjunction/ai-ollama@6.1.12
  - @memberjunction/ai-openai@6.1.12
  - @memberjunction/ai-openrouter@6.1.12
  - @memberjunction/ai-vertex@6.1.12
  - @memberjunction/ai-zhipu@6.1.12
  - @memberjunction/ai-xai@6.1.12
  - @memberjunction/dynamic-packages@6.1.12

## 6.1.11

### Patch Changes

- Updated dependencies [e7c31cd]
- Updated dependencies [8799d1a]
- Updated dependencies [6ce5c90]
  - @memberjunction/server@6.1.11
  - @memberjunction/core@6.1.11
  - @memberjunction/core-entities-server@6.1.11
  - @memberjunction/generic-database-provider@6.1.11
  - @memberjunction/ai-agent-harness@6.1.11
  - @memberjunction/ai-agent-manager@6.1.11
  - @memberjunction/ai-agents@6.1.11
  - @memberjunction/ai-engine-base@6.1.11
  - @memberjunction/ai-core-plus@6.1.11
  - @memberjunction/database-designer-actions@6.1.11
  - @memberjunction/database-designer-core@6.1.11
  - @memberjunction/ai-form-builder@6.1.11
  - @memberjunction/tag-engine-base@6.1.11
  - @memberjunction/computer-use-engine@6.1.11
  - @memberjunction/predictive-studio@6.1.11
  - @memberjunction/ai-prompts@6.1.11
  - @memberjunction/ai-recommendations-rex@6.1.11
  - @memberjunction/ai-bridge-livekit@6.1.11
  - @memberjunction/ai-bridge-ringcentral@6.1.11
  - @memberjunction/ai-bridge-teams@6.1.11
  - @memberjunction/ai-bridge-twilio@6.1.11
  - @memberjunction/ai-bridge-vonage@6.1.11
  - @memberjunction/ai-bridge-server@6.1.11
  - @memberjunction/remote-browser-selfhost@6.1.11
  - @memberjunction/remote-browser-server@6.1.11
  - @memberjunction/ai-reranker@6.1.11
  - @memberjunction/ai-segmentation@6.1.11
  - @memberjunction/ai-vector-dupe@6.1.11
  - @memberjunction/ai-vectors-memory@6.1.11
  - @memberjunction/ai-vectors-pinecone@6.1.11
  - @memberjunction/ai-vectors-qdrant@6.1.11
  - @memberjunction/ai-vectors-sqlserver@6.1.11
  - @memberjunction/ai-vectors-pgvector@6.1.11
  - @memberjunction/actions-apollo@6.1.11
  - @memberjunction/actions-base@6.1.11
  - @memberjunction/actions-bizapps-accounting@6.1.11
  - @memberjunction/actions-bizapps-crm@6.1.11
  - @memberjunction/actions-bizapps-formbuilders@6.1.11
  - @memberjunction/actions-bizapps-lms@6.1.11
  - @memberjunction/actions-bizapps-social@6.1.11
  - @memberjunction/actions-content-autotag@6.1.11
  - @memberjunction/core-actions@6.1.11
  - @memberjunction/actions@6.1.11
  - @memberjunction/action-runtime-host@6.1.11
  - @memberjunction/archiving-action@6.1.11
  - @memberjunction/archiving-engine@6.1.11
  - @memberjunction/auth-providers@6.1.11
  - @memberjunction/codegen-lib@6.1.11
  - @memberjunction/communication-types@6.1.11
  - @memberjunction/entity-communications-base@6.1.11
  - @memberjunction/communication-ms-graph@6.1.11
  - @memberjunction/communication-sendgrid@6.1.11
  - @memberjunction/content-autotagging@6.1.11
  - @memberjunction/doc-utils@6.1.11
  - @memberjunction/encryption@6.1.11
  - @memberjunction/external-data-sources@6.1.11
  - @memberjunction/external-data-source-databricks@6.1.11
  - @memberjunction/external-data-source-mongodb@6.1.11
  - @memberjunction/external-data-source-mysql@6.1.11
  - @memberjunction/external-data-source-oracle@6.1.11
  - @memberjunction/external-data-source-postgres@6.1.11
  - @memberjunction/external-data-source-sqlserver@6.1.11
  - @memberjunction/external-data-source-snowflake@6.1.11
  - @memberjunction/integration-actions@6.1.11
  - @memberjunction/integration-engine@6.1.11
  - @memberjunction/core-entities@6.1.11
  - @memberjunction/data-context-server@6.1.11
  - @memberjunction/queue@6.1.11
  - @memberjunction/storage@6.1.11
  - @memberjunction/messaging-adapters@6.1.11
  - @memberjunction/react-linter@6.1.11
  - @memberjunction/record-comparison@6.1.11
  - @memberjunction/record-set-processor@6.1.11
  - @memberjunction/scheduling-actions@6.1.11
  - @memberjunction/scheduling-engine-base@6.1.11
  - @memberjunction/scheduling-engine@6.1.11
  - @memberjunction/search-engine@6.1.11
  - @memberjunction/server-extensions-core@6.1.11
  - @memberjunction/task-graph@6.1.11
  - @memberjunction/templates@6.1.11
  - @memberjunction/testing-engine@6.1.11
  - @memberjunction/testing-integration@6.1.11
  - @memberjunction/esignature@6.1.11
  - @memberjunction/geo-core@6.1.11
  - @memberjunction/ai-provider-bundle@6.1.11
  - @memberjunction/esignature-docusign@6.1.11
  - @memberjunction/esignature-dropboxsign@6.1.11
  - @memberjunction/esignature-pandadoc@6.1.11
  - @memberjunction/ai-anthropic@6.1.11
  - @memberjunction/ai-assemblyai@6.1.11
  - @memberjunction/ai-azure@6.1.11
  - @memberjunction/ai-bedrock@6.1.11
  - @memberjunction/ai-betty-bot@6.1.11
  - @memberjunction/ai-blackforestlabs@6.1.11
  - @memberjunction/ai-cerebras@6.1.11
  - @memberjunction/ai-cohere@6.1.11
  - @memberjunction/ai-elevenlabs@6.1.11
  - @memberjunction/ai-fireworks@6.1.11
  - @memberjunction/ai-gemini@6.1.11
  - @memberjunction/ai-groq@6.1.11
  - @memberjunction/ai-heygen@6.1.11
  - @memberjunction/ai-huggingface@6.1.11
  - @memberjunction/ai-inception@6.1.11
  - @memberjunction/ai-inworld@6.1.11
  - @memberjunction/ai-lmstudio@6.1.11
  - @memberjunction/ai-llamacpp@6.1.11
  - @memberjunction/ai-local-embeddings@6.1.11
  - @memberjunction/ai-minimax@6.1.11
  - @memberjunction/ai-mistral@6.1.11
  - @memberjunction/ai-ollama@6.1.11
  - @memberjunction/ai-openai@6.1.11
  - @memberjunction/ai-openrouter@6.1.11
  - @memberjunction/ai-vertex@6.1.11
  - @memberjunction/ai-zhipu@6.1.11
  - @memberjunction/ai-xai@6.1.11
  - @memberjunction/dynamic-packages@6.1.11

## 6.1.10

### Patch Changes

- Updated dependencies [bbcd63a]
- Updated dependencies [6e0a473]
- Updated dependencies [1a940d5]
- Updated dependencies [a7d012e]
- Updated dependencies [98d07ba]
  - @memberjunction/server@6.1.10
  - @memberjunction/core@6.1.10
  - @memberjunction/generic-database-provider@6.1.10
  - @memberjunction/core-entities-server@6.1.10
  - @memberjunction/ai-agent-harness@6.1.10
  - @memberjunction/ai-agent-manager@6.1.10
  - @memberjunction/ai-agents@6.1.10
  - @memberjunction/ai-engine-base@6.1.10
  - @memberjunction/ai-core-plus@6.1.10
  - @memberjunction/database-designer-actions@6.1.10
  - @memberjunction/database-designer-core@6.1.10
  - @memberjunction/ai-form-builder@6.1.10
  - @memberjunction/tag-engine-base@6.1.10
  - @memberjunction/computer-use-engine@6.1.10
  - @memberjunction/predictive-studio@6.1.10
  - @memberjunction/ai-prompts@6.1.10
  - @memberjunction/ai-anthropic@6.1.10
  - @memberjunction/ai-assemblyai@6.1.10
  - @memberjunction/ai-azure@6.1.10
  - @memberjunction/ai-bedrock@6.1.10
  - @memberjunction/ai-betty-bot@6.1.10
  - @memberjunction/ai-blackforestlabs@6.1.10
  - @memberjunction/ai-cerebras@6.1.10
  - @memberjunction/ai-cohere@6.1.10
  - @memberjunction/ai-elevenlabs@6.1.10
  - @memberjunction/ai-fireworks@6.1.10
  - @memberjunction/ai-gemini@6.1.10
  - @memberjunction/ai-groq@6.1.10
  - @memberjunction/ai-heygen@6.1.10
  - @memberjunction/ai-huggingface@6.1.10
  - @memberjunction/ai-inception@6.1.10
  - @memberjunction/ai-inworld@6.1.10
  - @memberjunction/ai-lmstudio@6.1.10
  - @memberjunction/ai-llamacpp@6.1.10
  - @memberjunction/ai-local-embeddings@6.1.10
  - @memberjunction/ai-minimax@6.1.10
  - @memberjunction/ai-mistral@6.1.10
  - @memberjunction/ai-ollama@6.1.10
  - @memberjunction/ai-openai@6.1.10
  - @memberjunction/ai-openrouter@6.1.10
  - @memberjunction/ai-recommendations-rex@6.1.10
  - @memberjunction/ai-vertex@6.1.10
  - @memberjunction/ai-zhipu@6.1.10
  - @memberjunction/ai-xai@6.1.10
  - @memberjunction/ai-bridge-livekit@6.1.10
  - @memberjunction/ai-bridge-ringcentral@6.1.10
  - @memberjunction/ai-bridge-teams@6.1.10
  - @memberjunction/ai-bridge-twilio@6.1.10
  - @memberjunction/ai-bridge-vonage@6.1.10
  - @memberjunction/ai-bridge-server@6.1.10
  - @memberjunction/remote-browser-selfhost@6.1.10
  - @memberjunction/remote-browser-server@6.1.10
  - @memberjunction/ai-reranker@6.1.10
  - @memberjunction/ai-segmentation@6.1.10
  - @memberjunction/ai-vector-dupe@6.1.10
  - @memberjunction/ai-vectors-memory@6.1.10
  - @memberjunction/ai-vectors-pinecone@6.1.10
  - @memberjunction/ai-vectors-qdrant@6.1.10
  - @memberjunction/ai-vectors-sqlserver@6.1.10
  - @memberjunction/ai-vectors-pgvector@6.1.10
  - @memberjunction/actions-apollo@6.1.10
  - @memberjunction/actions-base@6.1.10
  - @memberjunction/actions-bizapps-accounting@6.1.10
  - @memberjunction/actions-bizapps-crm@6.1.10
  - @memberjunction/actions-bizapps-formbuilders@6.1.10
  - @memberjunction/actions-bizapps-lms@6.1.10
  - @memberjunction/actions-bizapps-social@6.1.10
  - @memberjunction/actions-content-autotag@6.1.10
  - @memberjunction/core-actions@6.1.10
  - @memberjunction/actions@6.1.10
  - @memberjunction/action-runtime-host@6.1.10
  - @memberjunction/archiving-action@6.1.10
  - @memberjunction/archiving-engine@6.1.10
  - @memberjunction/auth-providers@6.1.10
  - @memberjunction/codegen-lib@6.1.10
  - @memberjunction/communication-types@6.1.10
  - @memberjunction/entity-communications-base@6.1.10
  - @memberjunction/communication-ms-graph@6.1.10
  - @memberjunction/communication-sendgrid@6.1.10
  - @memberjunction/content-autotagging@6.1.10
  - @memberjunction/doc-utils@6.1.10
  - @memberjunction/encryption@6.1.10
  - @memberjunction/external-data-sources@6.1.10
  - @memberjunction/external-data-source-databricks@6.1.10
  - @memberjunction/external-data-source-mongodb@6.1.10
  - @memberjunction/external-data-source-mysql@6.1.10
  - @memberjunction/external-data-source-oracle@6.1.10
  - @memberjunction/external-data-source-postgres@6.1.10
  - @memberjunction/external-data-source-sqlserver@6.1.10
  - @memberjunction/external-data-source-snowflake@6.1.10
  - @memberjunction/integration-actions@6.1.10
  - @memberjunction/integration-engine@6.1.10
  - @memberjunction/core-entities@6.1.10
  - @memberjunction/data-context-server@6.1.10
  - @memberjunction/queue@6.1.10
  - @memberjunction/storage@6.1.10
  - @memberjunction/messaging-adapters@6.1.10
  - @memberjunction/react-linter@6.1.10
  - @memberjunction/record-comparison@6.1.10
  - @memberjunction/record-set-processor@6.1.10
  - @memberjunction/scheduling-actions@6.1.10
  - @memberjunction/scheduling-engine-base@6.1.10
  - @memberjunction/scheduling-engine@6.1.10
  - @memberjunction/search-engine@6.1.10
  - @memberjunction/server-extensions-core@6.1.10
  - @memberjunction/task-graph@6.1.10
  - @memberjunction/templates@6.1.10
  - @memberjunction/testing-engine@6.1.10
  - @memberjunction/testing-integration@6.1.10
  - @memberjunction/esignature@6.1.10
  - @memberjunction/esignature-docusign@6.1.10
  - @memberjunction/esignature-dropboxsign@6.1.10
  - @memberjunction/esignature-pandadoc@6.1.10
  - @memberjunction/geo-core@6.1.10
  - @memberjunction/ai-provider-bundle@6.1.10
  - @memberjunction/dynamic-packages@6.1.10

## 6.1.9

### Patch Changes

- Updated dependencies [c6b174b]
- Updated dependencies [0bb8c3c]
- Updated dependencies [146e8da]
- Updated dependencies [b334a84]
- Updated dependencies [f37df40]
- Updated dependencies [cc37f75]
- Updated dependencies [3445812]
- Updated dependencies [d163340]
- Updated dependencies [d163340]
- Updated dependencies [d104517]
- Updated dependencies [d163340]
- Updated dependencies [3162699]
  - @memberjunction/server@6.1.9
  - @memberjunction/storage@6.1.9
  - @memberjunction/ai-agents@6.1.9
  - @memberjunction/core-actions@6.1.9
  - @memberjunction/actions-bizapps-social@6.1.9
  - @memberjunction/ai-core-plus@6.1.9
  - @memberjunction/integration-engine@6.1.9
  - @memberjunction/ai-agent-harness@6.1.9
  - @memberjunction/generic-database-provider@6.1.9
  - @memberjunction/core-entities-server@6.1.9
  - @memberjunction/codegen-lib@6.1.9
  - @memberjunction/external-data-sources@6.1.9
  - @memberjunction/react-linter@6.1.9
  - @memberjunction/archiving-engine@6.1.9
  - @memberjunction/content-autotagging@6.1.9
  - @memberjunction/search-engine@6.1.9
  - @memberjunction/esignature@6.1.9
  - @memberjunction/ai-agent-manager@6.1.9
  - @memberjunction/database-designer-core@6.1.9
  - @memberjunction/ai-form-builder@6.1.9
  - @memberjunction/predictive-studio@6.1.9
  - @memberjunction/action-runtime-host@6.1.9
  - @memberjunction/messaging-adapters@6.1.9
  - @memberjunction/record-set-processor@6.1.9
  - @memberjunction/scheduling-engine@6.1.9
  - @memberjunction/task-graph@6.1.9
  - @memberjunction/testing-engine@6.1.9
  - @memberjunction/actions-content-autotag@6.1.9
  - @memberjunction/ai-engine-base@6.1.9
  - @memberjunction/database-designer-actions@6.1.9
  - @memberjunction/tag-engine-base@6.1.9
  - @memberjunction/computer-use-engine@6.1.9
  - @memberjunction/ai-prompts@6.1.9
  - @memberjunction/ai-anthropic@6.1.9
  - @memberjunction/ai-assemblyai@6.1.9
  - @memberjunction/ai-azure@6.1.9
  - @memberjunction/ai-bedrock@6.1.9
  - @memberjunction/ai-betty-bot@6.1.9
  - @memberjunction/ai-blackforestlabs@6.1.9
  - @memberjunction/ai-cerebras@6.1.9
  - @memberjunction/ai-cohere@6.1.9
  - @memberjunction/ai-elevenlabs@6.1.9
  - @memberjunction/ai-fireworks@6.1.9
  - @memberjunction/ai-gemini@6.1.9
  - @memberjunction/ai-groq@6.1.9
  - @memberjunction/ai-heygen@6.1.9
  - @memberjunction/ai-huggingface@6.1.9
  - @memberjunction/ai-inception@6.1.9
  - @memberjunction/ai-inworld@6.1.9
  - @memberjunction/ai-lmstudio@6.1.9
  - @memberjunction/ai-llamacpp@6.1.9
  - @memberjunction/ai-local-embeddings@6.1.9
  - @memberjunction/ai-minimax@6.1.9
  - @memberjunction/ai-mistral@6.1.9
  - @memberjunction/ai-ollama@6.1.9
  - @memberjunction/ai-openai@6.1.9
  - @memberjunction/ai-openrouter@6.1.9
  - @memberjunction/ai-recommendations-rex@6.1.9
  - @memberjunction/ai-vertex@6.1.9
  - @memberjunction/ai-zhipu@6.1.9
  - @memberjunction/ai-xai@6.1.9
  - @memberjunction/ai-bridge-livekit@6.1.9
  - @memberjunction/ai-bridge-ringcentral@6.1.9
  - @memberjunction/ai-bridge-teams@6.1.9
  - @memberjunction/ai-bridge-twilio@6.1.9
  - @memberjunction/ai-bridge-vonage@6.1.9
  - @memberjunction/ai-bridge-server@6.1.9
  - @memberjunction/remote-browser-selfhost@6.1.9
  - @memberjunction/remote-browser-server@6.1.9
  - @memberjunction/ai-reranker@6.1.9
  - @memberjunction/ai-segmentation@6.1.9
  - @memberjunction/ai-vector-dupe@6.1.9
  - @memberjunction/ai-vectors-memory@6.1.9
  - @memberjunction/ai-vectors-pinecone@6.1.9
  - @memberjunction/ai-vectors-qdrant@6.1.9
  - @memberjunction/ai-vectors-sqlserver@6.1.9
  - @memberjunction/ai-vectors-pgvector@6.1.9
  - @memberjunction/actions-apollo@6.1.9
  - @memberjunction/actions-base@6.1.9
  - @memberjunction/actions-bizapps-accounting@6.1.9
  - @memberjunction/actions-bizapps-crm@6.1.9
  - @memberjunction/actions-bizapps-formbuilders@6.1.9
  - @memberjunction/actions-bizapps-lms@6.1.9
  - @memberjunction/actions@6.1.9
  - @memberjunction/archiving-action@6.1.9
  - @memberjunction/auth-providers@6.1.9
  - @memberjunction/communication-types@6.1.9
  - @memberjunction/entity-communications-base@6.1.9
  - @memberjunction/communication-ms-graph@6.1.9
  - @memberjunction/communication-sendgrid@6.1.9
  - @memberjunction/doc-utils@6.1.9
  - @memberjunction/encryption@6.1.9
  - @memberjunction/external-data-source-databricks@6.1.9
  - @memberjunction/external-data-source-mongodb@6.1.9
  - @memberjunction/external-data-source-mysql@6.1.9
  - @memberjunction/external-data-source-oracle@6.1.9
  - @memberjunction/external-data-source-postgres@6.1.9
  - @memberjunction/external-data-source-sqlserver@6.1.9
  - @memberjunction/external-data-source-snowflake@6.1.9
  - @memberjunction/integration-actions@6.1.9
  - @memberjunction/core@6.1.9
  - @memberjunction/core-entities@6.1.9
  - @memberjunction/data-context-server@6.1.9
  - @memberjunction/queue@6.1.9
  - @memberjunction/record-comparison@6.1.9
  - @memberjunction/scheduling-actions@6.1.9
  - @memberjunction/scheduling-engine-base@6.1.9
  - @memberjunction/server-extensions-core@6.1.9
  - @memberjunction/templates@6.1.9
  - @memberjunction/testing-integration@6.1.9
  - @memberjunction/esignature-docusign@6.1.9
  - @memberjunction/esignature-dropboxsign@6.1.9
  - @memberjunction/esignature-pandadoc@6.1.9
  - @memberjunction/geo-core@6.1.9
  - @memberjunction/ai-provider-bundle@6.1.9
  - @memberjunction/dynamic-packages@6.1.9

## 6.1.8

### Patch Changes

- Updated dependencies [179ca30]
- Updated dependencies [589e5c8]
- Updated dependencies [9b68fcb]
  - @memberjunction/core@6.1.8
  - @memberjunction/server@6.1.8
  - @memberjunction/ai-agent-harness@6.1.8
  - @memberjunction/ai-agent-manager@6.1.8
  - @memberjunction/ai-agents@6.1.8
  - @memberjunction/ai-engine-base@6.1.8
  - @memberjunction/ai-core-plus@6.1.8
  - @memberjunction/database-designer-actions@6.1.8
  - @memberjunction/database-designer-core@6.1.8
  - @memberjunction/ai-form-builder@6.1.8
  - @memberjunction/tag-engine-base@6.1.8
  - @memberjunction/computer-use-engine@6.1.8
  - @memberjunction/predictive-studio@6.1.8
  - @memberjunction/ai-prompts@6.1.8
  - @memberjunction/ai-recommendations-rex@6.1.8
  - @memberjunction/ai-bridge-livekit@6.1.8
  - @memberjunction/ai-bridge-ringcentral@6.1.8
  - @memberjunction/ai-bridge-teams@6.1.8
  - @memberjunction/ai-bridge-twilio@6.1.8
  - @memberjunction/ai-bridge-vonage@6.1.8
  - @memberjunction/ai-bridge-server@6.1.8
  - @memberjunction/remote-browser-selfhost@6.1.8
  - @memberjunction/remote-browser-server@6.1.8
  - @memberjunction/ai-reranker@6.1.8
  - @memberjunction/ai-segmentation@6.1.8
  - @memberjunction/ai-vector-dupe@6.1.8
  - @memberjunction/ai-vectors-memory@6.1.8
  - @memberjunction/ai-vectors-pinecone@6.1.8
  - @memberjunction/ai-vectors-qdrant@6.1.8
  - @memberjunction/ai-vectors-sqlserver@6.1.8
  - @memberjunction/ai-vectors-pgvector@6.1.8
  - @memberjunction/actions-apollo@6.1.8
  - @memberjunction/actions-base@6.1.8
  - @memberjunction/actions-bizapps-accounting@6.1.8
  - @memberjunction/actions-bizapps-crm@6.1.8
  - @memberjunction/actions-bizapps-formbuilders@6.1.8
  - @memberjunction/actions-bizapps-lms@6.1.8
  - @memberjunction/actions-bizapps-social@6.1.8
  - @memberjunction/actions-content-autotag@6.1.8
  - @memberjunction/core-actions@6.1.8
  - @memberjunction/actions@6.1.8
  - @memberjunction/action-runtime-host@6.1.8
  - @memberjunction/archiving-action@6.1.8
  - @memberjunction/archiving-engine@6.1.8
  - @memberjunction/auth-providers@6.1.8
  - @memberjunction/codegen-lib@6.1.8
  - @memberjunction/communication-types@6.1.8
  - @memberjunction/entity-communications-base@6.1.8
  - @memberjunction/communication-ms-graph@6.1.8
  - @memberjunction/communication-sendgrid@6.1.8
  - @memberjunction/content-autotagging@6.1.8
  - @memberjunction/doc-utils@6.1.8
  - @memberjunction/encryption@6.1.8
  - @memberjunction/external-data-sources@6.1.8
  - @memberjunction/external-data-source-databricks@6.1.8
  - @memberjunction/external-data-source-mongodb@6.1.8
  - @memberjunction/external-data-source-mysql@6.1.8
  - @memberjunction/external-data-source-oracle@6.1.8
  - @memberjunction/external-data-source-postgres@6.1.8
  - @memberjunction/external-data-source-sqlserver@6.1.8
  - @memberjunction/external-data-source-snowflake@6.1.8
  - @memberjunction/generic-database-provider@6.1.8
  - @memberjunction/integration-actions@6.1.8
  - @memberjunction/integration-engine@6.1.8
  - @memberjunction/core-entities@6.1.8
  - @memberjunction/core-entities-server@6.1.8
  - @memberjunction/data-context-server@6.1.8
  - @memberjunction/queue@6.1.8
  - @memberjunction/storage@6.1.8
  - @memberjunction/messaging-adapters@6.1.8
  - @memberjunction/react-linter@6.1.8
  - @memberjunction/record-comparison@6.1.8
  - @memberjunction/record-set-processor@6.1.8
  - @memberjunction/scheduling-actions@6.1.8
  - @memberjunction/scheduling-engine-base@6.1.8
  - @memberjunction/scheduling-engine@6.1.8
  - @memberjunction/search-engine@6.1.8
  - @memberjunction/server-extensions-core@6.1.8
  - @memberjunction/task-graph@6.1.8
  - @memberjunction/templates@6.1.8
  - @memberjunction/testing-engine@6.1.8
  - @memberjunction/testing-integration@6.1.8
  - @memberjunction/esignature@6.1.8
  - @memberjunction/geo-core@6.1.8
  - @memberjunction/ai-provider-bundle@6.1.8
  - @memberjunction/esignature-docusign@6.1.8
  - @memberjunction/esignature-dropboxsign@6.1.8
  - @memberjunction/esignature-pandadoc@6.1.8
  - @memberjunction/ai-anthropic@6.1.8
  - @memberjunction/ai-assemblyai@6.1.8
  - @memberjunction/ai-azure@6.1.8
  - @memberjunction/ai-bedrock@6.1.8
  - @memberjunction/ai-betty-bot@6.1.8
  - @memberjunction/ai-blackforestlabs@6.1.8
  - @memberjunction/ai-cerebras@6.1.8
  - @memberjunction/ai-cohere@6.1.8
  - @memberjunction/ai-elevenlabs@6.1.8
  - @memberjunction/ai-fireworks@6.1.8
  - @memberjunction/ai-gemini@6.1.8
  - @memberjunction/ai-groq@6.1.8
  - @memberjunction/ai-heygen@6.1.8
  - @memberjunction/ai-huggingface@6.1.8
  - @memberjunction/ai-inception@6.1.8
  - @memberjunction/ai-inworld@6.1.8
  - @memberjunction/ai-lmstudio@6.1.8
  - @memberjunction/ai-llamacpp@6.1.8
  - @memberjunction/ai-local-embeddings@6.1.8
  - @memberjunction/ai-minimax@6.1.8
  - @memberjunction/ai-mistral@6.1.8
  - @memberjunction/ai-ollama@6.1.8
  - @memberjunction/ai-openai@6.1.8
  - @memberjunction/ai-openrouter@6.1.8
  - @memberjunction/ai-vertex@6.1.8
  - @memberjunction/ai-zhipu@6.1.8
  - @memberjunction/ai-xai@6.1.8
  - @memberjunction/dynamic-packages@6.1.8

## 6.1.7

### Patch Changes

- Updated dependencies [4795ddd]
- Updated dependencies [1e9bd0f]
- Updated dependencies [12663f0]
- Updated dependencies [d3da8ab]
- Updated dependencies [4a790a4]
  - @memberjunction/actions-bizapps-accounting@6.1.7
  - @memberjunction/core@6.1.7
  - @memberjunction/core-entities@6.1.7
  - @memberjunction/react-linter@6.1.7
  - @memberjunction/integration-engine@6.1.7
  - @memberjunction/server@6.1.7
  - @memberjunction/ai-agent-harness@6.1.7
  - @memberjunction/ai-agent-manager@6.1.7
  - @memberjunction/ai-agents@6.1.7
  - @memberjunction/ai-engine-base@6.1.7
  - @memberjunction/ai-core-plus@6.1.7
  - @memberjunction/database-designer-actions@6.1.7
  - @memberjunction/database-designer-core@6.1.7
  - @memberjunction/ai-form-builder@6.1.7
  - @memberjunction/tag-engine-base@6.1.7
  - @memberjunction/computer-use-engine@6.1.7
  - @memberjunction/predictive-studio@6.1.7
  - @memberjunction/ai-prompts@6.1.7
  - @memberjunction/ai-recommendations-rex@6.1.7
  - @memberjunction/ai-bridge-livekit@6.1.7
  - @memberjunction/ai-bridge-ringcentral@6.1.7
  - @memberjunction/ai-bridge-teams@6.1.7
  - @memberjunction/ai-bridge-twilio@6.1.7
  - @memberjunction/ai-bridge-vonage@6.1.7
  - @memberjunction/ai-bridge-server@6.1.7
  - @memberjunction/remote-browser-selfhost@6.1.7
  - @memberjunction/remote-browser-server@6.1.7
  - @memberjunction/ai-reranker@6.1.7
  - @memberjunction/ai-segmentation@6.1.7
  - @memberjunction/ai-vector-dupe@6.1.7
  - @memberjunction/ai-vectors-memory@6.1.7
  - @memberjunction/ai-vectors-pinecone@6.1.7
  - @memberjunction/ai-vectors-qdrant@6.1.7
  - @memberjunction/ai-vectors-sqlserver@6.1.7
  - @memberjunction/ai-vectors-pgvector@6.1.7
  - @memberjunction/actions-apollo@6.1.7
  - @memberjunction/actions-base@6.1.7
  - @memberjunction/actions-bizapps-crm@6.1.7
  - @memberjunction/actions-bizapps-formbuilders@6.1.7
  - @memberjunction/actions-bizapps-lms@6.1.7
  - @memberjunction/actions-bizapps-social@6.1.7
  - @memberjunction/actions-content-autotag@6.1.7
  - @memberjunction/core-actions@6.1.7
  - @memberjunction/actions@6.1.7
  - @memberjunction/action-runtime-host@6.1.7
  - @memberjunction/archiving-action@6.1.7
  - @memberjunction/archiving-engine@6.1.7
  - @memberjunction/auth-providers@6.1.7
  - @memberjunction/codegen-lib@6.1.7
  - @memberjunction/communication-types@6.1.7
  - @memberjunction/entity-communications-base@6.1.7
  - @memberjunction/communication-ms-graph@6.1.7
  - @memberjunction/communication-sendgrid@6.1.7
  - @memberjunction/content-autotagging@6.1.7
  - @memberjunction/doc-utils@6.1.7
  - @memberjunction/encryption@6.1.7
  - @memberjunction/external-data-sources@6.1.7
  - @memberjunction/external-data-source-databricks@6.1.7
  - @memberjunction/external-data-source-mongodb@6.1.7
  - @memberjunction/external-data-source-mysql@6.1.7
  - @memberjunction/external-data-source-oracle@6.1.7
  - @memberjunction/external-data-source-postgres@6.1.7
  - @memberjunction/external-data-source-sqlserver@6.1.7
  - @memberjunction/external-data-source-snowflake@6.1.7
  - @memberjunction/generic-database-provider@6.1.7
  - @memberjunction/integration-actions@6.1.7
  - @memberjunction/core-entities-server@6.1.7
  - @memberjunction/data-context-server@6.1.7
  - @memberjunction/queue@6.1.7
  - @memberjunction/storage@6.1.7
  - @memberjunction/messaging-adapters@6.1.7
  - @memberjunction/record-comparison@6.1.7
  - @memberjunction/record-set-processor@6.1.7
  - @memberjunction/scheduling-actions@6.1.7
  - @memberjunction/scheduling-engine-base@6.1.7
  - @memberjunction/scheduling-engine@6.1.7
  - @memberjunction/search-engine@6.1.7
  - @memberjunction/server-extensions-core@6.1.7
  - @memberjunction/task-graph@6.1.7
  - @memberjunction/templates@6.1.7
  - @memberjunction/testing-engine@6.1.7
  - @memberjunction/testing-integration@6.1.7
  - @memberjunction/esignature@6.1.7
  - @memberjunction/geo-core@6.1.7
  - @memberjunction/ai-provider-bundle@6.1.7
  - @memberjunction/esignature-docusign@6.1.7
  - @memberjunction/esignature-dropboxsign@6.1.7
  - @memberjunction/esignature-pandadoc@6.1.7
  - @memberjunction/ai-anthropic@6.1.7
  - @memberjunction/ai-assemblyai@6.1.7
  - @memberjunction/ai-azure@6.1.7
  - @memberjunction/ai-bedrock@6.1.7
  - @memberjunction/ai-betty-bot@6.1.7
  - @memberjunction/ai-blackforestlabs@6.1.7
  - @memberjunction/ai-cerebras@6.1.7
  - @memberjunction/ai-cohere@6.1.7
  - @memberjunction/ai-elevenlabs@6.1.7
  - @memberjunction/ai-fireworks@6.1.7
  - @memberjunction/ai-gemini@6.1.7
  - @memberjunction/ai-groq@6.1.7
  - @memberjunction/ai-heygen@6.1.7
  - @memberjunction/ai-huggingface@6.1.7
  - @memberjunction/ai-inception@6.1.7
  - @memberjunction/ai-inworld@6.1.7
  - @memberjunction/ai-lmstudio@6.1.7
  - @memberjunction/ai-llamacpp@6.1.7
  - @memberjunction/ai-local-embeddings@6.1.7
  - @memberjunction/ai-minimax@6.1.7
  - @memberjunction/ai-mistral@6.1.7
  - @memberjunction/ai-ollama@6.1.7
  - @memberjunction/ai-openai@6.1.7
  - @memberjunction/ai-openrouter@6.1.7
  - @memberjunction/ai-vertex@6.1.7
  - @memberjunction/ai-zhipu@6.1.7
  - @memberjunction/ai-xai@6.1.7
  - @memberjunction/dynamic-packages@6.1.7

## 6.1.6

### Patch Changes

- Updated dependencies [6706862]
- Updated dependencies [e9cf2a5]
- Updated dependencies [2ddd0a1]
- Updated dependencies [fc52d42]
- Updated dependencies [f8105e1]
- Updated dependencies [6a08d8d]
- Updated dependencies [581494e]
- Updated dependencies [f7c03d6]
- Updated dependencies [d1631cc]
- Updated dependencies [2cfffad]
- Updated dependencies [d1631cc]
- Updated dependencies [3da2398]
- Updated dependencies [09aa3c2]
- Updated dependencies [d820b5b]
- Updated dependencies [98ab6b7]
- Updated dependencies [3ba853b]
- Updated dependencies [92950f3]
- Updated dependencies [07caab3]
- Updated dependencies [9687d7d]
- Updated dependencies [8b24792]
- Updated dependencies [3b6596b]
- Updated dependencies [43172b6]
- Updated dependencies [337ac76]
- Updated dependencies [46dbac9]
- Updated dependencies [f950aaa]
- Updated dependencies [60f3af3]
- Updated dependencies [6c0b399]
- Updated dependencies [4904fa1]
- Updated dependencies [66e28fa]
- Updated dependencies [7ad9613]
- Updated dependencies [5556a48]
- Updated dependencies [a603cf8]
- Updated dependencies [e175ac3]
- Updated dependencies [b2ff821]
- Updated dependencies [b741252]
- Updated dependencies [584346f]
- Updated dependencies [ceff031]
- Updated dependencies [3a16ad3]
- Updated dependencies [a55ea8f]
- Updated dependencies [210155c]
- Updated dependencies [ae444b4]
- Updated dependencies [3da2398]
- Updated dependencies [a2b1e4d]
  - @memberjunction/ai-agents@6.1.6
  - @memberjunction/ai-gemini@6.1.6
  - @memberjunction/storage@6.1.6
  - @memberjunction/server@6.1.6
  - @memberjunction/codegen-lib@6.1.6
  - @memberjunction/ai-prompts@6.1.6
  - @memberjunction/generic-database-provider@6.1.6
  - @memberjunction/ai-vector-dupe@6.1.6
  - @memberjunction/core@6.1.6
  - @memberjunction/core-actions@6.1.6
  - @memberjunction/actions-content-autotag@6.1.6
  - @memberjunction/ai-vertex@6.1.6
  - @memberjunction/ai-bedrock@6.1.6
  - @memberjunction/react-linter@6.1.6
  - @memberjunction/core-entities-server@6.1.6
  - @memberjunction/ai-core-plus@6.1.6
  - @memberjunction/actions-base@6.1.6
  - @memberjunction/search-engine@6.1.6
  - @memberjunction/actions@6.1.6
  - @memberjunction/database-designer-actions@6.1.6
  - @memberjunction/templates@6.1.6
  - @memberjunction/data-context-server@6.1.6
  - @memberjunction/task-graph@6.1.6
  - @memberjunction/ai-xai@6.1.6
  - @memberjunction/ai-agent-harness@6.1.6
  - @memberjunction/ai-agent-manager@6.1.6
  - @memberjunction/database-designer-core@6.1.6
  - @memberjunction/ai-form-builder@6.1.6
  - @memberjunction/predictive-studio@6.1.6
  - @memberjunction/action-runtime-host@6.1.6
  - @memberjunction/messaging-adapters@6.1.6
  - @memberjunction/record-set-processor@6.1.6
  - @memberjunction/scheduling-engine@6.1.6
  - @memberjunction/testing-engine@6.1.6
  - @memberjunction/ai-engine-base@6.1.6
  - @memberjunction/computer-use-engine@6.1.6
  - @memberjunction/ai-anthropic@6.1.6
  - @memberjunction/ai-assemblyai@6.1.6
  - @memberjunction/ai-azure@6.1.6
  - @memberjunction/ai-betty-bot@6.1.6
  - @memberjunction/ai-blackforestlabs@6.1.6
  - @memberjunction/ai-cerebras@6.1.6
  - @memberjunction/ai-cohere@6.1.6
  - @memberjunction/ai-elevenlabs@6.1.6
  - @memberjunction/ai-fireworks@6.1.6
  - @memberjunction/ai-groq@6.1.6
  - @memberjunction/ai-heygen@6.1.6
  - @memberjunction/ai-huggingface@6.1.6
  - @memberjunction/ai-inception@6.1.6
  - @memberjunction/ai-inworld@6.1.6
  - @memberjunction/ai-lmstudio@6.1.6
  - @memberjunction/ai-llamacpp@6.1.6
  - @memberjunction/ai-local-embeddings@6.1.6
  - @memberjunction/ai-minimax@6.1.6
  - @memberjunction/ai-mistral@6.1.6
  - @memberjunction/ai-ollama@6.1.6
  - @memberjunction/ai-openai@6.1.6
  - @memberjunction/ai-openrouter@6.1.6
  - @memberjunction/ai-recommendations-rex@6.1.6
  - @memberjunction/ai-zhipu@6.1.6
  - @memberjunction/ai-bridge-server@6.1.6
  - @memberjunction/remote-browser-server@6.1.6
  - @memberjunction/ai-reranker@6.1.6
  - @memberjunction/communication-ms-graph@6.1.6
  - @memberjunction/content-autotagging@6.1.6
  - @memberjunction/core-entities@6.1.6
  - @memberjunction/queue@6.1.6
  - @memberjunction/ai-provider-bundle@6.1.6
  - @memberjunction/archiving-engine@6.1.6
  - @memberjunction/esignature@6.1.6
  - @memberjunction/ai-segmentation@6.1.6
  - @memberjunction/testing-integration@6.1.6
  - @memberjunction/tag-engine-base@6.1.6
  - @memberjunction/ai-bridge-livekit@6.1.6
  - @memberjunction/ai-bridge-ringcentral@6.1.6
  - @memberjunction/ai-bridge-teams@6.1.6
  - @memberjunction/ai-bridge-twilio@6.1.6
  - @memberjunction/ai-bridge-vonage@6.1.6
  - @memberjunction/remote-browser-selfhost@6.1.6
  - @memberjunction/ai-vectors-memory@6.1.6
  - @memberjunction/ai-vectors-pinecone@6.1.6
  - @memberjunction/ai-vectors-qdrant@6.1.6
  - @memberjunction/ai-vectors-sqlserver@6.1.6
  - @memberjunction/ai-vectors-pgvector@6.1.6
  - @memberjunction/actions-apollo@6.1.6
  - @memberjunction/actions-bizapps-accounting@6.1.6
  - @memberjunction/actions-bizapps-crm@6.1.6
  - @memberjunction/actions-bizapps-formbuilders@6.1.6
  - @memberjunction/actions-bizapps-lms@6.1.6
  - @memberjunction/actions-bizapps-social@6.1.6
  - @memberjunction/archiving-action@6.1.6
  - @memberjunction/auth-providers@6.1.6
  - @memberjunction/communication-types@6.1.6
  - @memberjunction/entity-communications-base@6.1.6
  - @memberjunction/communication-sendgrid@6.1.6
  - @memberjunction/doc-utils@6.1.6
  - @memberjunction/encryption@6.1.6
  - @memberjunction/external-data-sources@6.1.6
  - @memberjunction/external-data-source-databricks@6.1.6
  - @memberjunction/external-data-source-mongodb@6.1.6
  - @memberjunction/external-data-source-mysql@6.1.6
  - @memberjunction/external-data-source-oracle@6.1.6
  - @memberjunction/external-data-source-postgres@6.1.6
  - @memberjunction/external-data-source-sqlserver@6.1.6
  - @memberjunction/external-data-source-snowflake@6.1.6
  - @memberjunction/integration-actions@6.1.6
  - @memberjunction/integration-engine@6.1.6
  - @memberjunction/record-comparison@6.1.6
  - @memberjunction/scheduling-actions@6.1.6
  - @memberjunction/scheduling-engine-base@6.1.6
  - @memberjunction/server-extensions-core@6.1.6
  - @memberjunction/geo-core@6.1.6
  - @memberjunction/esignature-docusign@6.1.6
  - @memberjunction/esignature-dropboxsign@6.1.6
  - @memberjunction/esignature-pandadoc@6.1.6
  - @memberjunction/dynamic-packages@6.1.6

## 6.1.5

### Patch Changes

- Updated dependencies [11bf565]
- Updated dependencies [f79063b]
- Updated dependencies [3910bd5]
- Updated dependencies [8ee1709]
- Updated dependencies [8ee1709]
- Updated dependencies [13d92ac]
- Updated dependencies [1057ffe]
- Updated dependencies [ad65a01]
- Updated dependencies [c3d7e50]
- Updated dependencies [0885fb6]
- Updated dependencies [77f9e8d]
- Updated dependencies [ec5f382]
  - @memberjunction/actions-bizapps-accounting@6.1.5
  - @memberjunction/codegen-lib@6.1.5
  - @memberjunction/core@6.1.5
  - @memberjunction/actions-base@6.1.5
  - @memberjunction/actions@6.1.5
  - @memberjunction/task-graph@6.1.5
  - @memberjunction/server@6.1.5
  - @memberjunction/core-entities@6.1.5
  - @memberjunction/ai-agents@6.1.5
  - @memberjunction/testing-integration@6.1.5
  - @memberjunction/ai-prompts@6.1.5
  - @memberjunction/ai-gemini@6.1.5
  - @memberjunction/ai-vertex@6.1.5
  - @memberjunction/ai-anthropic@6.1.5
  - @memberjunction/testing-engine@6.1.5
  - @memberjunction/generic-database-provider@6.1.5
  - @memberjunction/ai-openai@6.1.5
  - @memberjunction/core-entities-server@6.1.5
  - @memberjunction/ai-agent-harness@6.1.5
  - @memberjunction/ai-agent-manager@6.1.5
  - @memberjunction/ai-engine-base@6.1.5
  - @memberjunction/ai-core-plus@6.1.5
  - @memberjunction/database-designer-actions@6.1.5
  - @memberjunction/database-designer-core@6.1.5
  - @memberjunction/ai-form-builder@6.1.5
  - @memberjunction/tag-engine-base@6.1.5
  - @memberjunction/computer-use-engine@6.1.5
  - @memberjunction/predictive-studio@6.1.5
  - @memberjunction/ai-recommendations-rex@6.1.5
  - @memberjunction/ai-bridge-livekit@6.1.5
  - @memberjunction/ai-bridge-ringcentral@6.1.5
  - @memberjunction/ai-bridge-teams@6.1.5
  - @memberjunction/ai-bridge-twilio@6.1.5
  - @memberjunction/ai-bridge-vonage@6.1.5
  - @memberjunction/ai-bridge-server@6.1.5
  - @memberjunction/remote-browser-selfhost@6.1.5
  - @memberjunction/remote-browser-server@6.1.5
  - @memberjunction/ai-reranker@6.1.5
  - @memberjunction/ai-segmentation@6.1.5
  - @memberjunction/ai-vector-dupe@6.1.5
  - @memberjunction/ai-vectors-memory@6.1.5
  - @memberjunction/ai-vectors-pinecone@6.1.5
  - @memberjunction/ai-vectors-qdrant@6.1.5
  - @memberjunction/ai-vectors-sqlserver@6.1.5
  - @memberjunction/ai-vectors-pgvector@6.1.5
  - @memberjunction/actions-apollo@6.1.5
  - @memberjunction/actions-bizapps-crm@6.1.5
  - @memberjunction/actions-bizapps-formbuilders@6.1.5
  - @memberjunction/actions-bizapps-lms@6.1.5
  - @memberjunction/actions-bizapps-social@6.1.5
  - @memberjunction/actions-content-autotag@6.1.5
  - @memberjunction/core-actions@6.1.5
  - @memberjunction/action-runtime-host@6.1.5
  - @memberjunction/archiving-action@6.1.5
  - @memberjunction/archiving-engine@6.1.5
  - @memberjunction/auth-providers@6.1.5
  - @memberjunction/communication-types@6.1.5
  - @memberjunction/entity-communications-base@6.1.5
  - @memberjunction/communication-ms-graph@6.1.5
  - @memberjunction/communication-sendgrid@6.1.5
  - @memberjunction/content-autotagging@6.1.5
  - @memberjunction/doc-utils@6.1.5
  - @memberjunction/encryption@6.1.5
  - @memberjunction/external-data-sources@6.1.5
  - @memberjunction/external-data-source-databricks@6.1.5
  - @memberjunction/external-data-source-mongodb@6.1.5
  - @memberjunction/external-data-source-mysql@6.1.5
  - @memberjunction/external-data-source-oracle@6.1.5
  - @memberjunction/external-data-source-postgres@6.1.5
  - @memberjunction/external-data-source-sqlserver@6.1.5
  - @memberjunction/external-data-source-snowflake@6.1.5
  - @memberjunction/integration-actions@6.1.5
  - @memberjunction/integration-engine@6.1.5
  - @memberjunction/data-context-server@6.1.5
  - @memberjunction/queue@6.1.5
  - @memberjunction/storage@6.1.5
  - @memberjunction/messaging-adapters@6.1.5
  - @memberjunction/react-linter@6.1.5
  - @memberjunction/record-comparison@6.1.5
  - @memberjunction/record-set-processor@6.1.5
  - @memberjunction/scheduling-actions@6.1.5
  - @memberjunction/scheduling-engine-base@6.1.5
  - @memberjunction/scheduling-engine@6.1.5
  - @memberjunction/search-engine@6.1.5
  - @memberjunction/server-extensions-core@6.1.5
  - @memberjunction/templates@6.1.5
  - @memberjunction/esignature@6.1.5
  - @memberjunction/geo-core@6.1.5
  - @memberjunction/ai-provider-bundle@6.1.5
  - @memberjunction/ai-assemblyai@6.1.5
  - @memberjunction/ai-azure@6.1.5
  - @memberjunction/ai-bedrock@6.1.5
  - @memberjunction/ai-betty-bot@6.1.5
  - @memberjunction/ai-blackforestlabs@6.1.5
  - @memberjunction/ai-cerebras@6.1.5
  - @memberjunction/ai-cohere@6.1.5
  - @memberjunction/ai-elevenlabs@6.1.5
  - @memberjunction/ai-fireworks@6.1.5
  - @memberjunction/ai-groq@6.1.5
  - @memberjunction/ai-heygen@6.1.5
  - @memberjunction/ai-huggingface@6.1.5
  - @memberjunction/ai-inception@6.1.5
  - @memberjunction/ai-inworld@6.1.5
  - @memberjunction/ai-lmstudio@6.1.5
  - @memberjunction/ai-llamacpp@6.1.5
  - @memberjunction/ai-local-embeddings@6.1.5
  - @memberjunction/ai-minimax@6.1.5
  - @memberjunction/ai-mistral@6.1.5
  - @memberjunction/ai-ollama@6.1.5
  - @memberjunction/ai-openrouter@6.1.5
  - @memberjunction/ai-zhipu@6.1.5
  - @memberjunction/ai-xai@6.1.5
  - @memberjunction/esignature-docusign@6.1.5
  - @memberjunction/esignature-dropboxsign@6.1.5
  - @memberjunction/esignature-pandadoc@6.1.5
  - @memberjunction/dynamic-packages@6.1.5

## 6.1.4

### Patch Changes

- Updated dependencies [6a3e1d2]
- Updated dependencies [982fbfe]
  - @memberjunction/server@6.1.4
  - @memberjunction/core@6.1.4
  - @memberjunction/core-entities@6.1.4
  - @memberjunction/ai-agent-harness@6.1.4
  - @memberjunction/ai-agent-manager@6.1.4
  - @memberjunction/ai-agents@6.1.4
  - @memberjunction/ai-engine-base@6.1.4
  - @memberjunction/ai-core-plus@6.1.4
  - @memberjunction/database-designer-actions@6.1.4
  - @memberjunction/database-designer-core@6.1.4
  - @memberjunction/ai-form-builder@6.1.4
  - @memberjunction/tag-engine-base@6.1.4
  - @memberjunction/computer-use-engine@6.1.4
  - @memberjunction/predictive-studio@6.1.4
  - @memberjunction/ai-prompts@6.1.4
  - @memberjunction/ai-recommendations-rex@6.1.4
  - @memberjunction/ai-bridge-livekit@6.1.4
  - @memberjunction/ai-bridge-ringcentral@6.1.4
  - @memberjunction/ai-bridge-teams@6.1.4
  - @memberjunction/ai-bridge-twilio@6.1.4
  - @memberjunction/ai-bridge-vonage@6.1.4
  - @memberjunction/ai-bridge-server@6.1.4
  - @memberjunction/remote-browser-selfhost@6.1.4
  - @memberjunction/remote-browser-server@6.1.4
  - @memberjunction/ai-reranker@6.1.4
  - @memberjunction/ai-segmentation@6.1.4
  - @memberjunction/ai-vector-dupe@6.1.4
  - @memberjunction/ai-vectors-memory@6.1.4
  - @memberjunction/ai-vectors-pinecone@6.1.4
  - @memberjunction/ai-vectors-qdrant@6.1.4
  - @memberjunction/ai-vectors-sqlserver@6.1.4
  - @memberjunction/ai-vectors-pgvector@6.1.4
  - @memberjunction/actions-apollo@6.1.4
  - @memberjunction/actions-base@6.1.4
  - @memberjunction/actions-bizapps-accounting@6.1.4
  - @memberjunction/actions-bizapps-crm@6.1.4
  - @memberjunction/actions-bizapps-formbuilders@6.1.4
  - @memberjunction/actions-bizapps-lms@6.1.4
  - @memberjunction/actions-bizapps-social@6.1.4
  - @memberjunction/actions-content-autotag@6.1.4
  - @memberjunction/core-actions@6.1.4
  - @memberjunction/actions@6.1.4
  - @memberjunction/action-runtime-host@6.1.4
  - @memberjunction/archiving-action@6.1.4
  - @memberjunction/archiving-engine@6.1.4
  - @memberjunction/auth-providers@6.1.4
  - @memberjunction/codegen-lib@6.1.4
  - @memberjunction/communication-types@6.1.4
  - @memberjunction/entity-communications-base@6.1.4
  - @memberjunction/communication-ms-graph@6.1.4
  - @memberjunction/communication-sendgrid@6.1.4
  - @memberjunction/content-autotagging@6.1.4
  - @memberjunction/doc-utils@6.1.4
  - @memberjunction/encryption@6.1.4
  - @memberjunction/external-data-sources@6.1.4
  - @memberjunction/external-data-source-databricks@6.1.4
  - @memberjunction/external-data-source-mongodb@6.1.4
  - @memberjunction/external-data-source-mysql@6.1.4
  - @memberjunction/external-data-source-oracle@6.1.4
  - @memberjunction/external-data-source-postgres@6.1.4
  - @memberjunction/external-data-source-sqlserver@6.1.4
  - @memberjunction/external-data-source-snowflake@6.1.4
  - @memberjunction/generic-database-provider@6.1.4
  - @memberjunction/integration-actions@6.1.4
  - @memberjunction/integration-engine@6.1.4
  - @memberjunction/core-entities-server@6.1.4
  - @memberjunction/data-context-server@6.1.4
  - @memberjunction/queue@6.1.4
  - @memberjunction/storage@6.1.4
  - @memberjunction/messaging-adapters@6.1.4
  - @memberjunction/react-linter@6.1.4
  - @memberjunction/record-comparison@6.1.4
  - @memberjunction/record-set-processor@6.1.4
  - @memberjunction/scheduling-actions@6.1.4
  - @memberjunction/scheduling-engine-base@6.1.4
  - @memberjunction/scheduling-engine@6.1.4
  - @memberjunction/search-engine@6.1.4
  - @memberjunction/server-extensions-core@6.1.4
  - @memberjunction/task-graph@6.1.4
  - @memberjunction/templates@6.1.4
  - @memberjunction/testing-engine@6.1.4
  - @memberjunction/testing-integration@6.1.4
  - @memberjunction/esignature@6.1.4
  - @memberjunction/geo-core@6.1.4
  - @memberjunction/ai-provider-bundle@6.1.4
  - @memberjunction/esignature-docusign@6.1.4
  - @memberjunction/esignature-dropboxsign@6.1.4
  - @memberjunction/esignature-pandadoc@6.1.4
  - @memberjunction/ai-anthropic@6.1.4
  - @memberjunction/ai-assemblyai@6.1.4
  - @memberjunction/ai-azure@6.1.4
  - @memberjunction/ai-bedrock@6.1.4
  - @memberjunction/ai-betty-bot@6.1.4
  - @memberjunction/ai-blackforestlabs@6.1.4
  - @memberjunction/ai-cerebras@6.1.4
  - @memberjunction/ai-cohere@6.1.4
  - @memberjunction/ai-elevenlabs@6.1.4
  - @memberjunction/ai-fireworks@6.1.4
  - @memberjunction/ai-gemini@6.1.4
  - @memberjunction/ai-groq@6.1.4
  - @memberjunction/ai-heygen@6.1.4
  - @memberjunction/ai-huggingface@6.1.4
  - @memberjunction/ai-inception@6.1.4
  - @memberjunction/ai-inworld@6.1.4
  - @memberjunction/ai-lmstudio@6.1.4
  - @memberjunction/ai-llamacpp@6.1.4
  - @memberjunction/ai-local-embeddings@6.1.4
  - @memberjunction/ai-minimax@6.1.4
  - @memberjunction/ai-mistral@6.1.4
  - @memberjunction/ai-ollama@6.1.4
  - @memberjunction/ai-openai@6.1.4
  - @memberjunction/ai-openrouter@6.1.4
  - @memberjunction/ai-vertex@6.1.4
  - @memberjunction/ai-zhipu@6.1.4
  - @memberjunction/ai-xai@6.1.4
  - @memberjunction/dynamic-packages@6.1.4

## 6.1.3

### Patch Changes

- Updated dependencies [6cddf7c]
- Updated dependencies [747a8f4]
- Updated dependencies [7cdf2cc]
- Updated dependencies [3707f26]
- Updated dependencies [5e937c4]
- Updated dependencies [e9a453e]
  - @memberjunction/codegen-lib@6.1.3
  - @memberjunction/ai-agents@6.1.3
  - @memberjunction/core@6.1.3
  - @memberjunction/generic-database-provider@6.1.3
  - @memberjunction/actions-base@6.1.3
  - @memberjunction/actions@6.1.3
  - @memberjunction/ai-engine-base@6.1.3
  - @memberjunction/task-graph@6.1.3
  - @memberjunction/server@6.1.3
  - @memberjunction/ai-agent-harness@6.1.3
  - @memberjunction/ai-agent-manager@6.1.3
  - @memberjunction/database-designer-core@6.1.3
  - @memberjunction/ai-form-builder@6.1.3
  - @memberjunction/predictive-studio@6.1.3
  - @memberjunction/core-actions@6.1.3
  - @memberjunction/action-runtime-host@6.1.3
  - @memberjunction/messaging-adapters@6.1.3
  - @memberjunction/record-set-processor@6.1.3
  - @memberjunction/scheduling-engine@6.1.3
  - @memberjunction/testing-engine@6.1.3
  - @memberjunction/ai-core-plus@6.1.3
  - @memberjunction/database-designer-actions@6.1.3
  - @memberjunction/tag-engine-base@6.1.3
  - @memberjunction/computer-use-engine@6.1.3
  - @memberjunction/ai-prompts@6.1.3
  - @memberjunction/ai-recommendations-rex@6.1.3
  - @memberjunction/ai-bridge-livekit@6.1.3
  - @memberjunction/ai-bridge-ringcentral@6.1.3
  - @memberjunction/ai-bridge-teams@6.1.3
  - @memberjunction/ai-bridge-twilio@6.1.3
  - @memberjunction/ai-bridge-vonage@6.1.3
  - @memberjunction/ai-bridge-server@6.1.3
  - @memberjunction/remote-browser-selfhost@6.1.3
  - @memberjunction/remote-browser-server@6.1.3
  - @memberjunction/ai-reranker@6.1.3
  - @memberjunction/ai-segmentation@6.1.3
  - @memberjunction/ai-vector-dupe@6.1.3
  - @memberjunction/ai-vectors-memory@6.1.3
  - @memberjunction/ai-vectors-pinecone@6.1.3
  - @memberjunction/ai-vectors-qdrant@6.1.3
  - @memberjunction/ai-vectors-sqlserver@6.1.3
  - @memberjunction/ai-vectors-pgvector@6.1.3
  - @memberjunction/actions-apollo@6.1.3
  - @memberjunction/actions-bizapps-accounting@6.1.3
  - @memberjunction/actions-bizapps-crm@6.1.3
  - @memberjunction/actions-bizapps-formbuilders@6.1.3
  - @memberjunction/actions-bizapps-lms@6.1.3
  - @memberjunction/actions-bizapps-social@6.1.3
  - @memberjunction/actions-content-autotag@6.1.3
  - @memberjunction/archiving-action@6.1.3
  - @memberjunction/archiving-engine@6.1.3
  - @memberjunction/auth-providers@6.1.3
  - @memberjunction/communication-types@6.1.3
  - @memberjunction/entity-communications-base@6.1.3
  - @memberjunction/communication-ms-graph@6.1.3
  - @memberjunction/communication-sendgrid@6.1.3
  - @memberjunction/content-autotagging@6.1.3
  - @memberjunction/doc-utils@6.1.3
  - @memberjunction/encryption@6.1.3
  - @memberjunction/external-data-sources@6.1.3
  - @memberjunction/external-data-source-databricks@6.1.3
  - @memberjunction/external-data-source-mongodb@6.1.3
  - @memberjunction/external-data-source-mysql@6.1.3
  - @memberjunction/external-data-source-oracle@6.1.3
  - @memberjunction/external-data-source-postgres@6.1.3
  - @memberjunction/external-data-source-sqlserver@6.1.3
  - @memberjunction/external-data-source-snowflake@6.1.3
  - @memberjunction/integration-actions@6.1.3
  - @memberjunction/integration-engine@6.1.3
  - @memberjunction/core-entities@6.1.3
  - @memberjunction/core-entities-server@6.1.3
  - @memberjunction/data-context-server@6.1.3
  - @memberjunction/queue@6.1.3
  - @memberjunction/storage@6.1.3
  - @memberjunction/react-linter@6.1.3
  - @memberjunction/record-comparison@6.1.3
  - @memberjunction/scheduling-actions@6.1.3
  - @memberjunction/scheduling-engine-base@6.1.3
  - @memberjunction/search-engine@6.1.3
  - @memberjunction/server-extensions-core@6.1.3
  - @memberjunction/templates@6.1.3
  - @memberjunction/testing-integration@6.1.3
  - @memberjunction/esignature@6.1.3
  - @memberjunction/geo-core@6.1.3
  - @memberjunction/ai-provider-bundle@6.1.3
  - @memberjunction/esignature-docusign@6.1.3
  - @memberjunction/esignature-dropboxsign@6.1.3
  - @memberjunction/esignature-pandadoc@6.1.3
  - @memberjunction/ai-anthropic@6.1.3
  - @memberjunction/ai-assemblyai@6.1.3
  - @memberjunction/ai-azure@6.1.3
  - @memberjunction/ai-bedrock@6.1.3
  - @memberjunction/ai-betty-bot@6.1.3
  - @memberjunction/ai-blackforestlabs@6.1.3
  - @memberjunction/ai-cerebras@6.1.3
  - @memberjunction/ai-cohere@6.1.3
  - @memberjunction/ai-elevenlabs@6.1.3
  - @memberjunction/ai-fireworks@6.1.3
  - @memberjunction/ai-gemini@6.1.3
  - @memberjunction/ai-groq@6.1.3
  - @memberjunction/ai-heygen@6.1.3
  - @memberjunction/ai-huggingface@6.1.3
  - @memberjunction/ai-inception@6.1.3
  - @memberjunction/ai-inworld@6.1.3
  - @memberjunction/ai-lmstudio@6.1.3
  - @memberjunction/ai-llamacpp@6.1.3
  - @memberjunction/ai-local-embeddings@6.1.3
  - @memberjunction/ai-minimax@6.1.3
  - @memberjunction/ai-mistral@6.1.3
  - @memberjunction/ai-ollama@6.1.3
  - @memberjunction/ai-openai@6.1.3
  - @memberjunction/ai-openrouter@6.1.3
  - @memberjunction/ai-vertex@6.1.3
  - @memberjunction/ai-zhipu@6.1.3
  - @memberjunction/ai-xai@6.1.3
  - @memberjunction/dynamic-packages@6.1.3

## 6.1.2

### Patch Changes

- Updated dependencies [e1a8894]
- Updated dependencies [283f83d]
- Updated dependencies [dbc5b7d]
- Updated dependencies [842e28b]
- Updated dependencies [6e2f000]
- Updated dependencies [b9178ed]
  - @memberjunction/core-entities@6.1.2
  - @memberjunction/ai-gemini@6.1.2
  - @memberjunction/ai-agents@6.1.2
  - @memberjunction/remote-browser-server@6.1.2
  - @memberjunction/server@6.1.2
  - @memberjunction/ai-openai@6.1.2
  - @memberjunction/ai-agent-harness@6.1.2
  - @memberjunction/ai-engine-base@6.1.2
  - @memberjunction/ai-core-plus@6.1.2
  - @memberjunction/computer-use-engine@6.1.2
  - @memberjunction/predictive-studio@6.1.2
  - @memberjunction/ai-prompts@6.1.2
  - @memberjunction/ai-anthropic@6.1.2
  - @memberjunction/ai-assemblyai@6.1.2
  - @memberjunction/ai-azure@6.1.2
  - @memberjunction/ai-bedrock@6.1.2
  - @memberjunction/ai-betty-bot@6.1.2
  - @memberjunction/ai-blackforestlabs@6.1.2
  - @memberjunction/ai-cerebras@6.1.2
  - @memberjunction/ai-cohere@6.1.2
  - @memberjunction/ai-elevenlabs@6.1.2
  - @memberjunction/ai-fireworks@6.1.2
  - @memberjunction/ai-groq@6.1.2
  - @memberjunction/ai-heygen@6.1.2
  - @memberjunction/ai-huggingface@6.1.2
  - @memberjunction/ai-inception@6.1.2
  - @memberjunction/ai-inworld@6.1.2
  - @memberjunction/ai-lmstudio@6.1.2
  - @memberjunction/ai-llamacpp@6.1.2
  - @memberjunction/ai-local-embeddings@6.1.2
  - @memberjunction/ai-minimax@6.1.2
  - @memberjunction/ai-mistral@6.1.2
  - @memberjunction/ai-ollama@6.1.2
  - @memberjunction/ai-openrouter@6.1.2
  - @memberjunction/ai-recommendations-rex@6.1.2
  - @memberjunction/ai-vertex@6.1.2
  - @memberjunction/ai-zhipu@6.1.2
  - @memberjunction/ai-xai@6.1.2
  - @memberjunction/ai-bridge-server@6.1.2
  - @memberjunction/ai-reranker@6.1.2
  - @memberjunction/ai-vector-dupe@6.1.2
  - @memberjunction/core-actions@6.1.2
  - @memberjunction/actions@6.1.2
  - @memberjunction/action-runtime-host@6.1.2
  - @memberjunction/codegen-lib@6.1.2
  - @memberjunction/communication-ms-graph@6.1.2
  - @memberjunction/content-autotagging@6.1.2
  - @memberjunction/core-entities-server@6.1.2
  - @memberjunction/queue@6.1.2
  - @memberjunction/messaging-adapters@6.1.2
  - @memberjunction/search-engine@6.1.2
  - @memberjunction/templates@6.1.2
  - @memberjunction/testing-engine@6.1.2
  - @memberjunction/ai-agent-manager@6.1.2
  - @memberjunction/ai-form-builder@6.1.2
  - @memberjunction/ai-segmentation@6.1.2
  - @memberjunction/ai-vectors-pinecone@6.1.2
  - @memberjunction/generic-database-provider@6.1.2
  - @memberjunction/record-set-processor@6.1.2
  - @memberjunction/task-graph@6.1.2
  - @memberjunction/database-designer-actions@6.1.2
  - @memberjunction/database-designer-core@6.1.2
  - @memberjunction/tag-engine-base@6.1.2
  - @memberjunction/ai-bridge-livekit@6.1.2
  - @memberjunction/ai-bridge-ringcentral@6.1.2
  - @memberjunction/ai-bridge-teams@6.1.2
  - @memberjunction/ai-bridge-twilio@6.1.2
  - @memberjunction/ai-bridge-vonage@6.1.2
  - @memberjunction/actions-apollo@6.1.2
  - @memberjunction/actions-base@6.1.2
  - @memberjunction/actions-bizapps-accounting@6.1.2
  - @memberjunction/actions-bizapps-crm@6.1.2
  - @memberjunction/actions-bizapps-formbuilders@6.1.2
  - @memberjunction/actions-bizapps-lms@6.1.2
  - @memberjunction/actions-bizapps-social@6.1.2
  - @memberjunction/actions-content-autotag@6.1.2
  - @memberjunction/archiving-engine@6.1.2
  - @memberjunction/communication-types@6.1.2
  - @memberjunction/entity-communications-base@6.1.2
  - @memberjunction/communication-sendgrid@6.1.2
  - @memberjunction/doc-utils@6.1.2
  - @memberjunction/encryption@6.1.2
  - @memberjunction/external-data-sources@6.1.2
  - @memberjunction/external-data-source-databricks@6.1.2
  - @memberjunction/external-data-source-mongodb@6.1.2
  - @memberjunction/external-data-source-mysql@6.1.2
  - @memberjunction/external-data-source-oracle@6.1.2
  - @memberjunction/external-data-source-postgres@6.1.2
  - @memberjunction/external-data-source-sqlserver@6.1.2
  - @memberjunction/external-data-source-snowflake@6.1.2
  - @memberjunction/integration-actions@6.1.2
  - @memberjunction/integration-engine@6.1.2
  - @memberjunction/storage@6.1.2
  - @memberjunction/react-linter@6.1.2
  - @memberjunction/record-comparison@6.1.2
  - @memberjunction/scheduling-actions@6.1.2
  - @memberjunction/scheduling-engine-base@6.1.2
  - @memberjunction/scheduling-engine@6.1.2
  - @memberjunction/testing-integration@6.1.2
  - @memberjunction/esignature@6.1.2
  - @memberjunction/geo-core@6.1.2
  - @memberjunction/ai-provider-bundle@6.1.2
  - @memberjunction/remote-browser-selfhost@6.1.2
  - @memberjunction/archiving-action@6.1.2
  - @memberjunction/data-context-server@6.1.2
  - @memberjunction/esignature-docusign@6.1.2
  - @memberjunction/esignature-dropboxsign@6.1.2
  - @memberjunction/esignature-pandadoc@6.1.2
  - @memberjunction/ai-vectors-memory@6.1.2
  - @memberjunction/ai-vectors-qdrant@6.1.2
  - @memberjunction/ai-vectors-sqlserver@6.1.2
  - @memberjunction/ai-vectors-pgvector@6.1.2
  - @memberjunction/auth-providers@6.1.2
  - @memberjunction/dynamic-packages@6.1.2
  - @memberjunction/core@6.1.2
  - @memberjunction/server-extensions-core@6.1.2

## 6.1.1

### Patch Changes

- Updated dependencies [fec92e8]
- Updated dependencies [f219477]
  - @memberjunction/codegen-lib@6.1.1
  - @memberjunction/core@6.1.1
  - @memberjunction/server@6.1.1
  - @memberjunction/ai-agent-harness@6.1.1
  - @memberjunction/ai-agent-manager@6.1.1
  - @memberjunction/ai-agents@6.1.1
  - @memberjunction/ai-engine-base@6.1.1
  - @memberjunction/ai-core-plus@6.1.1
  - @memberjunction/database-designer-actions@6.1.1
  - @memberjunction/database-designer-core@6.1.1
  - @memberjunction/ai-form-builder@6.1.1
  - @memberjunction/tag-engine-base@6.1.1
  - @memberjunction/computer-use-engine@6.1.1
  - @memberjunction/predictive-studio@6.1.1
  - @memberjunction/ai-prompts@6.1.1
  - @memberjunction/ai-recommendations-rex@6.1.1
  - @memberjunction/ai-bridge-livekit@6.1.1
  - @memberjunction/ai-bridge-ringcentral@6.1.1
  - @memberjunction/ai-bridge-teams@6.1.1
  - @memberjunction/ai-bridge-twilio@6.1.1
  - @memberjunction/ai-bridge-vonage@6.1.1
  - @memberjunction/ai-bridge-server@6.1.1
  - @memberjunction/remote-browser-selfhost@6.1.1
  - @memberjunction/remote-browser-server@6.1.1
  - @memberjunction/ai-reranker@6.1.1
  - @memberjunction/ai-segmentation@6.1.1
  - @memberjunction/ai-vector-dupe@6.1.1
  - @memberjunction/ai-vectors-memory@6.1.1
  - @memberjunction/ai-vectors-pinecone@6.1.1
  - @memberjunction/ai-vectors-qdrant@6.1.1
  - @memberjunction/ai-vectors-sqlserver@6.1.1
  - @memberjunction/ai-vectors-pgvector@6.1.1
  - @memberjunction/actions-apollo@6.1.1
  - @memberjunction/actions-base@6.1.1
  - @memberjunction/actions-bizapps-accounting@6.1.1
  - @memberjunction/actions-bizapps-crm@6.1.1
  - @memberjunction/actions-bizapps-formbuilders@6.1.1
  - @memberjunction/actions-bizapps-lms@6.1.1
  - @memberjunction/actions-bizapps-social@6.1.1
  - @memberjunction/actions-content-autotag@6.1.1
  - @memberjunction/core-actions@6.1.1
  - @memberjunction/actions@6.1.1
  - @memberjunction/action-runtime-host@6.1.1
  - @memberjunction/archiving-action@6.1.1
  - @memberjunction/archiving-engine@6.1.1
  - @memberjunction/auth-providers@6.1.1
  - @memberjunction/communication-types@6.1.1
  - @memberjunction/entity-communications-base@6.1.1
  - @memberjunction/communication-ms-graph@6.1.1
  - @memberjunction/communication-sendgrid@6.1.1
  - @memberjunction/content-autotagging@6.1.1
  - @memberjunction/doc-utils@6.1.1
  - @memberjunction/encryption@6.1.1
  - @memberjunction/external-data-sources@6.1.1
  - @memberjunction/external-data-source-databricks@6.1.1
  - @memberjunction/external-data-source-mongodb@6.1.1
  - @memberjunction/external-data-source-mysql@6.1.1
  - @memberjunction/external-data-source-oracle@6.1.1
  - @memberjunction/external-data-source-postgres@6.1.1
  - @memberjunction/external-data-source-sqlserver@6.1.1
  - @memberjunction/external-data-source-snowflake@6.1.1
  - @memberjunction/generic-database-provider@6.1.1
  - @memberjunction/integration-actions@6.1.1
  - @memberjunction/integration-engine@6.1.1
  - @memberjunction/core-entities@6.1.1
  - @memberjunction/core-entities-server@6.1.1
  - @memberjunction/data-context-server@6.1.1
  - @memberjunction/queue@6.1.1
  - @memberjunction/storage@6.1.1
  - @memberjunction/messaging-adapters@6.1.1
  - @memberjunction/react-linter@6.1.1
  - @memberjunction/record-comparison@6.1.1
  - @memberjunction/record-set-processor@6.1.1
  - @memberjunction/scheduling-actions@6.1.1
  - @memberjunction/scheduling-engine-base@6.1.1
  - @memberjunction/scheduling-engine@6.1.1
  - @memberjunction/search-engine@6.1.1
  - @memberjunction/server-extensions-core@6.1.1
  - @memberjunction/task-graph@6.1.1
  - @memberjunction/templates@6.1.1
  - @memberjunction/testing-engine@6.1.1
  - @memberjunction/testing-integration@6.1.1
  - @memberjunction/esignature@6.1.1
  - @memberjunction/geo-core@6.1.1
  - @memberjunction/ai-provider-bundle@6.1.1
  - @memberjunction/esignature-docusign@6.1.1
  - @memberjunction/esignature-dropboxsign@6.1.1
  - @memberjunction/esignature-pandadoc@6.1.1
  - @memberjunction/ai-anthropic@6.1.1
  - @memberjunction/ai-assemblyai@6.1.1
  - @memberjunction/ai-azure@6.1.1
  - @memberjunction/ai-bedrock@6.1.1
  - @memberjunction/ai-betty-bot@6.1.1
  - @memberjunction/ai-blackforestlabs@6.1.1
  - @memberjunction/ai-cerebras@6.1.1
  - @memberjunction/ai-cohere@6.1.1
  - @memberjunction/ai-elevenlabs@6.1.1
  - @memberjunction/ai-fireworks@6.1.1
  - @memberjunction/ai-gemini@6.1.1
  - @memberjunction/ai-groq@6.1.1
  - @memberjunction/ai-heygen@6.1.1
  - @memberjunction/ai-huggingface@6.1.1
  - @memberjunction/ai-inception@6.1.1
  - @memberjunction/ai-inworld@6.1.1
  - @memberjunction/ai-lmstudio@6.1.1
  - @memberjunction/ai-llamacpp@6.1.1
  - @memberjunction/ai-local-embeddings@6.1.1
  - @memberjunction/ai-minimax@6.1.1
  - @memberjunction/ai-mistral@6.1.1
  - @memberjunction/ai-ollama@6.1.1
  - @memberjunction/ai-openai@6.1.1
  - @memberjunction/ai-openrouter@6.1.1
  - @memberjunction/ai-vertex@6.1.1
  - @memberjunction/ai-zhipu@6.1.1
  - @memberjunction/ai-xai@6.1.1
  - @memberjunction/dynamic-packages@6.1.1

## 6.1.0

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

- 00a2483: Introduces Identity Claims infrastructure in MemberJunction core for guest record claiming, account linking, and invite verification workflows (#4012).
  - Schema & Entities: Adds `IdentityClaimType` and `IdentityClaim` entities with lifecycle state transitions (`Pending`, `Claimed`, `Expired`, `Revoked`).
  - Pluggable Driver Substrate: Supports custom claim handler implementations via `BaseIdentityClaimDriver` and `@RegisterClass`.
  - Server Engine: `IdentityClaimEngineServer` handles cryptographic claim creation, SHA-256 token hashing at rest, timing-safe token verification, email notifications via MJ Communications framework with HTML escaping, configurable email providers, polymorphic entity resolution, and atomic claim redemption.

- a16f0db: <!-- Bump type is `minor`, not `major`, even though this IS a breaking change. The repo sits
       at an unpublished 6.0.0 (nothing above 5.51.0 is on npm) and 6.0.0 is itself the era open
       that carries the 6.x breaking changes — so this ships *inside* it. Under the fixed group
       and changesets pre-mode, a `major` here resolves to 7.0.0-edge.0 and burns the entire 6.x
       era in one release; verified by running `changeset version`. publish.yml's era gate only
       hard-fails *unsuffixed* versions, so `7.0.0-edge.0` would sail through it. Use `major`
       only once 6.x has actually shipped and you mean to open 7. -->

  **BREAKING (6.x): remove the 36 vendor connectors from `@memberjunction/integration-connectors`.**

  Every one of them was a duplicate — the same class shipped from both this monorepo and the
  [MemberJunction/Integrations](https://github.com/MemberJunction/Integrations) repo, where each connector
  is a self-contained Open App (`@memberjunction/connector-<vendor>`) with its own versioning, changesets,
  metadata, CI gates and seed migrations for SQL Server **and** PostgreSQL. The Integrations copy is the
  one that ships to customers; keeping a second copy here meant fixing everything twice and letting the
  two drift. The Integrations repo is now the single source of truth, and connectors version independently
  of the MJ core release train.

  Removed: Aptify, Blackbaud, ConstantContact, Cvent, DynamicsDataverse, FileFeed, Fonteva, GrowthZone,
  Hivebrite, HubSpot, iMIS, MJToMJ, MagnetMail, Mailchimp, MemberSuite, NeonCRM, NetForum, NetSuite,
  NimbleAMS, Novi, ORCID, OpenWater, PathLMS, PheedLoop, PropFuel, QuickBooks, Rasa, Reach360,
  RelationalDB, Rhythm, SageIntacct, Salesforce, SharePoint, Wicket, WildApricot, YourMembership — plus
  their unit tests, fixtures and the `generate-integration-actions.ts` CLI that existed only to instantiate
  them.

  **What remains** is the three External Data Source connector base classes —
  `BaseExternalDataSourceConnector`, `BaseSqlExternalDataSourceConnector` and
  `BaseDocumentDataSourceConnector`. These are _not_ duplicated: six shipped Open Apps (SQL Server,
  PostgreSQL, MySQL, Oracle, Snowflake, MongoDB) import them from this package rather than carrying their
  own copy, so the package stays — reduced to that shared layer.

  **Migration.** Install the Open App for each connector you use. Its seed migration writes the _same_
  `__mj.Integration` row (same hardcoded ID as the original monorepo seed) with `ClassName` and
  `ImportPath` re-pointed to the connector's npm package, so existing `CompanyIntegration` records keep
  working. Direct imports change from `@memberjunction/integration-connectors` to
  `@memberjunction/connector-<vendor>`. **A deployment that upgrades to 6.x without installing the
  corresponding Open App will have catalog rows pointing at a package that no longer contains those
  classes, and those integrations will fail to resolve.** Applied migrations under `migrations/v5/**` are
  untouched — the re-point happens forward, through each Open App's own migration.

  **The same-ID re-point holds for 16 of the 24 monorepo-seeded integrations, but NOT for seven of them.**
  Comparing every `spCreateIntegration` seed in `migrations/v5/**` against every Open App seed in the
  Integrations repo, these seven do not re-point an existing row and need a manual step before or during a
  6.x upgrade:

  | Integration      | monorepo seed                   | Open App seed                   | what happens on install                                  |
  | ---------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------- |
  | Mailchimp        | `987FA1B5-…` `Mailchimp`        | `D9C7F5B4-…` `mailchimp`        | **install fails** — `UQ_Integration_Name` violation      |
  | Blackbaud        | `2BBF275A-…` `Blackbaud`        | `0159550E-…` `blackbaud`        | **install fails** — same, collation is `CI`              |
  | HubSpot          | `3DD4C246-…` `HubSpot`          | `71EC4CCB-…` `HubSpot`          | **install fails** — same                                 |
  | MagnetMail       | `7F9BD70C-…` `MagnetMail`       | `98A49146-…` `magnetmail`       | **install fails** — same                                 |
  | Wild Apricot     | `4FB2B6BF-…` `Wild Apricot`     | `FE1334F6-…` `Wild Apricot`     | **install fails** — same                                 |
  | Constant Contact | `16B66076-…` `Constant Contact` | `65BB124A-…` `constant-contact` | installs a **second** row; the original silently dangles |
  | File Feed        | `D26F22CE-…` `File Feed`        | _(no seed migration at all)_    | nothing re-points it; the row dangles                    |

  For the five collision cases the Open App migration aborts on `UQ_Integration_Name`, so the connector
  cannot be installed at all until the pre-existing row is renamed or removed; for the last two the install
  succeeds but leaves the original row pointing at the emptied package. Repointing those seven rows —
  either by aligning the Open App seed IDs or by a forward re-point migration — is a prerequisite for the
  6.x cut, not an upgrade footnote.

  Also in this change:
  - `@memberjunction/server-bootstrap` drops its `@memberjunction/integration-connectors` dependency and
    the 35 corresponding entries from its generated class-registration manifest. That dependency existed
    solely to statically pin `@RegisterClass` classes against tree-shaking; the remaining base classes are
    abstract and register nothing, so it no longer served a purpose.
  - `@memberjunction/integration-connectors` drops `jsonwebtoken`, `mssql`, `zod` and
    `@memberjunction/global`, none of which the remaining source imports.
  - `packages/Integration/docs/connector-development.md` and `INTEGRATION_ACTIONS.md` now direct new
    connector work to the Integrations repo, with a table mapping each monorepo convention to its Open App
    equivalent (including the registration-key change from the bare class symbol to the npm package name).

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

- ac96bb6: Empty turbo's global hash, and make every in-repo `mj` invocation resolve.

  `hashOfInternalDependencies` — a hash over every non-gitignored file in the root manifest's
  workspace-dependency closure — is an input to _every_ task hash in the repo. The root
  `package.json` declared three `workspace:*` devDependencies (`cli`,
  `integration-test-suite`, `server-bootstrap-lite`) whose combined closure was 154 of 310
  packages, so editing any file in any of them invalidated all 310, builds and tests alike.
  Task-level `inputs` cannot reach this; it is upstream of them. Removing the three drops a
  one-file edit from 310/310 to 37/310 (`AI/Agents`) and 8/310 (Explorer dashboards).

  Removing them also removes the workspace-root `node_modules/.bin/mj` that a number of things
  quietly resolved through. Every consumer is repaired:
  - The 15 root scripts, plus `check:ui-layers`, `check:standards` and `test:integration`, now
    call `node packages/MJCLI/bin/run.js` directly.
  - `mj.config.cjs`'s `checkModules` used a bare specifier that only worked via the symlink the
    devDependency created. `check-module-loader.ts` _collects_ load failures rather than
    throwing, so this would have silently degraded `mj test` to "Unknown integration check
    bundle". Now an absolute `__dirname`-based path, asserted by `sibling-parity.test.ts`.
  - Seven `prebuild`/`postbuild` hooks across `ng-bootstrap`, `ng-bootstrap-lite`,
    `ng-explorer-core`, `server-bootstrap` and `server-bootstrap-lite` ran bare `mj codegen
manifest` behind `|| echo 'Warning: …'`, so a lost CLI exits 0 and the build proceeds
    against a stale class-registration manifest — a new `@RegisterClass` class never reaches it
    and tree-shaking then drops it from bundled apps. Each now calls the workspace entry point
    by path. Deliberately not a `@memberjunction/cli` devDependency: `ng-explorer-core` has six
    dependents and `ng-bootstrap` two, so a devDep there would take a CLI edit from 6/310 to
    12/310 invalidated packages, and `cli` itself depends on `server-bootstrap-lite`, where it
    would be a build-graph cycle. A path call adds no graph edge.
  - `a2aserver`, `ai-mcp-server` and `mj_codegen_api` ran bare `mj` in a fallback-less
    `prestart`, exiting 127 where no global CLI existed and silently resolving a version-skewed
    one where it did. Each now declares `@memberjunction/cli` — leaf packages only, so
    `hashOfInternalDependencies` stays `""`.
  - `pg-migrations.yml` invoked `npx mj` at four sites. With no root bin `npx` falls through to
    the npm registry, where the package named `mj` is unrelated mongodb-js tooling — in a job
    holding database credentials, in a workflow that does not trigger on `package.json`, so it
    would have stayed silent until the next release-time PG run.

  A new `check-mj-cli-resolution.mjs` gate in the `guards` job permits only the two forms that
  actually resolve, so this cannot regress silently again.

  `@memberjunction/testing-cli` carries a comment-only change to `check-module-loader.ts`
  documenting why MJ's own root config cannot use a bare specifier while an adopter's can.

  ***

  **On the level:** this is `minor` to satisfy `check:changeset`, not because anything touches
  the database. The branch adds no migration and edits no declarative metadata. The only file
  it changes under `metadata/` is `metadata/CLAUDE.md` — an instruction document, part of the
  repo-wide `npx mj` → `pnpm mj` rewrite — and the gate's trigger is `/^metadata\/.+/`, which
  matches any path under that directory including Markdown. The rule's own justification for
  metadata-⇒-minor is that "metadata counts as a migration because it becomes one" via the
  release-time `mj sync push`; a `CLAUDE.md` never becomes one. Under permanent pre mode a
  stray `minor` moves no version, so the cost is meaning rather than digits — hence this note,
  so the next reader does not take it as precedent. Narrowing that pattern to exclude
  Markdown belongs in its own PR against the gate.

### Patch Changes

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- 6bb2e1f: Fix Open App registration and migrations under pnpm (#3677). server-bootstrap now resolves runtime-configured packages (`dynamicPackages.server[]`, `codeGeneration.packages`) from the host application when a bare import cannot — pnpm's strict layout resolves bare specifiers from the importing package, which cannot declare runtime-known names. open-app-engine now declares the skyway packages as optionalDependencies so app migrations resolve them in every topology; a resolved provider's own load/constructor errors are no longer misreported as "provider not found".
- 394d276: Register the external agent harness adapters in the server bootstraps

  Without this, an agent of type `Harness` **silently runs as an ordinary prompt agent** in MJAPI.

  `@memberjunction/ai-agent-harness` was not a dependency of either server bootstrap, so its
  `@RegisterClass` decorators never executed in the server process. `AgentRunner` resolves the agent
  type's `DriverClass` against the `BaseAgent` registry and falls back to plain `BaseAgent` when it
  finds nothing — which does not error. The agent runs, reports success, and has no harness, no
  sandbox and no credentials.

  Adds the dependency to both bootstraps and regenerates the manifests, so `HarnessAgentType`,
  `HarnessAgentBase` and all six adapters are registered where the server actually runs.

- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- d0568e6: Auto-load Open App `serverExtensions` from packages listed in host `dynamicPackages.server[]`. Packages declare them via the `MJ_SERVER_EXTENSIONS` export or `package.json` `memberjunction.serverExtensions`; `serve()` overlays host `mj.config.cjs` `serverExtensions[]` by DriverClass so operators no longer copy Open App extension blocks into the host config.
- 8b78695: Regenerate the class-registration manifests so every one of them is on the chunked format.

  The chunked manifest format (`CLASS_REGISTRATIONS_0`, `CLASS_REGISTRATIONS_1`, …) was introduced to keep
  TypeScript from hitting TS2590 on a single union that had grown too large. Only `server-bootstrap` and
  `server-bootstrap-lite` were regenerated at the time, so the remaining manifests stayed on the old
  single-array shape and the `Build` job's manifest gate has been failing on `next` ever since.

  This regenerates all of them from a fully-built workspace. Alongside the format change the sweep picks up
  registrations that had drifted out: `MJAIUsageTypeEntity` and the `LinearPriceUnitType` /
  `PerImagePriceUnitType` / `TimePerHourPriceUnitType` / `TimePerMinutePriceUnitType` pricing unit types in the
  Angular bootstraps, and `MJEntityPermissionEntityServer` / `MJTenantFilterMiddleware` / `RateLimitMiddleware`
  from `@memberjunction/server` in the server bootstrap.

  Generated output only; no hand edits, no runtime behaviour change.

  One thing worth knowing for anyone regenerating these in future: **the manifest generator is sensitive to
  build state.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the
  `.d.ts` each `exports` entry points at, and it `continue`s past any that is missing. Run `mj codegen manifest`
  against a workspace whose `dist/` folders are absent and the subpaths silently resolve to nothing — the
  package falls through to the whole-package branch and `lazy-feature-config.ts` collapses its twelve
  per-dashboard chunks into one eager import, with no warning. Build the workspace first.

- cdd25c0: Regenerate the class-registration manifests for `AuthorizationCheckServerOperation`.

  #4185 added `AuthorizationCheckServerOperation` in `@memberjunction/core-entities`, decorated `@RegisterClass(BaseRemotableOperation, 'Authorization.Check')`, without regenerating the committed class-registration manifests. Every push to `next` since has failed the Build job's manifest freshness gate. The four bootstrap manifests now import and register the class (one more registration each), which is what `pnpm run mj:manifest` produces. Without the entry, tree-shaking can drop the operation from bundled apps and the remotable `Authorization.Check` operation silently never registers.

- 512bb53: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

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

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction) and a new deterministic integration bundle, **IT89 — Role Privilege Elevation Guard** (`role-elevation`, RE1–RE6), which proves the ClassFactory wiring and both guards against a real provider the way IT88 does for `MJ: Users`.

- Updated dependencies [6dbe524]
- Updated dependencies [394d276]
- Updated dependencies [323df0f]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [10010b2]
- Updated dependencies [f5e91a7]
- Updated dependencies [405c035]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [6fd0a73]
- Updated dependencies [2a14c26]
- Updated dependencies [d735407]
- Updated dependencies [6242df1]
- Updated dependencies [22ec804]
- Updated dependencies [d430fa5]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [099b4d9]
- Updated dependencies [cd520e2]
- Updated dependencies [5ef97ff]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [c49a34a]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [4d33bc5]
- Updated dependencies [f6a4341]
- Updated dependencies [d4a5b4c]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [8206993]
- Updated dependencies [71817db]
- Updated dependencies [2003cd3]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [e63ac04]
- Updated dependencies [b08d696]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [394d276]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [407f2f7]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [bb79505]
- Updated dependencies [d40251e]
- Updated dependencies [653c51d]
- Updated dependencies [52490a7]
- Updated dependencies [a59e52d]
- Updated dependencies [716b930]
- Updated dependencies [fa616d3]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [e2ad3c0]
- Updated dependencies [9fe3019]
- Updated dependencies [24b22c9]
- Updated dependencies [5ecfdb4]
- Updated dependencies [eac9819]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [047a80f]
- Updated dependencies [9699d0e]
- Updated dependencies [887ba9c]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies
- Updated dependencies [29187f8]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [78e2667]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [b832d75]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [102a692]
- Updated dependencies [8d880cc]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [806e7f2]
- Updated dependencies [55d6299]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [8f63b57]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [f2fa6b3]
- Updated dependencies [8c9ed6f]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [516f4fb]
- Updated dependencies [5b30129]
- Updated dependencies [e7b4833]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [9cce262]
- Updated dependencies [e9e9873]
- Updated dependencies [5e987a7]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [e68d90d]
- Updated dependencies [8288711]
- Updated dependencies [b42c125]
- Updated dependencies [f4fedab]
- Updated dependencies [be0bdb2]
- Updated dependencies [c679e8d]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [48ff99f]
- Updated dependencies [770cfca]
- Updated dependencies [ee85060]
- Updated dependencies [79afbff]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [7857d8e]
- Updated dependencies [68b9cf0]
- Updated dependencies [d0eab88]
- Updated dependencies [d29d6b9]
- Updated dependencies [e3a1425]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [d0568e6]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [3b6be0b]
- Updated dependencies [1fdd5d0]
- Updated dependencies [aa4fbe9]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [be99b35]
- Updated dependencies [048c5ce]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [394d276]
- Updated dependencies [63bc733]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [92f2ac9]
- Updated dependencies [ebbc4e7]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [6b971ab]
- Updated dependencies [9cbe17f]
- Updated dependencies [80fcb61]
- Updated dependencies [0aa2b91]
- Updated dependencies [9fc0e2d]
- Updated dependencies [c3557f8]
- Updated dependencies [97cbf5f]
- Updated dependencies [74e161d]
- Updated dependencies [b46330e]
- Updated dependencies [92af88b]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0d1f748]
- Updated dependencies [6a06c80]
- Updated dependencies [e1ebab9]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [a04d5c9]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [6d130a5]
- Updated dependencies [3014248]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [64915b9]
- Updated dependencies [de343b5]
- Updated dependencies [2741d46]
- Updated dependencies [ac7a79a]
- Updated dependencies [5fc861f]
- Updated dependencies [a09bfb5]
- Updated dependencies [c11f8c6]
- Updated dependencies [88d751d]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [b6416f4]
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [bae672c]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [faac5b5]
- Updated dependencies [5c1d762]
- Updated dependencies [19ca0b4]
- Updated dependencies [a1a8989]
- Updated dependencies [bc45ded]
- Updated dependencies [28cd302]
- Updated dependencies [29c3dc8]
- Updated dependencies [e76b195]
- Updated dependencies [b00a985]
- Updated dependencies [d31cba4]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [cc474d5]
- Updated dependencies [2c8fbc7]
- Updated dependencies [ca3657d]
- Updated dependencies [2262b40]
- Updated dependencies [82a8585]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [6d4182d]
- Updated dependencies [4f20e10]
- Updated dependencies [d8adda1]
- Updated dependencies [d0eab88]
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [ae2baef]
- Updated dependencies [394d276]
- Updated dependencies [ec71199]
- Updated dependencies [1f66f31]
- Updated dependencies [4b1257f]
- Updated dependencies [c4e98ce]
- Updated dependencies [ca4feb4]
- Updated dependencies [6cd337d]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions-bizapps-accounting@6.1.0
  - @memberjunction/actions@6.1.0
  - @memberjunction/integration-engine@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/scheduling-engine@6.1.0
  - @memberjunction/scheduling-engine-base@6.1.0
  - @memberjunction/ai-engine-base@6.1.0
  - @memberjunction/server@6.1.0
  - @memberjunction/codegen-lib@6.1.0
  - @memberjunction/actions-apollo@6.1.0
  - @memberjunction/storage@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/actions-bizapps-social@6.1.0
  - @memberjunction/ai-cerebras@6.1.0
  - @memberjunction/content-autotagging@6.1.0
  - @memberjunction/core-entities-server@6.1.0
  - @memberjunction/communication-types@6.1.0
  - @memberjunction/communication-ms-graph@6.1.0
  - @memberjunction/search-engine@6.1.0
  - @memberjunction/ai-azure@6.1.0
  - @memberjunction/ai-groq@6.1.0
  - @memberjunction/ai-minimax@6.1.0
  - @memberjunction/ai-mistral@6.1.0
  - @memberjunction/ai-ollama@6.1.0
  - @memberjunction/ai-openrouter@6.1.0
  - @memberjunction/ai-zhipu@6.1.0
  - @memberjunction/ai-openai@6.1.0
  - @memberjunction/core-actions@6.1.0
  - @memberjunction/external-data-source-databricks@6.1.0
  - @memberjunction/task-graph@6.1.0
  - @memberjunction/ai-prompts@6.1.0
  - @memberjunction/testing-engine@6.1.0
  - @memberjunction/react-linter@6.1.0
  - @memberjunction/dynamic-packages@6.1.0
  - @memberjunction/testing-integration@6.1.0
  - @memberjunction/ai-elevenlabs@6.1.0
  - @memberjunction/ai-assemblyai@6.1.0
  - @memberjunction/ai-gemini@6.1.0
  - @memberjunction/ai-inworld@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/ai-agent-harness@6.1.0
  - @memberjunction/geo-core@6.1.0
  - @memberjunction/auth-providers@6.1.0
  - @memberjunction/messaging-adapters@6.1.0
  - @memberjunction/ai-xai@6.1.0
  - @memberjunction/ai-huggingface@6.1.0
  - @memberjunction/ai-anthropic@6.1.0
  - @memberjunction/ai-lmstudio@6.1.0
  - @memberjunction/ai-inception@6.1.0
  - @memberjunction/actions-bizapps-formbuilders@6.1.0
  - @memberjunction/doc-utils@6.1.0
  - @memberjunction/ai-betty-bot@6.1.0
  - @memberjunction/ai-heygen@6.1.0
  - @memberjunction/ai-recommendations-rex@6.1.0
  - @memberjunction/server-extensions-core@6.1.0
  - @memberjunction/ai-vector-dupe@6.1.0
  - @memberjunction/archiving-engine@6.1.0
  - @memberjunction/record-set-processor@6.1.0
  - @memberjunction/predictive-studio@6.1.0
  - @memberjunction/queue@6.1.0
  - @memberjunction/actions-bizapps-lms@6.1.0
  - @memberjunction/communication-sendgrid@6.1.0
  - @memberjunction/ai-blackforestlabs@6.1.0
  - @memberjunction/remote-browser-server@6.1.0
  - @memberjunction/ai-agent-manager@6.1.0
  - @memberjunction/ai-vectors-memory@6.1.0
  - @memberjunction/scheduling-actions@6.1.0
  - @memberjunction/ai-vectors-pinecone@6.1.0
  - @memberjunction/actions-content-autotag@6.1.0
  - @memberjunction/database-designer-actions@6.1.0
  - @memberjunction/ai-form-builder@6.1.0
  - @memberjunction/computer-use-engine@6.1.0
  - @memberjunction/actions-bizapps-crm@6.1.0
  - @memberjunction/action-runtime-host@6.1.0
  - @memberjunction/archiving-action@6.1.0
  - @memberjunction/integration-actions@6.1.0
  - @memberjunction/database-designer-core@6.1.0
  - @memberjunction/ai-reranker@6.1.0
  - @memberjunction/ai-segmentation@6.1.0
  - @memberjunction/templates@6.1.0
  - @memberjunction/tag-engine-base@6.1.0
  - @memberjunction/ai-bedrock@6.1.0
  - @memberjunction/ai-cohere@6.1.0
  - @memberjunction/ai-fireworks@6.1.0
  - @memberjunction/ai-llamacpp@6.1.0
  - @memberjunction/ai-local-embeddings@6.1.0
  - @memberjunction/ai-vertex@6.1.0
  - @memberjunction/ai-bridge-livekit@6.1.0
  - @memberjunction/ai-bridge-ringcentral@6.1.0
  - @memberjunction/ai-bridge-teams@6.1.0
  - @memberjunction/ai-bridge-twilio@6.1.0
  - @memberjunction/ai-bridge-vonage@6.1.0
  - @memberjunction/ai-bridge-server@6.1.0
  - @memberjunction/remote-browser-selfhost@6.1.0
  - @memberjunction/ai-vectors-qdrant@6.1.0
  - @memberjunction/ai-vectors-sqlserver@6.1.0
  - @memberjunction/ai-vectors-pgvector@6.1.0
  - @memberjunction/entity-communications-base@6.1.0
  - @memberjunction/encryption@6.1.0
  - @memberjunction/external-data-sources@6.1.0
  - @memberjunction/external-data-source-mongodb@6.1.0
  - @memberjunction/external-data-source-mysql@6.1.0
  - @memberjunction/external-data-source-oracle@6.1.0
  - @memberjunction/external-data-source-postgres@6.1.0
  - @memberjunction/external-data-source-sqlserver@6.1.0
  - @memberjunction/external-data-source-snowflake@6.1.0
  - @memberjunction/data-context-server@6.1.0
  - @memberjunction/record-comparison@6.1.0
  - @memberjunction/esignature@6.1.0
  - @memberjunction/esignature-docusign@6.1.0
  - @memberjunction/esignature-dropboxsign@6.1.0
  - @memberjunction/esignature-pandadoc@6.1.0
  - @memberjunction/ai-provider-bundle@6.1.0

## 6.1.0-edge.7

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [099b4d9]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [8f63b57]
- Updated dependencies [5e987a7]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-engine-base@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/server@6.1.0-edge.7
  - @memberjunction/codegen-lib@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/core-entities-server@6.1.0-edge.7
  - @memberjunction/testing-integration@6.1.0-edge.7
  - @memberjunction/storage@6.1.0-edge.7
  - @memberjunction/content-autotagging@6.1.0-edge.7
  - @memberjunction/search-engine@6.1.0-edge.7
  - @memberjunction/ai-anthropic@6.1.0-edge.7
  - @memberjunction/ai-openai@6.1.0-edge.7
  - @memberjunction/ai-gemini@6.1.0-edge.7
  - @memberjunction/ai-cerebras@6.1.0-edge.7
  - @memberjunction/ai-groq@6.1.0-edge.7
  - @memberjunction/ai-lmstudio@6.1.0-edge.7
  - @memberjunction/ai-inception@6.1.0-edge.7
  - @memberjunction/testing-engine@6.1.0-edge.7
  - @memberjunction/ai-prompts@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/server-extensions-core@6.1.0-edge.7
  - @memberjunction/messaging-adapters@6.1.0-edge.7
  - @memberjunction/ai-agent-harness@6.1.0-edge.7
  - @memberjunction/ai-agent-manager@6.1.0-edge.7
  - @memberjunction/database-designer-actions@6.1.0-edge.7
  - @memberjunction/database-designer-core@6.1.0-edge.7
  - @memberjunction/ai-form-builder@6.1.0-edge.7
  - @memberjunction/tag-engine-base@6.1.0-edge.7
  - @memberjunction/computer-use-engine@6.1.0-edge.7
  - @memberjunction/predictive-studio@6.1.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.7
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.7
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.7
  - @memberjunction/ai-bridge-teams@6.1.0-edge.7
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.7
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.7
  - @memberjunction/ai-bridge-server@6.1.0-edge.7
  - @memberjunction/remote-browser-server@6.1.0-edge.7
  - @memberjunction/ai-reranker@6.1.0-edge.7
  - @memberjunction/ai-segmentation@6.1.0-edge.7
  - @memberjunction/ai-vector-dupe@6.1.0-edge.7
  - @memberjunction/actions-apollo@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.7
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.7
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.7
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.7
  - @memberjunction/actions-bizapps-social@6.1.0-edge.7
  - @memberjunction/actions-content-autotag@6.1.0-edge.7
  - @memberjunction/core-actions@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/action-runtime-host@6.1.0-edge.7
  - @memberjunction/archiving-engine@6.1.0-edge.7
  - @memberjunction/communication-types@6.1.0-edge.7
  - @memberjunction/entity-communications-base@6.1.0-edge.7
  - @memberjunction/communication-ms-graph@6.1.0-edge.7
  - @memberjunction/communication-sendgrid@6.1.0-edge.7
  - @memberjunction/doc-utils@6.1.0-edge.7
  - @memberjunction/encryption@6.1.0-edge.7
  - @memberjunction/external-data-sources@6.1.0-edge.7
  - @memberjunction/external-data-source-databricks@6.1.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.7
  - @memberjunction/external-data-source-mysql@6.1.0-edge.7
  - @memberjunction/external-data-source-oracle@6.1.0-edge.7
  - @memberjunction/external-data-source-postgres@6.1.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.7
  - @memberjunction/integration-actions@6.1.0-edge.7
  - @memberjunction/integration-engine@6.1.0-edge.7
  - @memberjunction/queue@6.1.0-edge.7
  - @memberjunction/react-linter@6.1.0-edge.7
  - @memberjunction/record-comparison@6.1.0-edge.7
  - @memberjunction/record-set-processor@6.1.0-edge.7
  - @memberjunction/scheduling-actions@6.1.0-edge.7
  - @memberjunction/scheduling-engine-base@6.1.0-edge.7
  - @memberjunction/scheduling-engine@6.1.0-edge.7
  - @memberjunction/task-graph@6.1.0-edge.7
  - @memberjunction/templates@6.1.0-edge.7
  - @memberjunction/esignature@6.1.0-edge.7
  - @memberjunction/geo-core@6.1.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.7
  - @memberjunction/ai-assemblyai@6.1.0-edge.7
  - @memberjunction/ai-azure@6.1.0-edge.7
  - @memberjunction/ai-bedrock@6.1.0-edge.7
  - @memberjunction/ai-betty-bot@6.1.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.7
  - @memberjunction/ai-cohere@6.1.0-edge.7
  - @memberjunction/ai-elevenlabs@6.1.0-edge.7
  - @memberjunction/ai-fireworks@6.1.0-edge.7
  - @memberjunction/ai-heygen@6.1.0-edge.7
  - @memberjunction/ai-huggingface@6.1.0-edge.7
  - @memberjunction/ai-inworld@6.1.0-edge.7
  - @memberjunction/ai-llamacpp@6.1.0-edge.7
  - @memberjunction/ai-local-embeddings@6.1.0-edge.7
  - @memberjunction/ai-minimax@6.1.0-edge.7
  - @memberjunction/ai-mistral@6.1.0-edge.7
  - @memberjunction/ai-ollama@6.1.0-edge.7
  - @memberjunction/ai-openrouter@6.1.0-edge.7
  - @memberjunction/ai-vertex@6.1.0-edge.7
  - @memberjunction/ai-zhipu@6.1.0-edge.7
  - @memberjunction/ai-xai@6.1.0-edge.7
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.7
  - @memberjunction/ai-vectors-memory@6.1.0-edge.7
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.7
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.7
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.7
  - @memberjunction/archiving-action@6.1.0-edge.7
  - @memberjunction/auth-providers@6.1.0-edge.7
  - @memberjunction/data-context-server@6.1.0-edge.7
  - @memberjunction/ai-provider-bundle@6.1.0-edge.7
  - @memberjunction/esignature-docusign@6.1.0-edge.7
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.7
  - @memberjunction/esignature-pandadoc@6.1.0-edge.7
  - @memberjunction/dynamic-packages@6.1.0-edge.7

## 6.1.0-edge.6

### Minor Changes

- ac96bb6: Empty turbo's global hash, and make every in-repo `mj` invocation resolve.

  `hashOfInternalDependencies` — a hash over every non-gitignored file in the root manifest's
  workspace-dependency closure — is an input to _every_ task hash in the repo. The root
  `package.json` declared three `workspace:*` devDependencies (`cli`,
  `integration-test-suite`, `server-bootstrap-lite`) whose combined closure was 154 of 310
  packages, so editing any file in any of them invalidated all 310, builds and tests alike.
  Task-level `inputs` cannot reach this; it is upstream of them. Removing the three drops a
  one-file edit from 310/310 to 37/310 (`AI/Agents`) and 8/310 (Explorer dashboards).

  Removing them also removes the workspace-root `node_modules/.bin/mj` that a number of things
  quietly resolved through. Every consumer is repaired:
  - The 15 root scripts, plus `check:ui-layers`, `check:standards` and `test:integration`, now
    call `node packages/MJCLI/bin/run.js` directly.
  - `mj.config.cjs`'s `checkModules` used a bare specifier that only worked via the symlink the
    devDependency created. `check-module-loader.ts` _collects_ load failures rather than
    throwing, so this would have silently degraded `mj test` to "Unknown integration check
    bundle". Now an absolute `__dirname`-based path, asserted by `sibling-parity.test.ts`.
  - Seven `prebuild`/`postbuild` hooks across `ng-bootstrap`, `ng-bootstrap-lite`,
    `ng-explorer-core`, `server-bootstrap` and `server-bootstrap-lite` ran bare `mj codegen
manifest` behind `|| echo 'Warning: …'`, so a lost CLI exits 0 and the build proceeds
    against a stale class-registration manifest — a new `@RegisterClass` class never reaches it
    and tree-shaking then drops it from bundled apps. Each now calls the workspace entry point
    by path. Deliberately not a `@memberjunction/cli` devDependency: `ng-explorer-core` has six
    dependents and `ng-bootstrap` two, so a devDep there would take a CLI edit from 6/310 to
    12/310 invalidated packages, and `cli` itself depends on `server-bootstrap-lite`, where it
    would be a build-graph cycle. A path call adds no graph edge.
  - `a2aserver`, `ai-mcp-server` and `mj_codegen_api` ran bare `mj` in a fallback-less
    `prestart`, exiting 127 where no global CLI existed and silently resolving a version-skewed
    one where it did. Each now declares `@memberjunction/cli` — leaf packages only, so
    `hashOfInternalDependencies` stays `""`.
  - `pg-migrations.yml` invoked `npx mj` at four sites. With no root bin `npx` falls through to
    the npm registry, where the package named `mj` is unrelated mongodb-js tooling — in a job
    holding database credentials, in a workflow that does not trigger on `package.json`, so it
    would have stayed silent until the next release-time PG run.

  A new `check-mj-cli-resolution.mjs` gate in the `guards` job permits only the two forms that
  actually resolve, so this cannot regress silently again.

  `@memberjunction/testing-cli` carries a comment-only change to `check-module-loader.ts`
  documenting why MJ's own root config cannot use a bare specifier while an adopter's can.

  ***

  **On the level:** this is `minor` to satisfy `check:changeset`, not because anything touches
  the database. The branch adds no migration and edits no declarative metadata. The only file
  it changes under `metadata/` is `metadata/CLAUDE.md` — an instruction document, part of the
  repo-wide `npx mj` → `pnpm mj` rewrite — and the gate's trigger is `/^metadata\/.+/`, which
  matches any path under that directory including Markdown. The rule's own justification for
  metadata-⇒-minor is that "metadata counts as a migration because it becomes one" via the
  release-time `mj sync push`; a `CLAUDE.md` never becomes one. Under permanent pre mode a
  stray `minor` moves no version, so the cost is meaning rather than digits — hence this note,
  so the next reader does not take it as precedent. Narrowing that pattern to exclude
  Markdown belongs in its own PR against the gate.

### Patch Changes

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- cdd25c0: Regenerate the class-registration manifests for `AuthorizationCheckServerOperation`.

  #4185 added `AuthorizationCheckServerOperation` in `@memberjunction/core-entities`, decorated `@RegisterClass(BaseRemotableOperation, 'Authorization.Check')`, without regenerating the committed class-registration manifests. Every push to `next` since has failed the Build job's manifest freshness gate. The four bootstrap manifests now import and register the class (one more registration each), which is what `pnpm run mj:manifest` produces. Without the entry, tree-shaking can drop the operation from bundled apps and the remotable `Authorization.Check` operation silently never registers.

- 512bb53: Security: close the role-elevation path on `MJ: Roles` and `MJ: User Roles` (issue #4282).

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

  New unit coverage in MJCoreEntitiesServer (41 tests across both guards, including the pre-fix reproduction) and a new deterministic integration bundle, **IT89 — Role Privilege Elevation Guard** (`role-elevation`, RE1–RE6), which proves the ClassFactory wiring and both guards against a real provider the way IT88 does for `MJ: Users`.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [2a14c26]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [4d33bc5]
- Updated dependencies [f6a4341]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [b832d75]
- Updated dependencies [8d880cc]
- Updated dependencies [806e7f2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [c679e8d]
- Updated dependencies [a723521]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [770cfca]
- Updated dependencies [ee85060]
- Updated dependencies [9f73528]
- Updated dependencies [d0eab88]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [80fcb61]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai-agents@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ai-cerebras@6.1.0-edge.6
  - @memberjunction/codegen-lib@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/server@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/communication-types@6.1.0-edge.6
  - @memberjunction/communication-ms-graph@6.1.0-edge.6
  - @memberjunction/dynamic-packages@6.1.0-edge.6
  - @memberjunction/testing-integration@6.1.0-edge.6
  - @memberjunction/geo-core@6.1.0-edge.6
  - @memberjunction/auth-providers@6.1.0-edge.6
  - @memberjunction/core-actions@6.1.0-edge.6
  - @memberjunction/actions-apollo@6.1.0-edge.6
  - @memberjunction/ai-vector-dupe@6.1.0-edge.6
  - @memberjunction/archiving-engine@6.1.0-edge.6
  - @memberjunction/integration-engine@6.1.0-edge.6
  - @memberjunction/record-set-processor@6.1.0-edge.6
  - @memberjunction/content-autotagging@6.1.0-edge.6
  - @memberjunction/predictive-studio@6.1.0-edge.6
  - @memberjunction/search-engine@6.1.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.6
  - @memberjunction/core-entities-server@6.1.0-edge.6
  - @memberjunction/ai-vectors-memory@6.1.0-edge.6
  - @memberjunction/ai-agent-harness@6.1.0-edge.6
  - @memberjunction/ai-agent-manager@6.1.0-edge.6
  - @memberjunction/ai-engine-base@6.1.0-edge.6
  - @memberjunction/database-designer-core@6.1.0-edge.6
  - @memberjunction/ai-form-builder@6.1.0-edge.6
  - @memberjunction/computer-use-engine@6.1.0-edge.6
  - @memberjunction/ai-prompts@6.1.0-edge.6
  - @memberjunction/ai-reranker@6.1.0-edge.6
  - @memberjunction/ai-segmentation@6.1.0-edge.6
  - @memberjunction/action-runtime-host@6.1.0-edge.6
  - @memberjunction/messaging-adapters@6.1.0-edge.6
  - @memberjunction/scheduling-engine@6.1.0-edge.6
  - @memberjunction/task-graph@6.1.0-edge.6
  - @memberjunction/templates@6.1.0-edge.6
  - @memberjunction/testing-engine@6.1.0-edge.6
  - @memberjunction/ai-anthropic@6.1.0-edge.6
  - @memberjunction/ai-assemblyai@6.1.0-edge.6
  - @memberjunction/ai-azure@6.1.0-edge.6
  - @memberjunction/ai-bedrock@6.1.0-edge.6
  - @memberjunction/ai-betty-bot@6.1.0-edge.6
  - @memberjunction/ai-cohere@6.1.0-edge.6
  - @memberjunction/ai-elevenlabs@6.1.0-edge.6
  - @memberjunction/ai-fireworks@6.1.0-edge.6
  - @memberjunction/ai-gemini@6.1.0-edge.6
  - @memberjunction/ai-groq@6.1.0-edge.6
  - @memberjunction/ai-heygen@6.1.0-edge.6
  - @memberjunction/ai-huggingface@6.1.0-edge.6
  - @memberjunction/ai-inception@6.1.0-edge.6
  - @memberjunction/ai-inworld@6.1.0-edge.6
  - @memberjunction/ai-lmstudio@6.1.0-edge.6
  - @memberjunction/ai-llamacpp@6.1.0-edge.6
  - @memberjunction/ai-local-embeddings@6.1.0-edge.6
  - @memberjunction/ai-minimax@6.1.0-edge.6
  - @memberjunction/ai-mistral@6.1.0-edge.6
  - @memberjunction/ai-ollama@6.1.0-edge.6
  - @memberjunction/ai-openai@6.1.0-edge.6
  - @memberjunction/ai-openrouter@6.1.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.6
  - @memberjunction/ai-vertex@6.1.0-edge.6
  - @memberjunction/ai-zhipu@6.1.0-edge.6
  - @memberjunction/ai-xai@6.1.0-edge.6
  - @memberjunction/ai-bridge-server@6.1.0-edge.6
  - @memberjunction/remote-browser-server@6.1.0-edge.6
  - @memberjunction/queue@6.1.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.6
  - @memberjunction/database-designer-actions@6.1.0-edge.6
  - @memberjunction/tag-engine-base@6.1.0-edge.6
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.6
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.6
  - @memberjunction/ai-bridge-teams@6.1.0-edge.6
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.6
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.6
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.6
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.6
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.6
  - @memberjunction/actions-bizapps-social@6.1.0-edge.6
  - @memberjunction/actions-content-autotag@6.1.0-edge.6
  - @memberjunction/entity-communications-base@6.1.0-edge.6
  - @memberjunction/communication-sendgrid@6.1.0-edge.6
  - @memberjunction/doc-utils@6.1.0-edge.6
  - @memberjunction/encryption@6.1.0-edge.6
  - @memberjunction/external-data-sources@6.1.0-edge.6
  - @memberjunction/external-data-source-databricks@6.1.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.6
  - @memberjunction/external-data-source-mysql@6.1.0-edge.6
  - @memberjunction/external-data-source-oracle@6.1.0-edge.6
  - @memberjunction/external-data-source-postgres@6.1.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.6
  - @memberjunction/integration-actions@6.1.0-edge.6
  - @memberjunction/storage@6.1.0-edge.6
  - @memberjunction/react-linter@6.1.0-edge.6
  - @memberjunction/record-comparison@6.1.0-edge.6
  - @memberjunction/scheduling-actions@6.1.0-edge.6
  - @memberjunction/scheduling-engine-base@6.1.0-edge.6
  - @memberjunction/esignature@6.1.0-edge.6
  - @memberjunction/ai-provider-bundle@6.1.0-edge.6
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.6
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.6
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.6
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.6
  - @memberjunction/archiving-action@6.1.0-edge.6
  - @memberjunction/data-context-server@6.1.0-edge.6
  - @memberjunction/server-extensions-core@6.1.0-edge.6
  - @memberjunction/esignature-docusign@6.1.0-edge.6
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.6
  - @memberjunction/esignature-pandadoc@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- d0568e6: Auto-load Open App `serverExtensions` from packages listed in host `dynamicPackages.server[]`. Packages declare them via the `MJ_SERVER_EXTENSIONS` export or `package.json` `memberjunction.serverExtensions`; `serve()` overlays host `mj.config.cjs` `serverExtensions[]` by DriverClass so operators no longer copy Open App extension blocks into the host config.
- 8b78695: Regenerate the class-registration manifests so every one of them is on the chunked format.

  The chunked manifest format (`CLASS_REGISTRATIONS_0`, `CLASS_REGISTRATIONS_1`, …) was introduced to keep
  TypeScript from hitting TS2590 on a single union that had grown too large. Only `server-bootstrap` and
  `server-bootstrap-lite` were regenerated at the time, so the remaining manifests stayed on the old
  single-array shape and the `Build` job's manifest gate has been failing on `next` ever since.

  This regenerates all of them from a fully-built workspace. Alongside the format change the sweep picks up
  registrations that had drifted out: `MJAIUsageTypeEntity` and the `LinearPriceUnitType` /
  `PerImagePriceUnitType` / `TimePerHourPriceUnitType` / `TimePerMinutePriceUnitType` pricing unit types in the
  Angular bootstraps, and `MJEntityPermissionEntityServer` / `MJTenantFilterMiddleware` / `RateLimitMiddleware`
  from `@memberjunction/server` in the server bootstrap.

  Generated output only; no hand edits, no runtime behaviour change.

  One thing worth knowing for anyone regenerating these in future: **the manifest generator is sensitive to
  build state.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the
  `.d.ts` each `exports` entry points at, and it `continue`s past any that is missing. Run `mj codegen manifest`
  against a workspace whose `dist/` folders are absent and the subpaths silently resolve to nothing — the
  package falls through to the whole-package branch and `lazy-feature-config.ts` collapses its twelve
  per-dashboard chunks into one eager import, with no warning. Build the workspace first.

- Updated dependencies [6dbe524]
- Updated dependencies [323df0f]
- Updated dependencies [b1b24d7]
- Updated dependencies [10010b2]
- Updated dependencies [405c035]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [6fd0a73]
- Updated dependencies [d735407]
- Updated dependencies [22ec804]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [e63ac04]
- Updated dependencies [1940a4d]
- Updated dependencies [653c51d]
- Updated dependencies [716b930]
- Updated dependencies [fa616d3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [9fe3019]
- Updated dependencies [eac9819]
- Updated dependencies [047a80f]
- Updated dependencies [887ba9c]
- Updated dependencies
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [b42c125]
- Updated dependencies [5f33ca8]
- Updated dependencies [79afbff]
- Updated dependencies [e3a1425]
- Updated dependencies [d0568e6]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [be99b35]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [9cbe17f]
- Updated dependencies [c3557f8]
- Updated dependencies [92af88b]
- Updated dependencies [0d1f748]
- Updated dependencies [6a06c80]
- Updated dependencies [e1ebab9]
- Updated dependencies [3014248]
- Updated dependencies [64915b9]
- Updated dependencies [5fc861f]
- Updated dependencies [88d751d]
- Updated dependencies [d7feeae]
- Updated dependencies [5c1d762]
- Updated dependencies [28cd302]
- Updated dependencies [29c3dc8]
- Updated dependencies [905820a]
- Updated dependencies [cc474d5]
- Updated dependencies [2c8fbc7]
- Updated dependencies [6d4182d]
- Updated dependencies [4f20e10]
- Updated dependencies [1f66f31]
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.5
  - @memberjunction/integration-engine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/actions-apollo@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-agents@6.1.0-edge.5
  - @memberjunction/actions-bizapps-social@6.1.0-edge.5
  - @memberjunction/codegen-lib@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/server@6.1.0-edge.5
  - @memberjunction/ai-engine-base@6.1.0-edge.5
  - @memberjunction/core-entities-server@6.1.0-edge.5
  - @memberjunction/ai-groq@6.1.0-edge.5
  - @memberjunction/ai-openai@6.1.0-edge.5
  - @memberjunction/core-actions@6.1.0-edge.5
  - @memberjunction/ai-prompts@6.1.0-edge.5
  - @memberjunction/ai-elevenlabs@6.1.0-edge.5
  - @memberjunction/messaging-adapters@6.1.0-edge.5
  - @memberjunction/server-extensions-core@6.1.0-edge.5
  - @memberjunction/storage@6.1.0-edge.5
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.5
  - @memberjunction/communication-sendgrid@6.1.0-edge.5
  - @memberjunction/remote-browser-server@6.1.0-edge.5
  - @memberjunction/search-engine@6.1.0-edge.5
  - @memberjunction/integration-actions@6.1.0-edge.5
  - @memberjunction/scheduling-engine@6.1.0-edge.5
  - @memberjunction/ai-agent-harness@6.1.0-edge.5
  - @memberjunction/computer-use-engine@6.1.0-edge.5
  - @memberjunction/predictive-studio@6.1.0-edge.5
  - @memberjunction/ai-anthropic@6.1.0-edge.5
  - @memberjunction/ai-assemblyai@6.1.0-edge.5
  - @memberjunction/ai-azure@6.1.0-edge.5
  - @memberjunction/ai-bedrock@6.1.0-edge.5
  - @memberjunction/ai-betty-bot@6.1.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.5
  - @memberjunction/ai-cerebras@6.1.0-edge.5
  - @memberjunction/ai-cohere@6.1.0-edge.5
  - @memberjunction/ai-fireworks@6.1.0-edge.5
  - @memberjunction/ai-gemini@6.1.0-edge.5
  - @memberjunction/ai-heygen@6.1.0-edge.5
  - @memberjunction/ai-huggingface@6.1.0-edge.5
  - @memberjunction/ai-inception@6.1.0-edge.5
  - @memberjunction/ai-inworld@6.1.0-edge.5
  - @memberjunction/ai-lmstudio@6.1.0-edge.5
  - @memberjunction/ai-llamacpp@6.1.0-edge.5
  - @memberjunction/ai-local-embeddings@6.1.0-edge.5
  - @memberjunction/ai-minimax@6.1.0-edge.5
  - @memberjunction/ai-mistral@6.1.0-edge.5
  - @memberjunction/ai-ollama@6.1.0-edge.5
  - @memberjunction/ai-openrouter@6.1.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.5
  - @memberjunction/ai-vertex@6.1.0-edge.5
  - @memberjunction/ai-zhipu@6.1.0-edge.5
  - @memberjunction/ai-xai@6.1.0-edge.5
  - @memberjunction/ai-bridge-server@6.1.0-edge.5
  - @memberjunction/ai-reranker@6.1.0-edge.5
  - @memberjunction/ai-vector-dupe@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/action-runtime-host@6.1.0-edge.5
  - @memberjunction/communication-ms-graph@6.1.0-edge.5
  - @memberjunction/content-autotagging@6.1.0-edge.5
  - @memberjunction/queue@6.1.0-edge.5
  - @memberjunction/templates@6.1.0-edge.5
  - @memberjunction/testing-engine@6.1.0-edge.5
  - @memberjunction/ai-agent-manager@6.1.0-edge.5
  - @memberjunction/ai-form-builder@6.1.0-edge.5
  - @memberjunction/ai-segmentation@6.1.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.5
  - @memberjunction/record-set-processor@6.1.0-edge.5
  - @memberjunction/task-graph@6.1.0-edge.5
  - @memberjunction/database-designer-actions@6.1.0-edge.5
  - @memberjunction/database-designer-core@6.1.0-edge.5
  - @memberjunction/tag-engine-base@6.1.0-edge.5
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.5
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.5
  - @memberjunction/ai-bridge-teams@6.1.0-edge.5
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.5
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.5
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.5
  - @memberjunction/actions-content-autotag@6.1.0-edge.5
  - @memberjunction/archiving-engine@6.1.0-edge.5
  - @memberjunction/communication-types@6.1.0-edge.5
  - @memberjunction/entity-communications-base@6.1.0-edge.5
  - @memberjunction/doc-utils@6.1.0-edge.5
  - @memberjunction/encryption@6.1.0-edge.5
  - @memberjunction/external-data-sources@6.1.0-edge.5
  - @memberjunction/external-data-source-databricks@6.1.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.5
  - @memberjunction/external-data-source-mysql@6.1.0-edge.5
  - @memberjunction/external-data-source-oracle@6.1.0-edge.5
  - @memberjunction/external-data-source-postgres@6.1.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.5
  - @memberjunction/react-linter@6.1.0-edge.5
  - @memberjunction/record-comparison@6.1.0-edge.5
  - @memberjunction/scheduling-actions@6.1.0-edge.5
  - @memberjunction/scheduling-engine-base@6.1.0-edge.5
  - @memberjunction/testing-integration@6.1.0-edge.5
  - @memberjunction/esignature@6.1.0-edge.5
  - @memberjunction/geo-core@6.1.0-edge.5
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.5
  - @memberjunction/ai-vectors-memory@6.1.0-edge.5
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.5
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.5
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.5
  - @memberjunction/archiving-action@6.1.0-edge.5
  - @memberjunction/auth-providers@6.1.0-edge.5
  - @memberjunction/data-context-server@6.1.0-edge.5
  - @memberjunction/ai-provider-bundle@6.1.0-edge.5
  - @memberjunction/esignature-docusign@6.1.0-edge.5
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.5
  - @memberjunction/esignature-pandadoc@6.1.0-edge.5

## 6.1.0-edge.4

### Minor Changes

- 00a2483: Introduces Identity Claims infrastructure in MemberJunction core for guest record claiming, account linking, and invite verification workflows (#4012).
  - Schema & Entities: Adds `IdentityClaimType` and `IdentityClaim` entities with lifecycle state transitions (`Pending`, `Claimed`, `Expired`, `Revoked`).
  - Pluggable Driver Substrate: Supports custom claim handler implementations via `BaseIdentityClaimDriver` and `@RegisterClass`.
  - Server Engine: `IdentityClaimEngineServer` handles cryptographic claim creation, SHA-256 token hashing at rest, timing-safe token verification, email notifications via MJ Communications framework with HTML escaping, configurable email providers, polymorphic entity resolution, and atomic claim redemption.

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [f5e91a7]
- Updated dependencies [6242df1]
- Updated dependencies [b08d696]
- Updated dependencies [d40251e]
- Updated dependencies [a59e52d]
- Updated dependencies [e2ad3c0]
- Updated dependencies [29187f8]
- Updated dependencies [de6eb14]
- Updated dependencies [78e2667]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [f2fa6b3]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [516f4fb]
- Updated dependencies [e7b4833]
- Updated dependencies [9cce262]
- Updated dependencies [647bd71]
- Updated dependencies [f4fedab]
- Updated dependencies [7857d8e]
- Updated dependencies [d90a3ea]
- Updated dependencies [ebbc4e7]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [6b971ab]
- Updated dependencies [0aa2b91]
- Updated dependencies [74e161d]
- Updated dependencies [0db4f4f]
- Updated dependencies [a04d5c9]
- Updated dependencies [a09bfb5]
- Updated dependencies [bae672c]
- Updated dependencies [faac5b5]
- Updated dependencies [a1a8989]
- Updated dependencies [d31cba4]
- Updated dependencies [d078c54]
- Updated dependencies [ec71199]
- Updated dependencies [c4e98ce]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/codegen-lib@6.1.0-edge.4
  - @memberjunction/integration-engine@6.1.0-edge.4
  - @memberjunction/server@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/geo-core@6.1.0-edge.4
  - @memberjunction/core-actions@6.1.0-edge.4
  - @memberjunction/core-entities-server@6.1.0-edge.4
  - @memberjunction/actions-bizapps-social@6.1.0-edge.4
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.4
  - @memberjunction/actions-apollo@6.1.0-edge.4
  - @memberjunction/content-autotagging@6.1.0-edge.4
  - @memberjunction/doc-utils@6.1.0-edge.4
  - @memberjunction/ai-betty-bot@6.1.0-edge.4
  - @memberjunction/ai-heygen@6.1.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.4
  - @memberjunction/ai-agent-harness@6.1.0-edge.4
  - @memberjunction/ai-agents@6.1.0-edge.4
  - @memberjunction/ai-engine-base@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/computer-use-engine@6.1.0-edge.4
  - @memberjunction/predictive-studio@6.1.0-edge.4
  - @memberjunction/ai-prompts@6.1.0-edge.4
  - @memberjunction/ai-anthropic@6.1.0-edge.4
  - @memberjunction/ai-assemblyai@6.1.0-edge.4
  - @memberjunction/ai-azure@6.1.0-edge.4
  - @memberjunction/ai-bedrock@6.1.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.4
  - @memberjunction/ai-cerebras@6.1.0-edge.4
  - @memberjunction/ai-cohere@6.1.0-edge.4
  - @memberjunction/ai-elevenlabs@6.1.0-edge.4
  - @memberjunction/ai-fireworks@6.1.0-edge.4
  - @memberjunction/ai-gemini@6.1.0-edge.4
  - @memberjunction/ai-groq@6.1.0-edge.4
  - @memberjunction/ai-huggingface@6.1.0-edge.4
  - @memberjunction/ai-inception@6.1.0-edge.4
  - @memberjunction/ai-inworld@6.1.0-edge.4
  - @memberjunction/ai-lmstudio@6.1.0-edge.4
  - @memberjunction/ai-llamacpp@6.1.0-edge.4
  - @memberjunction/ai-local-embeddings@6.1.0-edge.4
  - @memberjunction/ai-minimax@6.1.0-edge.4
  - @memberjunction/ai-mistral@6.1.0-edge.4
  - @memberjunction/ai-ollama@6.1.0-edge.4
  - @memberjunction/ai-openai@6.1.0-edge.4
  - @memberjunction/ai-openrouter@6.1.0-edge.4
  - @memberjunction/ai-vertex@6.1.0-edge.4
  - @memberjunction/ai-zhipu@6.1.0-edge.4
  - @memberjunction/ai-xai@6.1.0-edge.4
  - @memberjunction/ai-bridge-server@6.1.0-edge.4
  - @memberjunction/remote-browser-server@6.1.0-edge.4
  - @memberjunction/ai-reranker@6.1.0-edge.4
  - @memberjunction/ai-vector-dupe@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/action-runtime-host@6.1.0-edge.4
  - @memberjunction/communication-ms-graph@6.1.0-edge.4
  - @memberjunction/queue@6.1.0-edge.4
  - @memberjunction/messaging-adapters@6.1.0-edge.4
  - @memberjunction/search-engine@6.1.0-edge.4
  - @memberjunction/templates@6.1.0-edge.4
  - @memberjunction/testing-engine@6.1.0-edge.4
  - @memberjunction/ai-agent-manager@6.1.0-edge.4
  - @memberjunction/ai-form-builder@6.1.0-edge.4
  - @memberjunction/ai-segmentation@6.1.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.4
  - @memberjunction/record-set-processor@6.1.0-edge.4
  - @memberjunction/task-graph@6.1.0-edge.4
  - @memberjunction/database-designer-actions@6.1.0-edge.4
  - @memberjunction/database-designer-core@6.1.0-edge.4
  - @memberjunction/tag-engine-base@6.1.0-edge.4
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.4
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.4
  - @memberjunction/ai-bridge-teams@6.1.0-edge.4
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.4
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.4
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.4
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.4
  - @memberjunction/actions-content-autotag@6.1.0-edge.4
  - @memberjunction/archiving-engine@6.1.0-edge.4
  - @memberjunction/communication-types@6.1.0-edge.4
  - @memberjunction/entity-communications-base@6.1.0-edge.4
  - @memberjunction/communication-sendgrid@6.1.0-edge.4
  - @memberjunction/encryption@6.1.0-edge.4
  - @memberjunction/external-data-sources@6.1.0-edge.4
  - @memberjunction/external-data-source-databricks@6.1.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.4
  - @memberjunction/external-data-source-mysql@6.1.0-edge.4
  - @memberjunction/external-data-source-oracle@6.1.0-edge.4
  - @memberjunction/external-data-source-postgres@6.1.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.4
  - @memberjunction/integration-actions@6.1.0-edge.4
  - @memberjunction/storage@6.1.0-edge.4
  - @memberjunction/react-linter@6.1.0-edge.4
  - @memberjunction/record-comparison@6.1.0-edge.4
  - @memberjunction/scheduling-actions@6.1.0-edge.4
  - @memberjunction/scheduling-engine-base@6.1.0-edge.4
  - @memberjunction/scheduling-engine@6.1.0-edge.4
  - @memberjunction/testing-integration@6.1.0-edge.4
  - @memberjunction/esignature@6.1.0-edge.4
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.4
  - @memberjunction/ai-vectors-memory@6.1.0-edge.4
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.4
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.4
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.4
  - @memberjunction/archiving-action@6.1.0-edge.4
  - @memberjunction/auth-providers@6.1.0-edge.4
  - @memberjunction/data-context-server@6.1.0-edge.4
  - @memberjunction/server-extensions-core@6.1.0-edge.4
  - @memberjunction/esignature-docusign@6.1.0-edge.4
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.4
  - @memberjunction/esignature-pandadoc@6.1.0-edge.4
  - @memberjunction/ai-provider-bundle@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- be0bdb2: Follow-up hardening for Query & Entity Materialization (#3735). Each item below fails toward doing the
  wrong thing rather than doing nothing, so none of them surface as an error in normal operation.

  **Row-restriction gates read both fence layers.** MJ enforces row restrictions in two AND-composed
  layers — role RLS and API-key row filters — and the mint, drift and runtime Leak-1 gates each re-derived
  a role-only predicate inline. An entity fenced _only_ by an API-key row filter therefore read as
  unrestricted; because the mint gives the materialized entity a NEW EntityID, the key's EntityID-keyed
  binding stops matching it, and the principal is served a full unscoped snapshot of rows it cannot read
  live. All gates now compose both layers, and an unproven layer counts as restricted.

  **Lost provenance is now drift.** Deleting a source query cascade-deletes the `MaterializedResultQuery`
  join row while the snapshot, the minted entity and its read grants all survive — which silently disarmed
  both the RLS re-check and the read-grant re-narrow, leaving the unscoped snapshot serving indefinitely.
  It now revokes read and holds.

  **A zero-row external query no longer destroys the snapshot.** Columns are derived from the returned
  rows, so an empty result built a surrogate-only shadow, dropped the canonical table and renamed that
  shell into its place — every subsequent read failing on a missing column while the refresh reported
  success. An empty result now refuses the rebuild and leaves the existing snapshot serving.

  **The refresher snapshots the statement the read path executes.** Reads resolve SQL through
  `GetPlatformSQL(PlatformKey)`; the refresher snapshotted the base `SQL`, so a query carrying a
  per-platform variant was materialized from a different statement than live serves.

  **`XACT_ABORT` no longer escapes onto the pooled connection.** The swap, recompute and dirty-group
  batches each set it ON and never restored it. SET options persist for the session, so unrelated requests
  handed the same physical connection inherited it — turning their recoverable statement-level errors into
  full transaction aborts, far from anything to do with materialization.

  **The DDL identifier guard no longer opens on its own failure.** `assertSafeObjectNames` throws on a
  tampered `SchemaName`, but the failure path then passed that same rejected name to the best-effort shadow
  cleanup, which interpolated it raw into `DROP TABLE`/`OBJECT_ID`. The cleanup now re-checks and declines.

  **Two analyzers that produced silently wrong rows.** A `UNION`/`EXCEPT`/`INTERSECT` parses to a single
  `select` root whose `groupby` and `columns` describe only the first branch, so a set operation yielded an
  aggregation key covering one branch and the incremental MERGE collided both branches on the same hash.
  And a row-filter predicate was bound to an output column by bare name, which cannot tell `o.Status` from
  `c.Status` across a join, nor an alias from the column it rebinds.

  **Missing manifest registrations.** Neither new `@RegisterClass` class was in the pre-built manifests, so
  a bundled MJAPI tree-shook both away: the refresh driver never resolved, nothing was ever refreshed, and
  `Status` stayed `Active` while the read paths served mint-time data forever.

  **Read-routing distinguishes a failed lookup from "not materialized".** Only three roles hold `CanRead`
  on `MJ: Materialized Results`, so a restricted user silently got live data for every materialized request
  while an admin got the snapshot. The live fallback is correct and unchanged; the silence was the defect.

  **Note on coverage.** The predicate-binding proof and the join-qualifier requirement are deliberately
  conservative and will refuse shapes that previously qualified: a row-filter query whose predicate or
  projection is unqualified across a join now stays live-only, and an aggregation over a join with an
  unqualified `GROUP BY` loses its incremental key and falls back to `FullRebuild`. Both refusals are
  logged with the specific reason. Falling back to live is always correct — but a query that silently gets
  slower is easier to diagnose knowing this changed.

- Updated dependencies [834f8d7]
- Updated dependencies [5ef97ff]
- Updated dependencies [d4a5b4c]
- Updated dependencies [2003cd3]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [407f2f7]
- Updated dependencies [bb79505]
- Updated dependencies [52490a7]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [8c9ed6f]
- Updated dependencies [5b30129]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [e68d90d]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [d29d6b9]
- Updated dependencies [3b6be0b]
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [2e2879e]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [6d130a5]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [2741d46]
- Updated dependencies [b6416f4]
- Updated dependencies [bc45ded]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [ae2baef]
- Updated dependencies [4b1257f]
- Updated dependencies [6cd337d]
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai-agents@6.1.0-edge.3
  - @memberjunction/scheduling-engine@6.1.0-edge.3
  - @memberjunction/scheduling-engine-base@6.1.0-edge.3
  - @memberjunction/codegen-lib@6.1.0-edge.3
  - @memberjunction/content-autotagging@6.1.0-edge.3
  - @memberjunction/core-entities-server@6.1.0-edge.3
  - @memberjunction/integration-engine@6.1.0-edge.3
  - @memberjunction/server@6.1.0-edge.3
  - @memberjunction/ai-azure@6.1.0-edge.3
  - @memberjunction/ai-cerebras@6.1.0-edge.3
  - @memberjunction/ai-groq@6.1.0-edge.3
  - @memberjunction/ai-minimax@6.1.0-edge.3
  - @memberjunction/ai-mistral@6.1.0-edge.3
  - @memberjunction/ai-ollama@6.1.0-edge.3
  - @memberjunction/ai-openrouter@6.1.0-edge.3
  - @memberjunction/ai-zhipu@6.1.0-edge.3
  - @memberjunction/task-graph@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/ai-prompts@6.1.0-edge.3
  - @memberjunction/actions-bizapps-social@6.1.0-edge.3
  - @memberjunction/testing-engine@6.1.0-edge.3
  - @memberjunction/react-linter@6.1.0-edge.3
  - @memberjunction/storage@6.1.0-edge.3
  - @memberjunction/core-actions@6.1.0-edge.3
  - @memberjunction/auth-providers@6.1.0-edge.3
  - @memberjunction/queue@6.1.0-edge.3
  - @memberjunction/testing-integration@6.1.0-edge.3
  - @memberjunction/search-engine@6.1.0-edge.3
  - @memberjunction/ai-agent-harness@6.1.0-edge.3
  - @memberjunction/ai-agent-manager@6.1.0-edge.3
  - @memberjunction/ai-engine-base@6.1.0-edge.3
  - @memberjunction/database-designer-actions@6.1.0-edge.3
  - @memberjunction/database-designer-core@6.1.0-edge.3
  - @memberjunction/ai-form-builder@6.1.0-edge.3
  - @memberjunction/tag-engine-base@6.1.0-edge.3
  - @memberjunction/computer-use-engine@6.1.0-edge.3
  - @memberjunction/predictive-studio@6.1.0-edge.3
  - @memberjunction/ai-anthropic@6.1.0-edge.3
  - @memberjunction/ai-assemblyai@6.1.0-edge.3
  - @memberjunction/ai-bedrock@6.1.0-edge.3
  - @memberjunction/ai-betty-bot@6.1.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.3
  - @memberjunction/ai-cohere@6.1.0-edge.3
  - @memberjunction/ai-elevenlabs@6.1.0-edge.3
  - @memberjunction/ai-fireworks@6.1.0-edge.3
  - @memberjunction/ai-gemini@6.1.0-edge.3
  - @memberjunction/ai-heygen@6.1.0-edge.3
  - @memberjunction/ai-huggingface@6.1.0-edge.3
  - @memberjunction/ai-inception@6.1.0-edge.3
  - @memberjunction/ai-inworld@6.1.0-edge.3
  - @memberjunction/ai-lmstudio@6.1.0-edge.3
  - @memberjunction/ai-llamacpp@6.1.0-edge.3
  - @memberjunction/ai-local-embeddings@6.1.0-edge.3
  - @memberjunction/ai-openai@6.1.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.3
  - @memberjunction/ai-vertex@6.1.0-edge.3
  - @memberjunction/ai-xai@6.1.0-edge.3
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.3
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.3
  - @memberjunction/ai-bridge-teams@6.1.0-edge.3
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.3
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.3
  - @memberjunction/ai-bridge-server@6.1.0-edge.3
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.3
  - @memberjunction/remote-browser-server@6.1.0-edge.3
  - @memberjunction/ai-reranker@6.1.0-edge.3
  - @memberjunction/ai-segmentation@6.1.0-edge.3
  - @memberjunction/ai-vector-dupe@6.1.0-edge.3
  - @memberjunction/ai-vectors-memory@6.1.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.3
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.3
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.3
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.3
  - @memberjunction/actions-apollo@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.3
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.3
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.3
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.3
  - @memberjunction/actions-content-autotag@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/action-runtime-host@6.1.0-edge.3
  - @memberjunction/archiving-action@6.1.0-edge.3
  - @memberjunction/archiving-engine@6.1.0-edge.3
  - @memberjunction/communication-types@6.1.0-edge.3
  - @memberjunction/entity-communications-base@6.1.0-edge.3
  - @memberjunction/communication-ms-graph@6.1.0-edge.3
  - @memberjunction/communication-sendgrid@6.1.0-edge.3
  - @memberjunction/doc-utils@6.1.0-edge.3
  - @memberjunction/encryption@6.1.0-edge.3
  - @memberjunction/external-data-sources@6.1.0-edge.3
  - @memberjunction/external-data-source-databricks@6.1.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.3
  - @memberjunction/external-data-source-mysql@6.1.0-edge.3
  - @memberjunction/external-data-source-oracle@6.1.0-edge.3
  - @memberjunction/external-data-source-postgres@6.1.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.3
  - @memberjunction/integration-actions@6.1.0-edge.3
  - @memberjunction/data-context-server@6.1.0-edge.3
  - @memberjunction/messaging-adapters@6.1.0-edge.3
  - @memberjunction/record-comparison@6.1.0-edge.3
  - @memberjunction/record-set-processor@6.1.0-edge.3
  - @memberjunction/scheduling-actions@6.1.0-edge.3
  - @memberjunction/server-extensions-core@6.1.0-edge.3
  - @memberjunction/templates@6.1.0-edge.3
  - @memberjunction/esignature@6.1.0-edge.3
  - @memberjunction/esignature-docusign@6.1.0-edge.3
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.3
  - @memberjunction/esignature-pandadoc@6.1.0-edge.3
  - @memberjunction/geo-core@6.1.0-edge.3
  - @memberjunction/ai-provider-bundle@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- 6bb2e1f: Fix Open App registration and migrations under pnpm (#3677). server-bootstrap now resolves runtime-configured packages (`dynamicPackages.server[]`, `codeGeneration.packages`) from the host application when a bare import cannot — pnpm's strict layout resolves bare specifiers from the importing package, which cannot declare runtime-known names. open-app-engine now declares the skyway packages as optionalDependencies so app migrations resolve them in every topology; a resolved provider's own load/constructor errors are no longer misreported as "provider not found".
- Updated dependencies [d430fa5]
- Updated dependencies [c49a34a]
- Updated dependencies [71817db]
- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [102a692]
- Updated dependencies [55d6299]
- Updated dependencies [11de1a3]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [aa4fbe9]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [ac7a79a]
- Updated dependencies [2262b40]
- Updated dependencies [82a8585]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/codegen-lib@6.1.0-edge.2
  - @memberjunction/search-engine@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai-elevenlabs@6.1.0-edge.2
  - @memberjunction/ai-assemblyai@6.1.0-edge.2
  - @memberjunction/ai-openai@6.1.0-edge.2
  - @memberjunction/ai-gemini@6.1.0-edge.2
  - @memberjunction/ai-inworld@6.1.0-edge.2
  - @memberjunction/ai-agents@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/core-entities-server@6.1.0-edge.2
  - @memberjunction/scheduling-engine@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/task-graph@6.1.0-edge.2
  - @memberjunction/server@6.1.0-edge.2
  - @memberjunction/ai-groq@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/testing-integration@6.1.0-edge.2
  - @memberjunction/ai-engine-base@6.1.0-edge.2
  - @memberjunction/ai-xai@6.1.0-edge.2
  - @memberjunction/ai-huggingface@6.1.0-edge.2
  - @memberjunction/ai-agent-manager@6.1.0-edge.2
  - @memberjunction/integration-engine@6.1.0-edge.2
  - @memberjunction/storage@6.1.0-edge.2
  - @memberjunction/core-actions@6.1.0-edge.2
  - @memberjunction/ai-vector-dupe@6.1.0-edge.2
  - @memberjunction/messaging-adapters@6.1.0-edge.2
  - @memberjunction/ai-agent-harness@6.1.0-edge.2
  - @memberjunction/database-designer-actions@6.1.0-edge.2
  - @memberjunction/database-designer-core@6.1.0-edge.2
  - @memberjunction/ai-form-builder@6.1.0-edge.2
  - @memberjunction/tag-engine-base@6.1.0-edge.2
  - @memberjunction/computer-use-engine@6.1.0-edge.2
  - @memberjunction/predictive-studio@6.1.0-edge.2
  - @memberjunction/ai-prompts@6.1.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.2
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.2
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.2
  - @memberjunction/ai-bridge-teams@6.1.0-edge.2
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.2
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.2
  - @memberjunction/ai-bridge-server@6.1.0-edge.2
  - @memberjunction/remote-browser-server@6.1.0-edge.2
  - @memberjunction/ai-reranker@6.1.0-edge.2
  - @memberjunction/ai-segmentation@6.1.0-edge.2
  - @memberjunction/actions-apollo@6.1.0-edge.2
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.2
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.2
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.2
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.2
  - @memberjunction/actions-bizapps-social@6.1.0-edge.2
  - @memberjunction/actions-content-autotag@6.1.0-edge.2
  - @memberjunction/action-runtime-host@6.1.0-edge.2
  - @memberjunction/archiving-engine@6.1.0-edge.2
  - @memberjunction/communication-types@6.1.0-edge.2
  - @memberjunction/entity-communications-base@6.1.0-edge.2
  - @memberjunction/communication-ms-graph@6.1.0-edge.2
  - @memberjunction/communication-sendgrid@6.1.0-edge.2
  - @memberjunction/content-autotagging@6.1.0-edge.2
  - @memberjunction/doc-utils@6.1.0-edge.2
  - @memberjunction/encryption@6.1.0-edge.2
  - @memberjunction/external-data-sources@6.1.0-edge.2
  - @memberjunction/external-data-source-databricks@6.1.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.2
  - @memberjunction/external-data-source-mysql@6.1.0-edge.2
  - @memberjunction/external-data-source-oracle@6.1.0-edge.2
  - @memberjunction/external-data-source-postgres@6.1.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.2
  - @memberjunction/integration-actions@6.1.0-edge.2
  - @memberjunction/queue@6.1.0-edge.2
  - @memberjunction/react-linter@6.1.0-edge.2
  - @memberjunction/record-comparison@6.1.0-edge.2
  - @memberjunction/record-set-processor@6.1.0-edge.2
  - @memberjunction/scheduling-actions@6.1.0-edge.2
  - @memberjunction/scheduling-engine-base@6.1.0-edge.2
  - @memberjunction/templates@6.1.0-edge.2
  - @memberjunction/testing-engine@6.1.0-edge.2
  - @memberjunction/esignature@6.1.0-edge.2
  - @memberjunction/geo-core@6.1.0-edge.2
  - @memberjunction/ai-anthropic@6.1.0-edge.2
  - @memberjunction/ai-azure@6.1.0-edge.2
  - @memberjunction/ai-bedrock@6.1.0-edge.2
  - @memberjunction/ai-betty-bot@6.1.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.2
  - @memberjunction/ai-cerebras@6.1.0-edge.2
  - @memberjunction/ai-cohere@6.1.0-edge.2
  - @memberjunction/ai-fireworks@6.1.0-edge.2
  - @memberjunction/ai-heygen@6.1.0-edge.2
  - @memberjunction/ai-inception@6.1.0-edge.2
  - @memberjunction/ai-lmstudio@6.1.0-edge.2
  - @memberjunction/ai-llamacpp@6.1.0-edge.2
  - @memberjunction/ai-local-embeddings@6.1.0-edge.2
  - @memberjunction/ai-minimax@6.1.0-edge.2
  - @memberjunction/ai-mistral@6.1.0-edge.2
  - @memberjunction/ai-ollama@6.1.0-edge.2
  - @memberjunction/ai-openrouter@6.1.0-edge.2
  - @memberjunction/ai-vertex@6.1.0-edge.2
  - @memberjunction/ai-zhipu@6.1.0-edge.2
  - @memberjunction/ai-provider-bundle@6.1.0-edge.2
  - @memberjunction/archiving-action@6.1.0-edge.2
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.2
  - @memberjunction/ai-vectors-memory@6.1.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.2
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.2
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.2
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.2
  - @memberjunction/auth-providers@6.1.0-edge.2
  - @memberjunction/data-context-server@6.1.0-edge.2
  - @memberjunction/server-extensions-core@6.1.0-edge.2
  - @memberjunction/esignature-docusign@6.1.0-edge.2
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.2
  - @memberjunction/esignature-pandadoc@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

### Patch Changes

- 394d276: Register the external agent harness adapters in the server bootstraps

  Without this, an agent of type `Harness` **silently runs as an ordinary prompt agent** in MJAPI.

  `@memberjunction/ai-agent-harness` was not a dependency of either server bootstrap, so its
  `@RegisterClass` decorators never executed in the server process. `AgentRunner` resolves the agent
  type's `DriverClass` against the `BaseAgent` registry and falls back to plain `BaseAgent` when it
  finds nothing — which does not error. The agent runs, reports success, and has no harness, no
  sandbox and no credentials.

  Adds the dependency to both bootstraps and regenerates the manifests, so `HarnessAgentType`,
  `HarnessAgentBase` and all six adapters are registered where the server actually runs.

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/actions@6.1.0-edge.1
  - @memberjunction/storage@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/external-data-source-databricks@6.1.0-edge.1
  - @memberjunction/ai-agent-harness@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ai-agents@6.1.0-edge.1
  - @memberjunction/ai-mistral@6.1.0-edge.1
  - @memberjunction/server@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/task-graph@6.1.0-edge.1
  - @memberjunction/messaging-adapters@6.1.0-edge.1
  - @memberjunction/scheduling-engine@6.1.0-edge.1
  - @memberjunction/scheduling-actions@6.1.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.1
  - @memberjunction/content-autotagging@6.1.0-edge.1
  - @memberjunction/actions-content-autotag@6.1.0-edge.1
  - @memberjunction/ai-agent-manager@6.1.0-edge.1
  - @memberjunction/database-designer-actions@6.1.0-edge.1
  - @memberjunction/ai-form-builder@6.1.0-edge.1
  - @memberjunction/computer-use-engine@6.1.0-edge.1
  - @memberjunction/predictive-studio@6.1.0-edge.1
  - @memberjunction/actions-apollo@6.1.0-edge.1
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.1
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.1
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.1
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.1
  - @memberjunction/actions-bizapps-social@6.1.0-edge.1
  - @memberjunction/core-actions@6.1.0-edge.1
  - @memberjunction/action-runtime-host@6.1.0-edge.1
  - @memberjunction/archiving-action@6.1.0-edge.1
  - @memberjunction/codegen-lib@6.1.0-edge.1
  - @memberjunction/integration-actions@6.1.0-edge.1
  - @memberjunction/record-set-processor@6.1.0-edge.1
  - @memberjunction/archiving-engine@6.1.0-edge.1
  - @memberjunction/search-engine@6.1.0-edge.1
  - @memberjunction/esignature@6.1.0-edge.1
  - @memberjunction/ai-engine-base@6.1.0-edge.1
  - @memberjunction/database-designer-core@6.1.0-edge.1
  - @memberjunction/tag-engine-base@6.1.0-edge.1
  - @memberjunction/ai-prompts@6.1.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.1
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.1
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.1
  - @memberjunction/ai-bridge-teams@6.1.0-edge.1
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.1
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.1
  - @memberjunction/ai-bridge-server@6.1.0-edge.1
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.1
  - @memberjunction/remote-browser-server@6.1.0-edge.1
  - @memberjunction/ai-reranker@6.1.0-edge.1
  - @memberjunction/ai-segmentation@6.1.0-edge.1
  - @memberjunction/ai-vector-dupe@6.1.0-edge.1
  - @memberjunction/ai-vectors-memory@6.1.0-edge.1
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.1
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.1
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/auth-providers@6.1.0-edge.1
  - @memberjunction/communication-types@6.1.0-edge.1
  - @memberjunction/entity-communications-base@6.1.0-edge.1
  - @memberjunction/communication-ms-graph@6.1.0-edge.1
  - @memberjunction/communication-sendgrid@6.1.0-edge.1
  - @memberjunction/doc-utils@6.1.0-edge.1
  - @memberjunction/encryption@6.1.0-edge.1
  - @memberjunction/external-data-sources@6.1.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.1
  - @memberjunction/external-data-source-mysql@6.1.0-edge.1
  - @memberjunction/external-data-source-oracle@6.1.0-edge.1
  - @memberjunction/external-data-source-postgres@6.1.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.1
  - @memberjunction/integration-engine@6.1.0-edge.1
  - @memberjunction/core-entities-server@6.1.0-edge.1
  - @memberjunction/data-context-server@6.1.0-edge.1
  - @memberjunction/queue@6.1.0-edge.1
  - @memberjunction/react-linter@6.1.0-edge.1
  - @memberjunction/record-comparison@6.1.0-edge.1
  - @memberjunction/scheduling-engine-base@6.1.0-edge.1
  - @memberjunction/server-extensions-core@6.1.0-edge.1
  - @memberjunction/templates@6.1.0-edge.1
  - @memberjunction/testing-engine@6.1.0-edge.1
  - @memberjunction/testing-integration@6.1.0-edge.1
  - @memberjunction/geo-core@6.1.0-edge.1
  - @memberjunction/ai-provider-bundle@6.1.0-edge.1
  - @memberjunction/esignature-docusign@6.1.0-edge.1
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.1
  - @memberjunction/esignature-pandadoc@6.1.0-edge.1
  - @memberjunction/ai-anthropic@6.1.0-edge.1
  - @memberjunction/ai-assemblyai@6.1.0-edge.1
  - @memberjunction/ai-azure@6.1.0-edge.1
  - @memberjunction/ai-bedrock@6.1.0-edge.1
  - @memberjunction/ai-betty-bot@6.1.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.1
  - @memberjunction/ai-cerebras@6.1.0-edge.1
  - @memberjunction/ai-cohere@6.1.0-edge.1
  - @memberjunction/ai-elevenlabs@6.1.0-edge.1
  - @memberjunction/ai-fireworks@6.1.0-edge.1
  - @memberjunction/ai-gemini@6.1.0-edge.1
  - @memberjunction/ai-groq@6.1.0-edge.1
  - @memberjunction/ai-heygen@6.1.0-edge.1
  - @memberjunction/ai-huggingface@6.1.0-edge.1
  - @memberjunction/ai-inception@6.1.0-edge.1
  - @memberjunction/ai-inworld@6.1.0-edge.1
  - @memberjunction/ai-lmstudio@6.1.0-edge.1
  - @memberjunction/ai-llamacpp@6.1.0-edge.1
  - @memberjunction/ai-local-embeddings@6.1.0-edge.1
  - @memberjunction/ai-minimax@6.1.0-edge.1
  - @memberjunction/ai-ollama@6.1.0-edge.1
  - @memberjunction/ai-openai@6.1.0-edge.1
  - @memberjunction/ai-openrouter@6.1.0-edge.1
  - @memberjunction/ai-vertex@6.1.0-edge.1
  - @memberjunction/ai-zhipu@6.1.0-edge.1
  - @memberjunction/ai-xai@6.1.0-edge.1

## 6.1.0-edge.0

### Minor Changes

- a16f0db: <!-- Bump type is `minor`, not `major`, even though this IS a breaking change. The repo sits
       at an unpublished 6.0.0 (nothing above 5.51.0 is on npm) and 6.0.0 is itself the era open
       that carries the 6.x breaking changes — so this ships *inside* it. Under the fixed group
       and changesets pre-mode, a `major` here resolves to 7.0.0-edge.0 and burns the entire 6.x
       era in one release; verified by running `changeset version`. publish.yml's era gate only
       hard-fails *unsuffixed* versions, so `7.0.0-edge.0` would sail through it. Use `major`
       only once 6.x has actually shipped and you mean to open 7. -->

  **BREAKING (6.x): remove the 36 vendor connectors from `@memberjunction/integration-connectors`.**

  Every one of them was a duplicate — the same class shipped from both this monorepo and the
  [MemberJunction/Integrations](https://github.com/MemberJunction/Integrations) repo, where each connector
  is a self-contained Open App (`@memberjunction/connector-<vendor>`) with its own versioning, changesets,
  metadata, CI gates and seed migrations for SQL Server **and** PostgreSQL. The Integrations copy is the
  one that ships to customers; keeping a second copy here meant fixing everything twice and letting the
  two drift. The Integrations repo is now the single source of truth, and connectors version independently
  of the MJ core release train.

  Removed: Aptify, Blackbaud, ConstantContact, Cvent, DynamicsDataverse, FileFeed, Fonteva, GrowthZone,
  Hivebrite, HubSpot, iMIS, MJToMJ, MagnetMail, Mailchimp, MemberSuite, NeonCRM, NetForum, NetSuite,
  NimbleAMS, Novi, ORCID, OpenWater, PathLMS, PheedLoop, PropFuel, QuickBooks, Rasa, Reach360,
  RelationalDB, Rhythm, SageIntacct, Salesforce, SharePoint, Wicket, WildApricot, YourMembership — plus
  their unit tests, fixtures and the `generate-integration-actions.ts` CLI that existed only to instantiate
  them.

  **What remains** is the three External Data Source connector base classes —
  `BaseExternalDataSourceConnector`, `BaseSqlExternalDataSourceConnector` and
  `BaseDocumentDataSourceConnector`. These are _not_ duplicated: six shipped Open Apps (SQL Server,
  PostgreSQL, MySQL, Oracle, Snowflake, MongoDB) import them from this package rather than carrying their
  own copy, so the package stays — reduced to that shared layer.

  **Migration.** Install the Open App for each connector you use. Its seed migration writes the _same_
  `__mj.Integration` row (same hardcoded ID as the original monorepo seed) with `ClassName` and
  `ImportPath` re-pointed to the connector's npm package, so existing `CompanyIntegration` records keep
  working. Direct imports change from `@memberjunction/integration-connectors` to
  `@memberjunction/connector-<vendor>`. **A deployment that upgrades to 6.x without installing the
  corresponding Open App will have catalog rows pointing at a package that no longer contains those
  classes, and those integrations will fail to resolve.** Applied migrations under `migrations/v5/**` are
  untouched — the re-point happens forward, through each Open App's own migration.

  **The same-ID re-point holds for 16 of the 24 monorepo-seeded integrations, but NOT for seven of them.**
  Comparing every `spCreateIntegration` seed in `migrations/v5/**` against every Open App seed in the
  Integrations repo, these seven do not re-point an existing row and need a manual step before or during a
  6.x upgrade:

  | Integration      | monorepo seed                   | Open App seed                   | what happens on install                                  |
  | ---------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------- |
  | Mailchimp        | `987FA1B5-…` `Mailchimp`        | `D9C7F5B4-…` `mailchimp`        | **install fails** — `UQ_Integration_Name` violation      |
  | Blackbaud        | `2BBF275A-…` `Blackbaud`        | `0159550E-…` `blackbaud`        | **install fails** — same, collation is `CI`              |
  | HubSpot          | `3DD4C246-…` `HubSpot`          | `71EC4CCB-…` `HubSpot`          | **install fails** — same                                 |
  | MagnetMail       | `7F9BD70C-…` `MagnetMail`       | `98A49146-…` `magnetmail`       | **install fails** — same                                 |
  | Wild Apricot     | `4FB2B6BF-…` `Wild Apricot`     | `FE1334F6-…` `Wild Apricot`     | **install fails** — same                                 |
  | Constant Contact | `16B66076-…` `Constant Contact` | `65BB124A-…` `constant-contact` | installs a **second** row; the original silently dangles |
  | File Feed        | `D26F22CE-…` `File Feed`        | _(no seed migration at all)_    | nothing re-points it; the row dangles                    |

  For the five collision cases the Open App migration aborts on `UQ_Integration_Name`, so the connector
  cannot be installed at all until the pre-existing row is renamed or removed; for the last two the install
  succeeds but leaves the original row pointing at the emptied package. Repointing those seven rows —
  either by aligning the Open App seed IDs or by a forward re-point migration — is a prerequisite for the
  6.x cut, not an upgrade footnote.

  Also in this change:
  - `@memberjunction/server-bootstrap` drops its `@memberjunction/integration-connectors` dependency and
    the 35 corresponding entries from its generated class-registration manifest. That dependency existed
    solely to statically pin `@RegisterClass` classes against tree-shaking; the remaining base classes are
    abstract and register nothing, so it no longer served a purpose.
  - `@memberjunction/integration-connectors` drops `jsonwebtoken`, `mssql`, `zod` and
    `@memberjunction/global`, none of which the remaining source imports.
  - `packages/Integration/docs/connector-development.md` and `INTEGRATION_ACTIONS.md` now direct new
    connector work to the Integrations repo, with a table mapping each monorepo convention to its Open App
    equivalent (including the registration-key change from the bare class symbol to the npm package name).

### Patch Changes

- Updated dependencies [cd520e2]
- Updated dependencies [24b22c9]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [1100077]
- Updated dependencies [19ca0b4]
- Updated dependencies [e76b195]
  - @memberjunction/codegen-lib@6.1.0-edge.0
  - @memberjunction/ai-elevenlabs@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/server@6.1.0-edge.0
  - @memberjunction/search-engine@6.1.0-edge.0
  - @memberjunction/core-actions@6.1.0-edge.0
  - @memberjunction/messaging-adapters@6.1.0-edge.0
  - @memberjunction/react-linter@6.1.0-edge.0
  - @memberjunction/server-extensions-core@6.1.0-edge.0
  - @memberjunction/testing-integration@6.1.0-edge.0
  - @memberjunction/ai-provider-bundle@6.1.0-edge.0
  - @memberjunction/ai-agent-manager@6.1.0-edge.0
  - @memberjunction/ai-agents@6.1.0-edge.0
  - @memberjunction/ai-engine-base@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/database-designer-actions@6.1.0-edge.0
  - @memberjunction/database-designer-core@6.1.0-edge.0
  - @memberjunction/ai-form-builder@6.1.0-edge.0
  - @memberjunction/tag-engine-base@6.1.0-edge.0
  - @memberjunction/computer-use-engine@6.1.0-edge.0
  - @memberjunction/predictive-studio@6.1.0-edge.0
  - @memberjunction/ai-prompts@6.1.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.0
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.0
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.0
  - @memberjunction/ai-bridge-teams@6.1.0-edge.0
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.0
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.0
  - @memberjunction/ai-bridge-server@6.1.0-edge.0
  - @memberjunction/remote-browser-server@6.1.0-edge.0
  - @memberjunction/ai-reranker@6.1.0-edge.0
  - @memberjunction/ai-segmentation@6.1.0-edge.0
  - @memberjunction/ai-vector-dupe@6.1.0-edge.0
  - @memberjunction/actions-apollo@6.1.0-edge.0
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.0
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.0
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.0
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.0
  - @memberjunction/actions-bizapps-social@6.1.0-edge.0
  - @memberjunction/actions-content-autotag@6.1.0-edge.0
  - @memberjunction/action-runtime-host@6.1.0-edge.0
  - @memberjunction/archiving-engine@6.1.0-edge.0
  - @memberjunction/communication-types@6.1.0-edge.0
  - @memberjunction/entity-communications-base@6.1.0-edge.0
  - @memberjunction/communication-ms-graph@6.1.0-edge.0
  - @memberjunction/communication-sendgrid@6.1.0-edge.0
  - @memberjunction/content-autotagging@6.1.0-edge.0
  - @memberjunction/doc-utils@6.1.0-edge.0
  - @memberjunction/encryption@6.1.0-edge.0
  - @memberjunction/external-data-sources@6.1.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.0
  - @memberjunction/external-data-source-mysql@6.1.0-edge.0
  - @memberjunction/external-data-source-oracle@6.1.0-edge.0
  - @memberjunction/external-data-source-postgres@6.1.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.0
  - @memberjunction/integration-actions@6.1.0-edge.0
  - @memberjunction/integration-engine@6.1.0-edge.0
  - @memberjunction/core-entities-server@6.1.0-edge.0
  - @memberjunction/queue@6.1.0-edge.0
  - @memberjunction/storage@6.1.0-edge.0
  - @memberjunction/record-comparison@6.1.0-edge.0
  - @memberjunction/record-set-processor@6.1.0-edge.0
  - @memberjunction/scheduling-actions@6.1.0-edge.0
  - @memberjunction/scheduling-engine-base@6.1.0-edge.0
  - @memberjunction/scheduling-engine@6.1.0-edge.0
  - @memberjunction/templates@6.1.0-edge.0
  - @memberjunction/testing-engine@6.1.0-edge.0
  - @memberjunction/esignature@6.1.0-edge.0
  - @memberjunction/geo-core@6.1.0-edge.0
  - @memberjunction/archiving-action@6.1.0-edge.0
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.0
  - @memberjunction/ai-vectors-memory@6.1.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.0
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.0
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.0
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.0
  - @memberjunction/auth-providers@6.1.0-edge.0
  - @memberjunction/data-context-server@6.1.0-edge.0
  - @memberjunction/esignature-docusign@6.1.0-edge.0
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.0
  - @memberjunction/esignature-pandadoc@6.1.0-edge.0
  - @memberjunction/ai-anthropic@6.1.0-edge.0
  - @memberjunction/ai-assemblyai@6.1.0-edge.0
  - @memberjunction/ai-azure@6.1.0-edge.0
  - @memberjunction/ai-bedrock@6.1.0-edge.0
  - @memberjunction/ai-betty-bot@6.1.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.0
  - @memberjunction/ai-cerebras@6.1.0-edge.0
  - @memberjunction/ai-cohere@6.1.0-edge.0
  - @memberjunction/ai-fireworks@6.1.0-edge.0
  - @memberjunction/ai-gemini@6.1.0-edge.0
  - @memberjunction/ai-groq@6.1.0-edge.0
  - @memberjunction/ai-heygen@6.1.0-edge.0
  - @memberjunction/ai-huggingface@6.1.0-edge.0
  - @memberjunction/ai-inception@6.1.0-edge.0
  - @memberjunction/ai-inworld@6.1.0-edge.0
  - @memberjunction/ai-lmstudio@6.1.0-edge.0
  - @memberjunction/ai-llamacpp@6.1.0-edge.0
  - @memberjunction/ai-local-embeddings@6.1.0-edge.0
  - @memberjunction/ai-minimax@6.1.0-edge.0
  - @memberjunction/ai-mistral@6.1.0-edge.0
  - @memberjunction/ai-ollama@6.1.0-edge.0
  - @memberjunction/ai-openai@6.1.0-edge.0
  - @memberjunction/ai-openrouter@6.1.0-edge.0
  - @memberjunction/ai-vertex@6.1.0-edge.0
  - @memberjunction/ai-zhipu@6.1.0-edge.0
  - @memberjunction/ai-xai@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agent-manager@6.0.0
  - @memberjunction/ai-agents@6.0.0
  - @memberjunction/ai-engine-base@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/database-designer-actions@6.0.0
  - @memberjunction/database-designer-core@6.0.0
  - @memberjunction/ai-form-builder@6.0.0
  - @memberjunction/tag-engine-base@6.0.0
  - @memberjunction/computer-use-engine@6.0.0
  - @memberjunction/predictive-studio@6.0.0
  - @memberjunction/ai-prompts@6.0.0
  - @memberjunction/ai-recommendations-rex@6.0.0
  - @memberjunction/ai-bridge-livekit@6.0.0
  - @memberjunction/ai-bridge-ringcentral@6.0.0
  - @memberjunction/ai-bridge-teams@6.0.0
  - @memberjunction/ai-bridge-twilio@6.0.0
  - @memberjunction/ai-bridge-vonage@6.0.0
  - @memberjunction/ai-bridge-server@6.0.0
  - @memberjunction/remote-browser-selfhost@6.0.0
  - @memberjunction/remote-browser-server@6.0.0
  - @memberjunction/ai-reranker@6.0.0
  - @memberjunction/ai-segmentation@6.0.0
  - @memberjunction/ai-vector-dupe@6.0.0
  - @memberjunction/ai-vectors-memory@6.0.0
  - @memberjunction/ai-vectors-pinecone@6.0.0
  - @memberjunction/ai-vectors-qdrant@6.0.0
  - @memberjunction/ai-vectors-sqlserver@6.0.0
  - @memberjunction/ai-vectors-pgvector@6.0.0
  - @memberjunction/actions-apollo@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/actions-bizapps-accounting@6.0.0
  - @memberjunction/actions-bizapps-crm@6.0.0
  - @memberjunction/actions-bizapps-formbuilders@6.0.0
  - @memberjunction/actions-bizapps-lms@6.0.0
  - @memberjunction/actions-bizapps-social@6.0.0
  - @memberjunction/actions-content-autotag@6.0.0
  - @memberjunction/core-actions@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/action-runtime-host@6.0.0
  - @memberjunction/archiving-action@6.0.0
  - @memberjunction/archiving-engine@6.0.0
  - @memberjunction/auth-providers@6.0.0
  - @memberjunction/codegen-lib@6.0.0
  - @memberjunction/communication-types@6.0.0
  - @memberjunction/entity-communications-base@6.0.0
  - @memberjunction/communication-ms-graph@6.0.0
  - @memberjunction/communication-sendgrid@6.0.0
  - @memberjunction/content-autotagging@6.0.0
  - @memberjunction/doc-utils@6.0.0
  - @memberjunction/encryption@6.0.0
  - @memberjunction/external-data-sources@6.0.0
  - @memberjunction/external-data-source-mongodb@6.0.0
  - @memberjunction/external-data-source-mysql@6.0.0
  - @memberjunction/external-data-source-oracle@6.0.0
  - @memberjunction/external-data-source-postgres@6.0.0
  - @memberjunction/external-data-source-sqlserver@6.0.0
  - @memberjunction/external-data-source-snowflake@6.0.0
  - @memberjunction/integration-actions@6.0.0
  - @memberjunction/integration-connectors@6.0.0
  - @memberjunction/integration-engine@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/core-entities-server@6.0.0
  - @memberjunction/data-context-server@6.0.0
  - @memberjunction/queue@6.0.0
  - @memberjunction/server@6.0.0
  - @memberjunction/storage@6.0.0
  - @memberjunction/messaging-adapters@6.0.0
  - @memberjunction/react-linter@6.0.0
  - @memberjunction/record-comparison@6.0.0
  - @memberjunction/record-set-processor@6.0.0
  - @memberjunction/scheduling-actions@6.0.0
  - @memberjunction/scheduling-engine-base@6.0.0
  - @memberjunction/scheduling-engine@6.0.0
  - @memberjunction/search-engine@6.0.0
  - @memberjunction/server-extensions-core@6.0.0
  - @memberjunction/templates@6.0.0
  - @memberjunction/testing-engine@6.0.0
  - @memberjunction/testing-integration@6.0.0
  - @memberjunction/esignature@6.0.0
  - @memberjunction/geo-core@6.0.0
  - @memberjunction/ai-provider-bundle@6.0.0
  - @memberjunction/esignature-docusign@6.0.0
  - @memberjunction/esignature-dropboxsign@6.0.0
  - @memberjunction/esignature-pandadoc@6.0.0
  - @memberjunction/ai-anthropic@6.0.0
  - @memberjunction/ai-assemblyai@6.0.0
  - @memberjunction/ai-azure@6.0.0
  - @memberjunction/ai-bedrock@6.0.0
  - @memberjunction/ai-betty-bot@6.0.0
  - @memberjunction/ai-blackforestlabs@6.0.0
  - @memberjunction/ai-cerebras@6.0.0
  - @memberjunction/ai-cohere@6.0.0
  - @memberjunction/ai-elevenlabs@6.0.0
  - @memberjunction/ai-fireworks@6.0.0
  - @memberjunction/ai-gemini@6.0.0
  - @memberjunction/ai-groq@6.0.0
  - @memberjunction/ai-heygen@6.0.0
  - @memberjunction/ai-huggingface@6.0.0
  - @memberjunction/ai-inception@6.0.0
  - @memberjunction/ai-inworld@6.0.0
  - @memberjunction/ai-lmstudio@6.0.0
  - @memberjunction/ai-llamacpp@6.0.0
  - @memberjunction/ai-local-embeddings@6.0.0
  - @memberjunction/ai-minimax@6.0.0
  - @memberjunction/ai-mistral@6.0.0
  - @memberjunction/ai-ollama@6.0.0
  - @memberjunction/ai-openai@6.0.0
  - @memberjunction/ai-openrouter@6.0.0
  - @memberjunction/ai-vertex@6.0.0
  - @memberjunction/ai-zhipu@6.0.0
  - @memberjunction/ai-xai@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/server@5.51.0
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/codegen-lib@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-agent-manager@5.51.0
  - @memberjunction/database-designer-core@5.51.0
  - @memberjunction/ai-form-builder@5.51.0
  - @memberjunction/predictive-studio@5.51.0
  - @memberjunction/core-actions@5.51.0
  - @memberjunction/action-runtime-host@5.51.0
  - @memberjunction/messaging-adapters@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/scheduling-engine@5.51.0
  - @memberjunction/testing-engine@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/database-designer-actions@5.51.0
  - @memberjunction/tag-engine-base@5.51.0
  - @memberjunction/computer-use-engine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-recommendations-rex@5.51.0
  - @memberjunction/ai-bridge-livekit@5.51.0
  - @memberjunction/ai-bridge-ringcentral@5.51.0
  - @memberjunction/ai-bridge-teams@5.51.0
  - @memberjunction/ai-bridge-twilio@5.51.0
  - @memberjunction/ai-bridge-vonage@5.51.0
  - @memberjunction/ai-bridge-server@5.51.0
  - @memberjunction/remote-browser-selfhost@5.51.0
  - @memberjunction/remote-browser-server@5.51.0
  - @memberjunction/ai-reranker@5.51.0
  - @memberjunction/ai-segmentation@5.51.0
  - @memberjunction/ai-vector-dupe@5.51.0
  - @memberjunction/ai-vectors-memory@5.51.0
  - @memberjunction/ai-vectors-pinecone@5.51.0
  - @memberjunction/ai-vectors-qdrant@5.51.0
  - @memberjunction/ai-vectors-sqlserver@5.51.0
  - @memberjunction/ai-vectors-pgvector@5.51.0
  - @memberjunction/actions-apollo@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions-bizapps-accounting@5.51.0
  - @memberjunction/actions-bizapps-crm@5.51.0
  - @memberjunction/actions-bizapps-formbuilders@5.51.0
  - @memberjunction/actions-bizapps-lms@5.51.0
  - @memberjunction/actions-bizapps-social@5.51.0
  - @memberjunction/actions-content-autotag@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/archiving-action@5.51.0
  - @memberjunction/archiving-engine@5.51.0
  - @memberjunction/auth-providers@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/entity-communications-base@5.51.0
  - @memberjunction/communication-ms-graph@5.51.0
  - @memberjunction/communication-sendgrid@5.51.0
  - @memberjunction/content-autotagging@5.51.0
  - @memberjunction/doc-utils@5.51.0
  - @memberjunction/encryption@5.51.0
  - @memberjunction/external-data-sources@5.51.0
  - @memberjunction/external-data-source-mongodb@5.51.0
  - @memberjunction/external-data-source-mysql@5.51.0
  - @memberjunction/external-data-source-oracle@5.51.0
  - @memberjunction/external-data-source-postgres@5.51.0
  - @memberjunction/external-data-source-sqlserver@5.51.0
  - @memberjunction/external-data-source-snowflake@5.51.0
  - @memberjunction/integration-actions@5.51.0
  - @memberjunction/integration-connectors@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/data-context-server@5.51.0
  - @memberjunction/queue@5.51.0
  - @memberjunction/storage@5.51.0
  - @memberjunction/react-linter@5.51.0
  - @memberjunction/record-comparison@5.51.0
  - @memberjunction/scheduling-actions@5.51.0
  - @memberjunction/scheduling-engine-base@5.51.0
  - @memberjunction/search-engine@5.51.0
  - @memberjunction/server-extensions-core@5.51.0
  - @memberjunction/templates@5.51.0
  - @memberjunction/testing-integration@5.51.0
  - @memberjunction/esignature@5.51.0
  - @memberjunction/geo-core@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/esignature-docusign@5.51.0
  - @memberjunction/esignature-dropboxsign@5.51.0
  - @memberjunction/esignature-pandadoc@5.51.0
  - @memberjunction/ai-anthropic@5.51.0
  - @memberjunction/ai-assemblyai@5.51.0
  - @memberjunction/ai-azure@5.51.0
  - @memberjunction/ai-bedrock@5.51.0
  - @memberjunction/ai-betty-bot@5.51.0
  - @memberjunction/ai-blackforestlabs@5.51.0
  - @memberjunction/ai-cerebras@5.51.0
  - @memberjunction/ai-cohere@5.51.0
  - @memberjunction/ai-elevenlabs@5.51.0
  - @memberjunction/ai-fireworks@5.51.0
  - @memberjunction/ai-gemini@5.51.0
  - @memberjunction/ai-groq@5.51.0
  - @memberjunction/ai-heygen@5.51.0
  - @memberjunction/ai-huggingface@5.51.0
  - @memberjunction/ai-inception@5.51.0
  - @memberjunction/ai-inworld@5.51.0
  - @memberjunction/ai-lmstudio@5.51.0
  - @memberjunction/ai-llamacpp@5.51.0
  - @memberjunction/ai-local-embeddings@5.51.0
  - @memberjunction/ai-minimax@5.51.0
  - @memberjunction/ai-mistral@5.51.0
  - @memberjunction/ai-ollama@5.51.0
  - @memberjunction/ai-openai@5.51.0
  - @memberjunction/ai-openrouter@5.51.0
  - @memberjunction/ai-vertex@5.51.0
  - @memberjunction/ai-zhipu@5.51.0
  - @memberjunction/ai-xai@5.51.0

## 5.50.0

### Patch Changes

- 623dfc5: Break CodeGen FK cycle between AIAgentRun, AIPromptRun, and ConversationDetail. Move SummaryPromptRunID from ConversationDetail to a new ConversationCompactionRun audit table. Remove AgentRunID from AIPromptRun (derivable via AIAgentRunStep.TargetLogID). Remove agentRunId from AIPromptParams and all write sites across the prompt/agent stack.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [54a037f]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [dd04a24]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [fab223d]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [8b4c6b2]
- Updated dependencies [0686d52]
- Updated dependencies [9efcfe6]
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
  - @memberjunction/server@5.50.0
  - @memberjunction/codegen-lib@5.50.0
  - @memberjunction/content-autotagging@5.50.0
  - @memberjunction/actions-content-autotag@5.50.0
  - @memberjunction/external-data-sources@5.50.0
  - @memberjunction/testing-integration@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/communication-ms-graph@5.50.0
  - @memberjunction/ai-segmentation@5.50.0
  - @memberjunction/search-engine@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/communication-sendgrid@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/core-actions@5.50.0
  - @memberjunction/integration-connectors@5.50.0
  - @memberjunction/storage@5.50.0
  - @memberjunction/testing-engine@5.50.0
  - @memberjunction/ai-agent-manager@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/database-designer-actions@5.50.0
  - @memberjunction/database-designer-core@5.50.0
  - @memberjunction/ai-form-builder@5.50.0
  - @memberjunction/tag-engine-base@5.50.0
  - @memberjunction/predictive-studio@5.50.0
  - @memberjunction/ai-recommendations-rex@5.50.0
  - @memberjunction/ai-bridge-livekit@5.50.0
  - @memberjunction/ai-bridge-ringcentral@5.50.0
  - @memberjunction/ai-bridge-teams@5.50.0
  - @memberjunction/ai-bridge-twilio@5.50.0
  - @memberjunction/ai-bridge-vonage@5.50.0
  - @memberjunction/ai-bridge-server@5.50.0
  - @memberjunction/remote-browser-server@5.50.0
  - @memberjunction/ai-reranker@5.50.0
  - @memberjunction/ai-vector-dupe@5.50.0
  - @memberjunction/actions-apollo@5.50.0
  - @memberjunction/actions-bizapps-accounting@5.50.0
  - @memberjunction/actions-bizapps-crm@5.50.0
  - @memberjunction/actions-bizapps-formbuilders@5.50.0
  - @memberjunction/actions-bizapps-lms@5.50.0
  - @memberjunction/actions-bizapps-social@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/action-runtime-host@5.50.0
  - @memberjunction/archiving-engine@5.50.0
  - @memberjunction/entity-communications-base@5.50.0
  - @memberjunction/doc-utils@5.50.0
  - @memberjunction/encryption@5.50.0
  - @memberjunction/external-data-source-mongodb@5.50.0
  - @memberjunction/external-data-source-mysql@5.50.0
  - @memberjunction/external-data-source-oracle@5.50.0
  - @memberjunction/external-data-source-postgres@5.50.0
  - @memberjunction/external-data-source-sqlserver@5.50.0
  - @memberjunction/external-data-source-snowflake@5.50.0
  - @memberjunction/integration-actions@5.50.0
  - @memberjunction/queue@5.50.0
  - @memberjunction/messaging-adapters@5.50.0
  - @memberjunction/react-linter@5.50.0
  - @memberjunction/record-comparison@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/scheduling-actions@5.50.0
  - @memberjunction/scheduling-engine-base@5.50.0
  - @memberjunction/scheduling-engine@5.50.0
  - @memberjunction/templates@5.50.0
  - @memberjunction/esignature@5.50.0
  - @memberjunction/geo-core@5.50.0
  - @memberjunction/remote-browser-selfhost@5.50.0
  - @memberjunction/ai-vectors-memory@5.50.0
  - @memberjunction/ai-vectors-pinecone@5.50.0
  - @memberjunction/ai-vectors-qdrant@5.50.0
  - @memberjunction/ai-vectors-sqlserver@5.50.0
  - @memberjunction/ai-vectors-pgvector@5.50.0
  - @memberjunction/archiving-action@5.50.0
  - @memberjunction/auth-providers@5.50.0
  - @memberjunction/data-context-server@5.50.0
  - @memberjunction/server-extensions-core@5.50.0
  - @memberjunction/ai-anthropic@5.50.0
  - @memberjunction/ai-assemblyai@5.50.0
  - @memberjunction/ai-azure@5.50.0
  - @memberjunction/ai-bedrock@5.50.0
  - @memberjunction/ai-betty-bot@5.50.0
  - @memberjunction/ai-blackforestlabs@5.50.0
  - @memberjunction/ai-cerebras@5.50.0
  - @memberjunction/ai-cohere@5.50.0
  - @memberjunction/ai-elevenlabs@5.50.0
  - @memberjunction/ai-fireworks@5.50.0
  - @memberjunction/ai-gemini@5.50.0
  - @memberjunction/ai-groq@5.50.0
  - @memberjunction/ai-heygen@5.50.0
  - @memberjunction/ai-huggingface@5.50.0
  - @memberjunction/ai-inception@5.50.0
  - @memberjunction/ai-inworld@5.50.0
  - @memberjunction/ai-lmstudio@5.50.0
  - @memberjunction/ai-llamacpp@5.50.0
  - @memberjunction/ai-local-embeddings@5.50.0
  - @memberjunction/ai-minimax@5.50.0
  - @memberjunction/ai-mistral@5.50.0
  - @memberjunction/ai-ollama@5.50.0
  - @memberjunction/ai-openai@5.50.0
  - @memberjunction/ai-openrouter@5.50.0
  - @memberjunction/ai-vertex@5.50.0
  - @memberjunction/ai-zhipu@5.50.0
  - @memberjunction/ai-xai@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/esignature-docusign@5.50.0
  - @memberjunction/esignature-dropboxsign@5.50.0
  - @memberjunction/esignature-pandadoc@5.50.0

## 5.49.0

### Patch Changes

- 6c910ef: Dialect-aware query extraction with QuerySQL-triggered re-extraction, PG double-quoted identifier unwrapping in SQL parser, lazy-load QueryEngine in MJQuerySQLEntityServer, and suppress full_access scope probe from API key usage logs
- 1a15bd2: Add the **"Integration Test" `TestType`** — a headless, metadata-driven integration tier that runs the real MJ provider stack (live SQL Server / GraphQL, real cache managers + engines, real entity saves; no browser, no mocks) inside the Testing Framework, focused first on cache-integrity. The standalone `tsx` cache suites in `packages/MJServer/integration-test-scripts/` are graduated into first-class check bundles on one shared registry, so the same definitions run identically via the `npm run test:integration` aggregator **and** via `mj test` / `TestRun` (the `IntegrationTestDriver`) — a single source of truth.

  **New package `@memberjunction/testing-integration`.** Dedicated-process bootstrap that installs an instrumented `LocalCacheManager` as the first caller (`bootstrapIntegrationServer` / `bootstrapIntegrationClient` / `installInstrumentedCacheFirst`, gated by `MJ_INTEGRATION_TEST=1`); the `IntegrationCheckRegistry` + `NamedCheck` contract; the `InstrumentedLocalStorageProvider` / `UniqueFilter` / `TestRunner` / `ai-verify` proof primitives; and the `IntegrationTestDriver` (`@RegisterClass(BaseTestDriver, 'IntegrationTestDriver')`), which dispatches a Test's configured bundles against one bootstrapped context and maps each check to an `OracleResult`. `@memberjunction/testing-cli`'s run/suite commands install the instrumented cache first under `MJ_INTEGRATION_TEST=1` (byte-for-byte unchanged otherwise); the old `lib/harness.ts` becomes a thin re-export shim. The pre-built `@memberjunction/server-bootstrap` class-registration manifest is regenerated (and the package gains a `@memberjunction/testing-integration` dependency) so `IntegrationTestDriver` is registered in-process and survives tree-shaking.

  **Graduated check bundles (single source of truth).** Every standalone suite is now a thin dispatcher of a registry bundle with a metadata `Test` record (IT01–IT23) joined to an "Integration Tests" suite:
  - **Deterministic server:** `server-cache` (S1–S31), `runquery-cache`, `dataset-cache`, `aggregates-cache` (AGG1–3), `record-process`, `record-process-facade`, `scheduled-jobs`, `field-rules-bulk-update`, `remote-operations`, `ai-skills`, `api-keys`, `predictive-studio` seams, `rls-isolation` (RLS1–RLS10 — the two overlapping RLS implementations were merged into one canonical bundle), plus the final three graduated in this pass: `lists` (LS1–3, keyset pagination), `open-app-teardown` (OAT1–2, the FK-graph cascade + link-less Application cleanup — adds a `@memberjunction/open-app-engine` dependency), and `user-routines` (UR1–16, the entity servers + dispatcher end-to-end).
  - **Deterministic client** (needs a live MJAPI; skips cleanly otherwise): `remote-op-wire-progress` (the client bootstrap now derives a `ws(s)://` subscription URL from the HTTP endpoint so the RO-3 progress WebSocket actually connects — it previously passed an empty `wsurl` and threw `Invalid URL` the moment a live MJAPI was reachable, so the check could never pass), and `rls-isolation-client` (RLS7 — the client smart-cache companion to `rls-isolation`, now given its own seeded-Skip IT record instead of being a driver-only orphan).
  - **Live-model** (`RUN_AGENT_TESTS`): `prompt-runner`, `agent-runner`, `concurrent`, `remote-op-ai-authoring`.

  **tsx↔metadata sibling parity is now enforced.** The check logic lives once in a registry bundle; its two "siblings" are a `tsx` dispatcher script and a metadata `Test` record — both thin pointers. A new `sibling-parity.test.ts` drift-check (unit test) fails the build if any registered bundle is missing a dispatcher or an IT record, or if either points at a non-existent bundle (a small, reasoned `NO_TSX_DISPATCHER` allowlist covers deliberately driver/MJAPI-only bundles like `rls-isolation-client`). Backed by a new `IntegrationCheckRegistry.GetBundleNames()`; the coverage-loss guard was extended to the three new bundles. This closed the last three un-graduated `tsx` suites and the one registry-only bundle so all bundles now have both siblings.

  **Tiering & gating.** A single tier model (`tiers.ts`: `deterministic` | `mutation` | `live-model`, with `IsTierEnabled()` reading `RUN_MUTATION_TESTS` / `RUN_AGENT_TESTS`) is honored identically by the aggregator and the driver, so a flag skip-passes the same way on both paths.

  **Engine-level fixture lifecycle.** A per-bundle `BundleLifecycle` (Setup → run → Teardown in FK-safe order) plus suite-scoped `SuiteFixtureContext` (`@memberjunction/testing-engine-base`) with additive `BaseTestDriver.SetupSuite()` / `TeardownSuite()` hooks; `TestEngine.RunSuite` guarantees teardown + run-status update in a `finally` (pass / fail / thrown `Execute` / timeout), and a thrown `Execute` now resolves to a `Status='Error'` `TestRun` instead of wedging `'Running'`. Mutating suites self-clean identically on both front-ends.

  **RLS / multi-user cache isolation.** New version-controlled seed metadata — a purpose-built **"Integration Test: RLS Scoped Reader"** role (scoped read on `MJ: AI Agent Runs` via `UserID = '{{UserID}}'` and nothing else) plus three inert, login-less test accounts — so the strongest RLS checks (fingerprint divergence / server-superset no-cross-serve / live no-leak) **execute for real** instead of skipping on an admin-only DB. Accounts are `Type='User'`, no auth linkage, clearly named, safe to delete. **The test-only integration records — the IT01–IT23 Tests, the integration suite, AND these RLS principals — live in a dedicated optional sibling root `metadata-optional/integration-test/`, NOT the default-pushed `metadata/` tree**, so none of it (least of all the synthetic `IsActive` accounts) ever reaches a production DB that only syncs `metadata/`. (The inert `Integration Test` TestType definition stays in normal `metadata/test-types/` — it's just a type row, no data or security surface — and the IT records `@lookup` it by name.) Seed the optional records with `mj sync push --dir=metadata-optional/integration-test`; the RLS checks skip-as-pass (with the exact push command logged) when absent.

  **Dashboard legibility.** The custom `MJ: Test Runs` form's `getCheckResults()` now reads `ResultDetails` as the bare `OracleResult[]` the engine actually writes (fixing per-check rendering for all engine runs; mapping extracted into an Angular-free, unit-tested `test-run-checks.ts`), and the runs view binds `<mj-execution-context>` to the run's machine/CI fields. The Test Run dialog's "Execution Failed" banner no longer renders empty — a `failureMessage` getter falls back through top-level `errorMessage` → a synthesized per-test summary → the single test's message → a generic note (applies to every TestType).

  **CI / release gate.** New `run-all.ts` aggregator + root `npm run test:integration` spawn each deterministic server suite in its own process (so each owns `LocalCacheManager.Initialize` as first caller) and collapse the per-suite `0/1/2` exit codes into one. The deterministic SQL Server tier is a blocking PR gate.

  **Cross-platform & cross-server seams.** `DbConfig` gains a `Platform` field (`DB_PLATFORM` ∈ {sqlserver, postgresql}, default sqlserver) and `bootstrapIntegrationServer` dispatches accordingly (the PG path ships behind the tracked PG user-cache prerequisite; no PG CI lane yet). A `RUN_CROSS_SERVER=1` spec proves a `Save()` in one MJAPI invalidates a cached read in a second sharing one DB + Redis.

  **RunView cache-layer fixes (`@memberjunction/core`).** Four real bugs the new suites surfaced, fixed in `localCacheManager.ts` + `providerBase.ts`:
  - **SECURITY:** the cache-hit path returned _before_ the DB provider's read-permission gate, so a user lacking `CanRead` could be served rows a permitted user had warmed (an observed cross-user data leak). `PreRunView` and the `RunViews` batch now skip the cache when the user lacks read permission on the entity, falling through to the DB path's proper denial (server-cache S31).
  - **SECURITY:** closed the **ViewID-only** variant of that bypass. The S31 gate keys off the entity resolved from `params.EntityName`; a `ViewID`/`ViewName`-only request (the Explorer-standard saved-view shape) resolved no entity there, so a read-denied user could still hit a slot a permitted user warmed for the same ViewID. `ProviderBase.cacheDeniedForViewOnlyRequest` (both cache paths) now resolves `ViewEntity` synchronously and applies the `CanRead` gate, or **fails closed** for a `ViewID`/`ViewName`-only request whose entity is only known after the async view lookup the cache-hit path skips. This also closes the RLS cross-serve for view-by-ID (two differently-scoped users no longer share a ViewID slot). Pinned by `providerBase.viewOnlyCacheGate.test.ts` + integration check server-cache **S31b** (**operators: prioritize this upgrade — S31 + S31b are both data-leak fixes**).
  - **SECURITY:** a **stored view's identity** now participates in the RunView cache fingerprint (`vw:` segment). A saved view carries its own server-side `WhereClause` that is not reflected in `params.ExtraFilter`, so a filtered view and a plain unfiltered read of the same entity previously produced identical fingerprints and cross-served — the view was handed the unfiltered slot and returned rows _outside its own WhereClause_. Keyed by ViewID / ViewName / ViewEntity PK, appended only when a view identifier is present → plain entity+filter fingerprints stay byte-identical, no cache invalidation (server-cache S29).
  - **`IgnoreMaxRows`** now participates in the RunView cache fingerprint, so an `IgnoreMaxRows` request no longer collides with (and is served) the capped slot for the same entity. Appended only when true → existing fingerprints stay byte-identical, no cache invalidation (server-cache S28).
  - **`AggregateResults`** are remapped to the caller's requested order on a cache hit; the aggregate fingerprint is order-insensitive by design, so a reordered request must not inherit the warming caller's order (aggregates-cache AGG3).

  **Review-response hardening (PR #3020).** Beyond S31b above: a lifecycle bundle's `Setup` and `Teardown` now run inside ONE `try/finally` on both front-ends (driver + tsx dispatchers), and every mutating fixture publishes its handle up-front + populates it as records are created — so a mid-`Setup` crash still tears down whatever was created instead of orphaning it (`runquery-cache` aligned to the shared lifecycle pattern). A single hung check is now bounded by the remaining run budget (a per-check race) instead of running past the driver timeout forever. The integration CI gate's trigger surface was widened (`migrations/**`, the `metadata-optional/**` root, `mj.config.cjs`/`tsconfig*`/`turbo.json`) and given a `push:` backstop mirroring the unit-test gate; the non-`Active` suite-membership exclusion is now surfaced with a concise always-on log; the testing CLI fails fast when it cannot install the instrumented cache first; and the sibling-parity drift-check was extended to cover the `run-all.ts` aggregator wiring and suite-join membership. `mj sync push` now honors `MJ_MIGRATION_REQUEST_TIMEOUT` (MetadataSync's env-driven config defaults, mirroring MJCLI) so the CI metadata push gets the same cold-server request-timeout headroom as `mj migrate` — mssql's 15s default could otherwise abort the push mid-transaction under embedding-on-save + engine-load latency on a cold runner.

  One related cache gap is **deliberately deferred** and documented in-check as a self-healing skip-as-pass: cross-entity **denormalization** invalidation (server-cache S30) — renaming a parent record does not invalidate cached child rows that denormalize its name, because invalidation keys on the changed entity, not on dependent entities. Fixing it requires fanning invalidation out to dependent entities (a broad, higher-risk change), tracked separately; the check re-arms automatically once that lands.

  All changes are additive / back-compat. Verified live against `mj_integrations` via both the `tsx` scripts and the `IntegrationTestDriver` (server-cache 31/31 with `RUN_MUTATION_TESTS`, aggregates-cache 3/3, rls-isolation 9/9; MJCore unit tests 1484/1484, testing-integration 145/145, testing-engine 45/45, testing-cli 23/23); golden-equivalence (`scripts/integration-golden-diff.mjs`) enforces no coverage loss between the two front-ends.

- e945700: Fix a null-dereference crash when a `RunView` with `ResultType: 'entity_object'` (or a `Fields` projection) materializes an entity whose registered class cannot be constructed in the current runtime context — for example a server-only `*EntityServer` subclass instantiated inside a client/GraphQL process, where its constructor intentionally throws. `ProviderBase.GetEntityObject` now falls back to the generic `BaseEntity` (the same class a context without that subclass registered — a real browser client — resolves), and `TransformSimpleObjectToEntityObject` emits a clear, actionable error instead of dereferencing `null.constructor`. Surfaced by a client-first integration RunView sweep across all entities. Also corrects the ServerBootstrap class-registration manifest count constant (975 → 976) to match the actual registration array length.
- Updated dependencies [486b276]
- Updated dependencies [5e93c10]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [0e52ff6]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [3d0255b]
- Updated dependencies [243523e]
- Updated dependencies [88d707b]
- Updated dependencies [7af258e]
- Updated dependencies [ea945da]
- Updated dependencies [7db8ef5]
- Updated dependencies [a7733a9]
- Updated dependencies [3b23275]
- Updated dependencies [505c8b5]
- Updated dependencies [693973b]
- Updated dependencies [ebe5b88]
- Updated dependencies [6c910ef]
- Updated dependencies [88d707b]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [f1ab36f]
- Updated dependencies [4a03c37]
- Updated dependencies [38c69a6]
- Updated dependencies [7d6e8fb]
- Updated dependencies [b64efd1]
- Updated dependencies [d23aa89]
- Updated dependencies [b52ffa8]
- Updated dependencies [de86aa5]
- Updated dependencies [85575cf]
- Updated dependencies [9fb3fda]
- Updated dependencies [5473e9a]
- Updated dependencies [3355951]
- Updated dependencies [9e2278c]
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
- Updated dependencies [b5a8e3f]
- Updated dependencies [9d6e3d9]
- Updated dependencies [78a5e44]
  - @memberjunction/codegen-lib@5.49.0
  - @memberjunction/server@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/testing-integration@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/communication-sendgrid@5.49.0
  - @memberjunction/communication-ms-graph@5.49.0
  - @memberjunction/scheduling-engine@5.49.0
  - @memberjunction/core-actions@5.49.0
  - @memberjunction/auth-providers@5.49.0
  - @memberjunction/ai-cohere@5.49.0
  - @memberjunction/ai-gemini@5.49.0
  - @memberjunction/ai-mistral@5.49.0
  - @memberjunction/ai-azure@5.49.0
  - @memberjunction/ai-bedrock@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/testing-engine@5.49.0
  - @memberjunction/ai-anthropic@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/ai-cerebras@5.49.0
  - @memberjunction/ai-fireworks@5.49.0
  - @memberjunction/ai-groq@5.49.0
  - @memberjunction/ai-inception@5.49.0
  - @memberjunction/ai-lmstudio@5.49.0
  - @memberjunction/ai-ollama@5.49.0
  - @memberjunction/ai-openai@5.49.0
  - @memberjunction/predictive-studio@5.49.0
  - @memberjunction/ai-xai@5.49.0
  - @memberjunction/ai-huggingface@5.49.0
  - @memberjunction/ai-vectors-pinecone@5.49.0
  - @memberjunction/search-engine@5.49.0
  - @memberjunction/templates@5.49.0
  - @memberjunction/ai-agent-manager@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/database-designer-actions@5.49.0
  - @memberjunction/database-designer-core@5.49.0
  - @memberjunction/ai-form-builder@5.49.0
  - @memberjunction/tag-engine-base@5.49.0
  - @memberjunction/computer-use-engine@5.49.0
  - @memberjunction/ai-recommendations-rex@5.49.0
  - @memberjunction/ai-bridge-livekit@5.49.0
  - @memberjunction/ai-bridge-ringcentral@5.49.0
  - @memberjunction/ai-bridge-teams@5.49.0
  - @memberjunction/ai-bridge-twilio@5.49.0
  - @memberjunction/ai-bridge-vonage@5.49.0
  - @memberjunction/ai-bridge-server@5.49.0
  - @memberjunction/remote-browser-selfhost@5.49.0
  - @memberjunction/remote-browser-server@5.49.0
  - @memberjunction/ai-reranker@5.49.0
  - @memberjunction/ai-vector-dupe@5.49.0
  - @memberjunction/ai-vectors-memory@5.49.0
  - @memberjunction/ai-vectors-qdrant@5.49.0
  - @memberjunction/ai-vectors-sqlserver@5.49.0
  - @memberjunction/ai-vectors-pgvector@5.49.0
  - @memberjunction/actions-apollo@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/actions-bizapps-accounting@5.49.0
  - @memberjunction/actions-bizapps-crm@5.49.0
  - @memberjunction/actions-bizapps-formbuilders@5.49.0
  - @memberjunction/actions-bizapps-lms@5.49.0
  - @memberjunction/actions-bizapps-social@5.49.0
  - @memberjunction/actions-content-autotag@5.49.0
  - @memberjunction/action-runtime-host@5.49.0
  - @memberjunction/archiving-action@5.49.0
  - @memberjunction/archiving-engine@5.49.0
  - @memberjunction/entity-communications-base@5.49.0
  - @memberjunction/content-autotagging@5.49.0
  - @memberjunction/doc-utils@5.49.0
  - @memberjunction/encryption@5.49.0
  - @memberjunction/external-data-sources@5.49.0
  - @memberjunction/external-data-source-mongodb@5.49.0
  - @memberjunction/external-data-source-mysql@5.49.0
  - @memberjunction/external-data-source-oracle@5.49.0
  - @memberjunction/external-data-source-postgres@5.49.0
  - @memberjunction/external-data-source-sqlserver@5.49.0
  - @memberjunction/external-data-source-snowflake@5.49.0
  - @memberjunction/integration-actions@5.49.0
  - @memberjunction/integration-connectors@5.49.0
  - @memberjunction/data-context-server@5.49.0
  - @memberjunction/queue@5.49.0
  - @memberjunction/storage@5.49.0
  - @memberjunction/messaging-adapters@5.49.0
  - @memberjunction/react-linter@5.49.0
  - @memberjunction/record-comparison@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/scheduling-actions@5.49.0
  - @memberjunction/scheduling-engine-base@5.49.0
  - @memberjunction/server-extensions-core@5.49.0
  - @memberjunction/esignature@5.49.0
  - @memberjunction/geo-core@5.49.0
  - @memberjunction/ai-assemblyai@5.49.0
  - @memberjunction/ai-blackforestlabs@5.49.0
  - @memberjunction/ai-elevenlabs@5.49.0
  - @memberjunction/ai-heygen@5.49.0
  - @memberjunction/ai-inworld@5.49.0
  - @memberjunction/ai-llamacpp@5.49.0
  - @memberjunction/ai-local-embeddings@5.49.0
  - @memberjunction/ai-minimax@5.49.0
  - @memberjunction/ai-openrouter@5.49.0
  - @memberjunction/ai-vertex@5.49.0
  - @memberjunction/ai-zhipu@5.49.0
  - @memberjunction/esignature-docusign@5.49.0
  - @memberjunction/esignature-dropboxsign@5.49.0
  - @memberjunction/esignature-pandadoc@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0

## 5.48.0

### Minor Changes

- c20723a: Add a self-hosted **HuggingFace speech-to-speech** realtime (voice) provider, sitting side-by-side with the cloud realtime providers (OpenAI, Gemini, ElevenLabs, AssemblyAI) with no host changes. It treats HuggingFace's open-source VAD → STT → LLM → TTS stack (in its OpenAI-Realtime-compatible `/v1/realtime` mode) as a `Realtime` model — private-by-design (audio never leaves owned infrastructure), cost-free, and component-swappable.

  Because the endpoint is self-hosted, the shipped client-direct audio topology runs through a new provider-agnostic **MJAPI realtime proxy**: the driver mints a one-time ticket into a shared `RealtimeProxyRegistry` (`@memberjunction/ai`) and hands the browser a `wss://<mjapi-public>/realtime-proxy?ticket=…` URL, so the internal endpoint + auth never reach the browser and the box needs no browser-facing ingress. Adds the new `@memberjunction/ai-huggingface` driver package, the `HuggingFaceRealtimeClient` (`@memberjunction/ai-realtime-client`), the `RealtimeProxyServer` + single upgrade-router in `@memberjunction/server`, the class-registration manifest entry (`@memberjunction/server-bootstrap`), and the client-load wiring (`@memberjunction/ng-conversations`), plus the `Hugging Face` vendor + `HuggingFace Speech-to-Speech` model metadata (low PowerRank — opt-in). Additive only; endpoint/auth/sample-rate are deployment config.

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [80223ad]
- Updated dependencies [8a88366]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [a94bd16]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/server@5.48.0
  - @memberjunction/codegen-lib@5.48.0
  - @memberjunction/external-data-source-sqlserver@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai-huggingface@5.48.0
  - @memberjunction/core-actions@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/ai-agent-manager@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/database-designer-actions@5.48.0
  - @memberjunction/database-designer-core@5.48.0
  - @memberjunction/ai-form-builder@5.48.0
  - @memberjunction/tag-engine-base@5.48.0
  - @memberjunction/computer-use-engine@5.48.0
  - @memberjunction/predictive-studio@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-recommendations-rex@5.48.0
  - @memberjunction/ai-bridge-livekit@5.48.0
  - @memberjunction/ai-bridge-ringcentral@5.48.0
  - @memberjunction/ai-bridge-teams@5.48.0
  - @memberjunction/ai-bridge-twilio@5.48.0
  - @memberjunction/ai-bridge-vonage@5.48.0
  - @memberjunction/ai-bridge-server@5.48.0
  - @memberjunction/remote-browser-selfhost@5.48.0
  - @memberjunction/remote-browser-server@5.48.0
  - @memberjunction/ai-reranker@5.48.0
  - @memberjunction/ai-vector-dupe@5.48.0
  - @memberjunction/ai-vectors-memory@5.48.0
  - @memberjunction/ai-vectors-pinecone@5.48.0
  - @memberjunction/ai-vectors-qdrant@5.48.0
  - @memberjunction/ai-vectors-sqlserver@5.48.0
  - @memberjunction/ai-vectors-pgvector@5.48.0
  - @memberjunction/actions-apollo@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions-bizapps-accounting@5.48.0
  - @memberjunction/actions-bizapps-crm@5.48.0
  - @memberjunction/actions-bizapps-formbuilders@5.48.0
  - @memberjunction/actions-bizapps-lms@5.48.0
  - @memberjunction/actions-bizapps-social@5.48.0
  - @memberjunction/actions-content-autotag@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/action-runtime-host@5.48.0
  - @memberjunction/archiving-action@5.48.0
  - @memberjunction/archiving-engine@5.48.0
  - @memberjunction/auth-providers@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/entity-communications-base@5.48.0
  - @memberjunction/communication-ms-graph@5.48.0
  - @memberjunction/communication-sendgrid@5.48.0
  - @memberjunction/content-autotagging@5.48.0
  - @memberjunction/doc-utils@5.48.0
  - @memberjunction/encryption@5.48.0
  - @memberjunction/external-data-sources@5.48.0
  - @memberjunction/external-data-source-mongodb@5.48.0
  - @memberjunction/external-data-source-mysql@5.48.0
  - @memberjunction/external-data-source-oracle@5.48.0
  - @memberjunction/external-data-source-postgres@5.48.0
  - @memberjunction/external-data-source-snowflake@5.48.0
  - @memberjunction/integration-actions@5.48.0
  - @memberjunction/integration-connectors@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/data-context-server@5.48.0
  - @memberjunction/queue@5.48.0
  - @memberjunction/storage@5.48.0
  - @memberjunction/messaging-adapters@5.48.0
  - @memberjunction/react-linter@5.48.0
  - @memberjunction/record-comparison@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/scheduling-actions@5.48.0
  - @memberjunction/scheduling-engine-base@5.48.0
  - @memberjunction/scheduling-engine@5.48.0
  - @memberjunction/search-engine@5.48.0
  - @memberjunction/server-extensions-core@5.48.0
  - @memberjunction/templates@5.48.0
  - @memberjunction/testing-engine@5.48.0
  - @memberjunction/esignature@5.48.0
  - @memberjunction/geo-core@5.48.0
  - @memberjunction/ai-anthropic@5.48.0
  - @memberjunction/ai-assemblyai@5.48.0
  - @memberjunction/ai-azure@5.48.0
  - @memberjunction/ai-bedrock@5.48.0
  - @memberjunction/ai-betty-bot@5.48.0
  - @memberjunction/ai-blackforestlabs@5.48.0
  - @memberjunction/ai-cerebras@5.48.0
  - @memberjunction/ai-cohere@5.48.0
  - @memberjunction/ai-elevenlabs@5.48.0
  - @memberjunction/ai-fireworks@5.48.0
  - @memberjunction/ai-gemini@5.48.0
  - @memberjunction/ai-groq@5.48.0
  - @memberjunction/ai-heygen@5.48.0
  - @memberjunction/ai-inception@5.48.0
  - @memberjunction/ai-inworld@5.48.0
  - @memberjunction/ai-lmstudio@5.48.0
  - @memberjunction/ai-llamacpp@5.48.0
  - @memberjunction/ai-local-embeddings@5.48.0
  - @memberjunction/ai-minimax@5.48.0
  - @memberjunction/ai-mistral@5.48.0
  - @memberjunction/ai-ollama@5.48.0
  - @memberjunction/ai-openai@5.48.0
  - @memberjunction/ai-openrouter@5.48.0
  - @memberjunction/ai-vertex@5.48.0
  - @memberjunction/ai-zhipu@5.48.0
  - @memberjunction/ai-xai@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/esignature-docusign@5.48.0
  - @memberjunction/esignature-dropboxsign@5.48.0
  - @memberjunction/esignature-pandadoc@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [92ecbf8]
- Updated dependencies [f4dce92]
- Updated dependencies [46a06ac]
  - @memberjunction/core@5.47.0
  - @memberjunction/codegen-lib@5.47.0
  - @memberjunction/predictive-studio@5.47.0
  - @memberjunction/ai-agent-manager@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/database-designer-actions@5.47.0
  - @memberjunction/database-designer-core@5.47.0
  - @memberjunction/ai-form-builder@5.47.0
  - @memberjunction/tag-engine-base@5.47.0
  - @memberjunction/computer-use-engine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-recommendations-rex@5.47.0
  - @memberjunction/ai-bridge-livekit@5.47.0
  - @memberjunction/ai-bridge-ringcentral@5.47.0
  - @memberjunction/ai-bridge-teams@5.47.0
  - @memberjunction/ai-bridge-twilio@5.47.0
  - @memberjunction/ai-bridge-vonage@5.47.0
  - @memberjunction/ai-bridge-server@5.47.0
  - @memberjunction/remote-browser-selfhost@5.47.0
  - @memberjunction/remote-browser-server@5.47.0
  - @memberjunction/ai-reranker@5.47.0
  - @memberjunction/ai-vector-dupe@5.47.0
  - @memberjunction/ai-vectors-memory@5.47.0
  - @memberjunction/ai-vectors-pinecone@5.47.0
  - @memberjunction/ai-vectors-qdrant@5.47.0
  - @memberjunction/ai-vectors-sqlserver@5.47.0
  - @memberjunction/ai-vectors-pgvector@5.47.0
  - @memberjunction/actions-apollo@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions-bizapps-accounting@5.47.0
  - @memberjunction/actions-bizapps-crm@5.47.0
  - @memberjunction/actions-bizapps-formbuilders@5.47.0
  - @memberjunction/actions-bizapps-lms@5.47.0
  - @memberjunction/actions-bizapps-social@5.47.0
  - @memberjunction/actions-content-autotag@5.47.0
  - @memberjunction/core-actions@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/action-runtime-host@5.47.0
  - @memberjunction/archiving-action@5.47.0
  - @memberjunction/archiving-engine@5.47.0
  - @memberjunction/auth-providers@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/entity-communications-base@5.47.0
  - @memberjunction/communication-ms-graph@5.47.0
  - @memberjunction/communication-sendgrid@5.47.0
  - @memberjunction/content-autotagging@5.47.0
  - @memberjunction/doc-utils@5.47.0
  - @memberjunction/encryption@5.47.0
  - @memberjunction/external-data-sources@5.47.0
  - @memberjunction/external-data-source-mongodb@5.47.0
  - @memberjunction/external-data-source-mysql@5.47.0
  - @memberjunction/external-data-source-oracle@5.47.0
  - @memberjunction/external-data-source-postgres@5.47.0
  - @memberjunction/external-data-source-sqlserver@5.47.0
  - @memberjunction/external-data-source-snowflake@5.47.0
  - @memberjunction/integration-actions@5.47.0
  - @memberjunction/integration-connectors@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/data-context-server@5.47.0
  - @memberjunction/queue@5.47.0
  - @memberjunction/server@5.47.0
  - @memberjunction/storage@5.47.0
  - @memberjunction/messaging-adapters@5.47.0
  - @memberjunction/react-linter@5.47.0
  - @memberjunction/record-comparison@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/scheduling-actions@5.47.0
  - @memberjunction/scheduling-engine-base@5.47.0
  - @memberjunction/scheduling-engine@5.47.0
  - @memberjunction/search-engine@5.47.0
  - @memberjunction/server-extensions-core@5.47.0
  - @memberjunction/templates@5.47.0
  - @memberjunction/testing-engine@5.47.0
  - @memberjunction/esignature@5.47.0
  - @memberjunction/geo-core@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/esignature-docusign@5.47.0
  - @memberjunction/esignature-dropboxsign@5.47.0
  - @memberjunction/esignature-pandadoc@5.47.0
  - @memberjunction/ai-anthropic@5.47.0
  - @memberjunction/ai-assemblyai@5.47.0
  - @memberjunction/ai-azure@5.47.0
  - @memberjunction/ai-bedrock@5.47.0
  - @memberjunction/ai-betty-bot@5.47.0
  - @memberjunction/ai-blackforestlabs@5.47.0
  - @memberjunction/ai-cerebras@5.47.0
  - @memberjunction/ai-cohere@5.47.0
  - @memberjunction/ai-elevenlabs@5.47.0
  - @memberjunction/ai-fireworks@5.47.0
  - @memberjunction/ai-gemini@5.47.0
  - @memberjunction/ai-groq@5.47.0
  - @memberjunction/ai-heygen@5.47.0
  - @memberjunction/ai-inception@5.47.0
  - @memberjunction/ai-inworld@5.47.0
  - @memberjunction/ai-lmstudio@5.47.0
  - @memberjunction/ai-llamacpp@5.47.0
  - @memberjunction/ai-local-embeddings@5.47.0
  - @memberjunction/ai-minimax@5.47.0
  - @memberjunction/ai-mistral@5.47.0
  - @memberjunction/ai-ollama@5.47.0
  - @memberjunction/ai-openai@5.47.0
  - @memberjunction/ai-openrouter@5.47.0
  - @memberjunction/ai-vertex@5.47.0
  - @memberjunction/ai-zhipu@5.47.0
  - @memberjunction/ai-xai@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/server@5.46.0
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-agent-manager@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/database-designer-actions@5.46.0
  - @memberjunction/database-designer-core@5.46.0
  - @memberjunction/ai-form-builder@5.46.0
  - @memberjunction/tag-engine-base@5.46.0
  - @memberjunction/computer-use-engine@5.46.0
  - @memberjunction/predictive-studio@5.46.0
  - @memberjunction/ai-recommendations-rex@5.46.0
  - @memberjunction/ai-bridge-livekit@5.46.0
  - @memberjunction/ai-bridge-ringcentral@5.46.0
  - @memberjunction/ai-bridge-teams@5.46.0
  - @memberjunction/ai-bridge-twilio@5.46.0
  - @memberjunction/ai-bridge-vonage@5.46.0
  - @memberjunction/ai-bridge-server@5.46.0
  - @memberjunction/remote-browser-selfhost@5.46.0
  - @memberjunction/remote-browser-server@5.46.0
  - @memberjunction/ai-reranker@5.46.0
  - @memberjunction/ai-vector-dupe@5.46.0
  - @memberjunction/ai-vectors-memory@5.46.0
  - @memberjunction/ai-vectors-pinecone@5.46.0
  - @memberjunction/ai-vectors-qdrant@5.46.0
  - @memberjunction/ai-vectors-sqlserver@5.46.0
  - @memberjunction/ai-vectors-pgvector@5.46.0
  - @memberjunction/actions-apollo@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions-bizapps-accounting@5.46.0
  - @memberjunction/actions-bizapps-crm@5.46.0
  - @memberjunction/actions-bizapps-formbuilders@5.46.0
  - @memberjunction/actions-bizapps-lms@5.46.0
  - @memberjunction/actions-bizapps-social@5.46.0
  - @memberjunction/actions-content-autotag@5.46.0
  - @memberjunction/core-actions@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/action-runtime-host@5.46.0
  - @memberjunction/archiving-action@5.46.0
  - @memberjunction/archiving-engine@5.46.0
  - @memberjunction/auth-providers@5.46.0
  - @memberjunction/codegen-lib@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/entity-communications-base@5.46.0
  - @memberjunction/communication-ms-graph@5.46.0
  - @memberjunction/communication-sendgrid@5.46.0
  - @memberjunction/content-autotagging@5.46.0
  - @memberjunction/doc-utils@5.46.0
  - @memberjunction/encryption@5.46.0
  - @memberjunction/external-data-sources@5.46.0
  - @memberjunction/external-data-source-mongodb@5.46.0
  - @memberjunction/external-data-source-mysql@5.46.0
  - @memberjunction/external-data-source-oracle@5.46.0
  - @memberjunction/external-data-source-postgres@5.46.0
  - @memberjunction/external-data-source-sqlserver@5.46.0
  - @memberjunction/external-data-source-snowflake@5.46.0
  - @memberjunction/integration-actions@5.46.0
  - @memberjunction/integration-connectors@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/data-context-server@5.46.0
  - @memberjunction/queue@5.46.0
  - @memberjunction/storage@5.46.0
  - @memberjunction/messaging-adapters@5.46.0
  - @memberjunction/react-linter@5.46.0
  - @memberjunction/record-comparison@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/scheduling-actions@5.46.0
  - @memberjunction/scheduling-engine-base@5.46.0
  - @memberjunction/scheduling-engine@5.46.0
  - @memberjunction/search-engine@5.46.0
  - @memberjunction/server-extensions-core@5.46.0
  - @memberjunction/templates@5.46.0
  - @memberjunction/testing-engine@5.46.0
  - @memberjunction/esignature@5.46.0
  - @memberjunction/geo-core@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/esignature-docusign@5.46.0
  - @memberjunction/esignature-dropboxsign@5.46.0
  - @memberjunction/esignature-pandadoc@5.46.0
  - @memberjunction/ai-anthropic@5.46.0
  - @memberjunction/ai-assemblyai@5.46.0
  - @memberjunction/ai-azure@5.46.0
  - @memberjunction/ai-bedrock@5.46.0
  - @memberjunction/ai-betty-bot@5.46.0
  - @memberjunction/ai-blackforestlabs@5.46.0
  - @memberjunction/ai-cerebras@5.46.0
  - @memberjunction/ai-cohere@5.46.0
  - @memberjunction/ai-elevenlabs@5.46.0
  - @memberjunction/ai-fireworks@5.46.0
  - @memberjunction/ai-gemini@5.46.0
  - @memberjunction/ai-groq@5.46.0
  - @memberjunction/ai-heygen@5.46.0
  - @memberjunction/ai-inception@5.46.0
  - @memberjunction/ai-inworld@5.46.0
  - @memberjunction/ai-lmstudio@5.46.0
  - @memberjunction/ai-llamacpp@5.46.0
  - @memberjunction/ai-local-embeddings@5.46.0
  - @memberjunction/ai-minimax@5.46.0
  - @memberjunction/ai-mistral@5.46.0
  - @memberjunction/ai-ollama@5.46.0
  - @memberjunction/ai-openai@5.46.0
  - @memberjunction/ai-openrouter@5.46.0
  - @memberjunction/ai-vertex@5.46.0
  - @memberjunction/ai-zhipu@5.46.0
  - @memberjunction/ai-xai@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
- Updated dependencies [00e573c]
- Updated dependencies [1740db3]
- Updated dependencies [108a1d3]
- Updated dependencies [aedfe44]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/server@5.45.1
  - @memberjunction/external-data-sources@5.45.1
  - @memberjunction/external-data-source-sqlserver@5.45.1
  - @memberjunction/external-data-source-mongodb@5.45.1
  - @memberjunction/external-data-source-oracle@5.45.1
  - @memberjunction/external-data-source-postgres@5.45.1
  - @memberjunction/external-data-source-mysql@5.45.1
  - @memberjunction/external-data-source-snowflake@5.45.1
  - @memberjunction/integration-connectors@5.45.1
  - @memberjunction/ai-agent-manager@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/database-designer-core@5.45.1
  - @memberjunction/ai-form-builder@5.45.1
  - @memberjunction/computer-use-engine@5.45.1
  - @memberjunction/predictive-studio@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-reranker@5.45.1
  - @memberjunction/ai-vector-dupe@5.45.1
  - @memberjunction/core-actions@5.45.1
  - @memberjunction/action-runtime-host@5.45.1
  - @memberjunction/codegen-lib@5.45.1
  - @memberjunction/content-autotagging@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/messaging-adapters@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/scheduling-engine@5.45.1
  - @memberjunction/templates@5.45.1
  - @memberjunction/testing-engine@5.45.1
  - @memberjunction/database-designer-actions@5.45.1
  - @memberjunction/ai-vectors-pinecone@5.45.1
  - @memberjunction/communication-ms-graph@5.45.1
  - @memberjunction/queue@5.45.1
  - @memberjunction/search-engine@5.45.1
  - @memberjunction/actions-content-autotag@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/react-linter@5.45.1
  - @memberjunction/tag-engine-base@5.45.1
  - @memberjunction/ai-anthropic@5.45.1
  - @memberjunction/ai-assemblyai@5.45.1
  - @memberjunction/ai-azure@5.45.1
  - @memberjunction/ai-bedrock@5.45.1
  - @memberjunction/ai-betty-bot@5.45.1
  - @memberjunction/ai-blackforestlabs@5.45.1
  - @memberjunction/ai-cerebras@5.45.1
  - @memberjunction/ai-cohere@5.45.1
  - @memberjunction/ai-elevenlabs@5.45.1
  - @memberjunction/ai-fireworks@5.45.1
  - @memberjunction/ai-gemini@5.45.1
  - @memberjunction/ai-groq@5.45.1
  - @memberjunction/ai-heygen@5.45.1
  - @memberjunction/ai-inception@5.45.1
  - @memberjunction/ai-inworld@5.45.1
  - @memberjunction/ai-lmstudio@5.45.1
  - @memberjunction/ai-llamacpp@5.45.1
  - @memberjunction/ai-local-embeddings@5.45.1
  - @memberjunction/ai-minimax@5.45.1
  - @memberjunction/ai-mistral@5.45.1
  - @memberjunction/ai-ollama@5.45.1
  - @memberjunction/ai-openai@5.45.1
  - @memberjunction/ai-openrouter@5.45.1
  - @memberjunction/ai-recommendations-rex@5.45.1
  - @memberjunction/ai-vertex@5.45.1
  - @memberjunction/ai-zhipu@5.45.1
  - @memberjunction/ai-xai@5.45.1
  - @memberjunction/ai-bridge-livekit@5.45.1
  - @memberjunction/ai-bridge-ringcentral@5.45.1
  - @memberjunction/ai-bridge-teams@5.45.1
  - @memberjunction/ai-bridge-twilio@5.45.1
  - @memberjunction/ai-bridge-vonage@5.45.1
  - @memberjunction/ai-bridge-server@5.45.1
  - @memberjunction/remote-browser-selfhost@5.45.1
  - @memberjunction/remote-browser-server@5.45.1
  - @memberjunction/ai-vectors-memory@5.45.1
  - @memberjunction/ai-vectors-qdrant@5.45.1
  - @memberjunction/ai-vectors-sqlserver@5.45.1
  - @memberjunction/ai-vectors-pgvector@5.45.1
  - @memberjunction/actions-apollo@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions-bizapps-accounting@5.45.1
  - @memberjunction/actions-bizapps-crm@5.45.1
  - @memberjunction/actions-bizapps-formbuilders@5.45.1
  - @memberjunction/actions-bizapps-lms@5.45.1
  - @memberjunction/actions-bizapps-social@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/archiving-action@5.45.1
  - @memberjunction/archiving-engine@5.45.1
  - @memberjunction/auth-providers@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/entity-communications-base@5.45.1
  - @memberjunction/communication-sendgrid@5.45.1
  - @memberjunction/doc-utils@5.45.1
  - @memberjunction/encryption@5.45.1
  - @memberjunction/integration-actions@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/data-context-server@5.45.1
  - @memberjunction/storage@5.45.1
  - @memberjunction/record-comparison@5.45.1
  - @memberjunction/scheduling-actions@5.45.1
  - @memberjunction/scheduling-engine-base@5.45.1
  - @memberjunction/server-extensions-core@5.45.1
  - @memberjunction/esignature@5.45.1
  - @memberjunction/esignature-docusign@5.45.1
  - @memberjunction/esignature-dropboxsign@5.45.1
  - @memberjunction/esignature-pandadoc@5.45.1
  - @memberjunction/geo-core@5.45.1

## 5.45.0

### Minor Changes

- b2927f1: Omnibus fixes: (1) skill-granted sub-agent execution — resolveSubAgentByName now resolves from the same runtime-effective set the prompt offers and validation approves (skill activations / subAgentChanges), the resolved entity threads into child dispatch, and execution-time not-found retries are bounded by the shared validation-retry cap with a self-correcting available-sub-agents message (fixes an infinite delegation loop observed live on Research Agent → Infographic Agent); (2) RunView dedup/linger cache write-invalidation on entity events (@memberjunction/core); (3) regenerated class-registration manifests.

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- bc085e0: Add SQL Server, MySQL, and Oracle External Data Source drivers.

  Three new relational drivers, each registered via `@RegisterClass(BaseExternalDataSourceDriver, ...)` and structured like the reference PostgreSQL driver (per-`ExternalDataSource` connection pooling so a single driver instance holds any number of independent connections, secure-by-default transport, auth-retry self-heal, read-only):
  - **`@memberjunction/external-data-source-sqlserver`** (`SQLServerExternalDriver`, node-mssql) — T-SQL: bracket-quoted identifiers, `TOP` / `OFFSET..FETCH` paging, `@named` parameters, `INFORMATION_SCHEMA` + `sys.*` introspection of tables/views/columns/primary keys and foreign keys.
  - **`@memberjunction/external-data-source-mysql`** (`MySQLExternalDriver`, mysql2) — backtick-quoted identifiers, `LIMIT/OFFSET` paging, `?` positional parameters, `INFORMATION_SCHEMA` introspection including foreign keys (referenced table/column read directly from `KEY_COLUMN_USAGE`).
  - **`@memberjunction/external-data-source-oracle`** (`OracleExternalDriver`, node-oracledb in **Thin mode** — no Instant Client required) — double-quoted identifiers, `OFFSET..FETCH` paging, `:named` bind parameters, and `ALL_*` catalog introspection (tables/views/columns/primary keys/foreign keys).

  All three introspect **foreign keys** (composite-key aware) into the schema contract's `Relationships`. Each seeds an `ExternalDataSourceType` row (`metadata/external-data-source-types`) and is registered in the server-bootstrap class manifest. Each ships unit tests (SQL building, FK grouping, and — for MySQL, whose pool is lazy — per-source connection caching) plus an opt-in live integration suite (`RUN_SQLSERVER_INTEGRATION` / `RUN_MYSQL_INTEGRATION` / `RUN_ORACLE_INTEGRATION`) that self-seeds a customers/orders/view fixture (with a FK) and exercises connect, read, projection, filtered paging, view reads, single-record load, parameterized native joins, full introspection, and clean error handling — verified live against SQL Server, MySQL, and Oracle respectively.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [bc085e0]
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
  - @memberjunction/server@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/external-data-sources@5.45.0
  - @memberjunction/codegen-lib@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/external-data-source-sqlserver@5.45.0
  - @memberjunction/external-data-source-mysql@5.45.0
  - @memberjunction/external-data-source-oracle@5.45.0
  - @memberjunction/external-data-source-postgres@5.45.0
  - @memberjunction/external-data-source-snowflake@5.45.0
  - @memberjunction/external-data-source-mongodb@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/scheduling-engine@5.45.0
  - @memberjunction/scheduling-engine-base@5.45.0
  - @memberjunction/ai-agent-manager@5.45.0
  - @memberjunction/database-designer-actions@5.45.0
  - @memberjunction/database-designer-core@5.45.0
  - @memberjunction/ai-form-builder@5.45.0
  - @memberjunction/tag-engine-base@5.45.0
  - @memberjunction/computer-use-engine@5.45.0
  - @memberjunction/predictive-studio@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-recommendations-rex@5.45.0
  - @memberjunction/ai-bridge-livekit@5.45.0
  - @memberjunction/ai-bridge-ringcentral@5.45.0
  - @memberjunction/ai-bridge-teams@5.45.0
  - @memberjunction/ai-bridge-twilio@5.45.0
  - @memberjunction/ai-bridge-vonage@5.45.0
  - @memberjunction/ai-bridge-server@5.45.0
  - @memberjunction/remote-browser-selfhost@5.45.0
  - @memberjunction/remote-browser-server@5.45.0
  - @memberjunction/ai-reranker@5.45.0
  - @memberjunction/ai-vector-dupe@5.45.0
  - @memberjunction/ai-vectors-memory@5.45.0
  - @memberjunction/ai-vectors-pinecone@5.45.0
  - @memberjunction/ai-vectors-qdrant@5.45.0
  - @memberjunction/ai-vectors-sqlserver@5.45.0
  - @memberjunction/ai-vectors-pgvector@5.45.0
  - @memberjunction/actions-apollo@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions-bizapps-accounting@5.45.0
  - @memberjunction/actions-bizapps-crm@5.45.0
  - @memberjunction/actions-bizapps-formbuilders@5.45.0
  - @memberjunction/actions-bizapps-lms@5.45.0
  - @memberjunction/actions-bizapps-social@5.45.0
  - @memberjunction/actions-content-autotag@5.45.0
  - @memberjunction/core-actions@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/action-runtime-host@5.45.0
  - @memberjunction/archiving-action@5.45.0
  - @memberjunction/archiving-engine@5.45.0
  - @memberjunction/auth-providers@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/entity-communications-base@5.45.0
  - @memberjunction/communication-ms-graph@5.45.0
  - @memberjunction/communication-sendgrid@5.45.0
  - @memberjunction/content-autotagging@5.45.0
  - @memberjunction/doc-utils@5.45.0
  - @memberjunction/encryption@5.45.0
  - @memberjunction/integration-actions@5.45.0
  - @memberjunction/integration-connectors@5.45.0
  - @memberjunction/data-context-server@5.45.0
  - @memberjunction/queue@5.45.0
  - @memberjunction/storage@5.45.0
  - @memberjunction/messaging-adapters@5.45.0
  - @memberjunction/react-linter@5.45.0
  - @memberjunction/record-comparison@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/scheduling-actions@5.45.0
  - @memberjunction/search-engine@5.45.0
  - @memberjunction/server-extensions-core@5.45.0
  - @memberjunction/templates@5.45.0
  - @memberjunction/testing-engine@5.45.0
  - @memberjunction/esignature@5.45.0
  - @memberjunction/geo-core@5.45.0
  - @memberjunction/ai-anthropic@5.45.0
  - @memberjunction/ai-assemblyai@5.45.0
  - @memberjunction/ai-azure@5.45.0
  - @memberjunction/ai-bedrock@5.45.0
  - @memberjunction/ai-betty-bot@5.45.0
  - @memberjunction/ai-blackforestlabs@5.45.0
  - @memberjunction/ai-cerebras@5.45.0
  - @memberjunction/ai-cohere@5.45.0
  - @memberjunction/ai-elevenlabs@5.45.0
  - @memberjunction/ai-fireworks@5.45.0
  - @memberjunction/ai-gemini@5.45.0
  - @memberjunction/ai-groq@5.45.0
  - @memberjunction/ai-heygen@5.45.0
  - @memberjunction/ai-inception@5.45.0
  - @memberjunction/ai-inworld@5.45.0
  - @memberjunction/ai-lmstudio@5.45.0
  - @memberjunction/ai-llamacpp@5.45.0
  - @memberjunction/ai-local-embeddings@5.45.0
  - @memberjunction/ai-minimax@5.45.0
  - @memberjunction/ai-mistral@5.45.0
  - @memberjunction/ai-ollama@5.45.0
  - @memberjunction/ai-openai@5.45.0
  - @memberjunction/ai-openrouter@5.45.0
  - @memberjunction/ai-vertex@5.45.0
  - @memberjunction/ai-zhipu@5.45.0
  - @memberjunction/ai-xai@5.45.0
  - @memberjunction/esignature-docusign@5.45.0
  - @memberjunction/esignature-dropboxsign@5.45.0
  - @memberjunction/esignature-pandadoc@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0

## 5.44.0

### Minor Changes

- 6f74b17: Add an LLM/agentic reasoning pass on top of the embedding/vector duplicate-detection pipeline — "vectors filter, reasoning validates". A small/fast LLM judges high-probability vector candidates (Merge / NotDuplicate / Uncertain) to shrink the human-review set, strengthening or weakening the vector score rather than replacing it. Adds a dual-provider reasoning seam (Prompt/Agent), per-entity gating (EnableLLMReasoning, ReasoningThreshold, AutomationLevel), per-candidate verdict/audit columns, the new @memberjunction/record-comparison engine + resolver/client, and an in-place reasoning UI in the duplicates dashboard. Fully back-compat: EnableLLMReasoning defaults to 0, leaving the vector-only path byte-for-byte unchanged.

### Patch Changes

- 89ea055: feat(ai): SupportsBatchEmbeddings + safe default EmbedTexts on BaseEmbeddings; rename GeminiEmbedding2 → GeminiEmbedding

  `BaseEmbeddings.EmbedTexts` is now a concrete dispatcher on a new `SupportsBatchEmbeddings` getter (default `false`): providers with a native batch endpoint return `true` and implement `embedBatch()`; everyone else inherits a safe per-text fallback (`embedPerText` — bounded concurrency, per-text retry-with-backoff, a hard 1:1 count guard, and a graceful empty-on-failure contract) that can never silently collapse a batch into fewer/blended vectors. A provider that claims batch support but doesn't implement `embedBatch()` throws, keeping the flag and the implementation honest.

  Per-text embedding on the fallback path (and in Gemini's own `EmbedTexts`) now retries transient failures with bounded exponential backoff before giving up, so one transient 429/500 among N texts no longer degrades the whole batch — addressing the failure-rate-scales-with-N concern from review.

  The OpenAI, Azure, Cohere, and Mistral embedding providers declare `SupportsBatchEmbeddings = true` and move their array call into `embedBatch()`. This generalizes the `GeminiEmbedding2` batch-collapse fix to the whole embedding layer and prevents the class of bug for any future provider that only implements single-text `EmbedText`.

  Also renames the `GeminiEmbedding2` class (and its `@RegisterClass` key / `DriverClass`) to `GeminiEmbedding` — the class outlives any single model version. The `DriverClass` change is carried by the AI-models metadata (`metadata/ai-models/.ai-models.json`) and the regenerated class-registration manifests in the bootstrap packages; no hand-written migration.

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [a7c1f2f]
- Updated dependencies [d44e430]
- Updated dependencies [e315b2f]
- Updated dependencies [6f74b17]
- Updated dependencies [18b5bf0]
- Updated dependencies [04f7863]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [00997ee]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/server@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/ai-openai@5.44.0
  - @memberjunction/ai-azure@5.44.0
  - @memberjunction/ai-cohere@5.44.0
  - @memberjunction/ai-mistral@5.44.0
  - @memberjunction/ai-gemini@5.44.0
  - @memberjunction/codegen-lib@5.44.0
  - @memberjunction/ai-vector-dupe@5.44.0
  - @memberjunction/ai-vectors-memory@5.44.0
  - @memberjunction/record-comparison@5.44.0
  - @memberjunction/predictive-studio@5.44.0
  - @memberjunction/storage@5.44.0
  - @memberjunction/esignature@5.44.0
  - @memberjunction/auth-providers@5.44.0
  - @memberjunction/ai-agent-manager@5.44.0
  - @memberjunction/database-designer-core@5.44.0
  - @memberjunction/ai-form-builder@5.44.0
  - @memberjunction/core-actions@5.44.0
  - @memberjunction/action-runtime-host@5.44.0
  - @memberjunction/messaging-adapters@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/scheduling-engine@5.44.0
  - @memberjunction/testing-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/computer-use-engine@5.44.0
  - @memberjunction/ai-reranker@5.44.0
  - @memberjunction/content-autotagging@5.44.0
  - @memberjunction/templates@5.44.0
  - @memberjunction/ai-vectors-pinecone@5.44.0
  - @memberjunction/communication-ms-graph@5.44.0
  - @memberjunction/queue@5.44.0
  - @memberjunction/search-engine@5.44.0
  - @memberjunction/database-designer-actions@5.44.0
  - @memberjunction/tag-engine-base@5.44.0
  - @memberjunction/ai-recommendations-rex@5.44.0
  - @memberjunction/ai-bridge-livekit@5.44.0
  - @memberjunction/ai-bridge-server@5.44.0
  - @memberjunction/remote-browser-server@5.44.0
  - @memberjunction/actions-apollo@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions-bizapps-accounting@5.44.0
  - @memberjunction/actions-bizapps-crm@5.44.0
  - @memberjunction/actions-bizapps-formbuilders@5.44.0
  - @memberjunction/actions-bizapps-lms@5.44.0
  - @memberjunction/actions-bizapps-social@5.44.0
  - @memberjunction/actions-content-autotag@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/archiving-engine@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/entity-communications-base@5.44.0
  - @memberjunction/communication-sendgrid@5.44.0
  - @memberjunction/doc-utils@5.44.0
  - @memberjunction/encryption@5.44.0
  - @memberjunction/integration-actions@5.44.0
  - @memberjunction/integration-connectors@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/react-linter@5.44.0
  - @memberjunction/scheduling-actions@5.44.0
  - @memberjunction/scheduling-engine-base@5.44.0
  - @memberjunction/geo-core@5.44.0
  - @memberjunction/remote-browser-selfhost@5.44.0
  - @memberjunction/ai-vectors-qdrant@5.44.0
  - @memberjunction/ai-vectors-sqlserver@5.44.0
  - @memberjunction/ai-vectors-pgvector@5.44.0
  - @memberjunction/archiving-action@5.44.0
  - @memberjunction/data-context-server@5.44.0
  - @memberjunction/server-extensions-core@5.44.0
  - @memberjunction/ai-anthropic@5.44.0
  - @memberjunction/ai-assemblyai@5.44.0
  - @memberjunction/ai-bedrock@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/ai-blackforestlabs@5.44.0
  - @memberjunction/ai-cerebras@5.44.0
  - @memberjunction/ai-elevenlabs@5.44.0
  - @memberjunction/ai-fireworks@5.44.0
  - @memberjunction/ai-groq@5.44.0
  - @memberjunction/ai-heygen@5.44.0
  - @memberjunction/ai-inception@5.44.0
  - @memberjunction/ai-inworld@5.44.0
  - @memberjunction/ai-lmstudio@5.44.0
  - @memberjunction/ai-llamacpp@5.44.0
  - @memberjunction/ai-local-embeddings@5.44.0
  - @memberjunction/ai-minimax@5.44.0
  - @memberjunction/ai-ollama@5.44.0
  - @memberjunction/ai-openrouter@5.44.0
  - @memberjunction/ai-vertex@5.44.0
  - @memberjunction/ai-zhipu@5.44.0
  - @memberjunction/ai-xai@5.44.0
  - @memberjunction/esignature-docusign@5.44.0
  - @memberjunction/esignature-dropboxsign@5.44.0
  - @memberjunction/esignature-pandadoc@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [d94275b]
- Updated dependencies [fe89e68]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [a975e3d]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/codegen-lib@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/record-set-processor@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai-bridge-server@5.43.0
  - @memberjunction/ai-gemini@5.43.0
  - @memberjunction/ai-openai@5.43.0
  - @memberjunction/server@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/react-linter@5.43.0
  - @memberjunction/ai-agent-manager@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/database-designer-actions@5.43.0
  - @memberjunction/database-designer-core@5.43.0
  - @memberjunction/ai-form-builder@5.43.0
  - @memberjunction/tag-engine-base@5.43.0
  - @memberjunction/computer-use-engine@5.43.0
  - @memberjunction/ai-recommendations-rex@5.43.0
  - @memberjunction/ai-bridge-livekit@5.43.0
  - @memberjunction/remote-browser-selfhost@5.43.0
  - @memberjunction/remote-browser-server@5.43.0
  - @memberjunction/ai-reranker@5.43.0
  - @memberjunction/ai-vectors-memory@5.43.0
  - @memberjunction/ai-vectors-pinecone@5.43.0
  - @memberjunction/ai-vectors-qdrant@5.43.0
  - @memberjunction/ai-vectors-sqlserver@5.43.0
  - @memberjunction/ai-vectors-pgvector@5.43.0
  - @memberjunction/actions-apollo@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/actions-bizapps-accounting@5.43.0
  - @memberjunction/actions-bizapps-crm@5.43.0
  - @memberjunction/actions-bizapps-formbuilders@5.43.0
  - @memberjunction/actions-bizapps-lms@5.43.0
  - @memberjunction/actions-bizapps-social@5.43.0
  - @memberjunction/actions-content-autotag@5.43.0
  - @memberjunction/core-actions@5.43.0
  - @memberjunction/action-runtime-host@5.43.0
  - @memberjunction/archiving-action@5.43.0
  - @memberjunction/archiving-engine@5.43.0
  - @memberjunction/auth-providers@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/entity-communications-base@5.43.0
  - @memberjunction/communication-ms-graph@5.43.0
  - @memberjunction/communication-sendgrid@5.43.0
  - @memberjunction/content-autotagging@5.43.0
  - @memberjunction/doc-utils@5.43.0
  - @memberjunction/encryption@5.43.0
  - @memberjunction/integration-actions@5.43.0
  - @memberjunction/integration-connectors@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/data-context-server@5.43.0
  - @memberjunction/queue@5.43.0
  - @memberjunction/storage@5.43.0
  - @memberjunction/messaging-adapters@5.43.0
  - @memberjunction/scheduling-actions@5.43.0
  - @memberjunction/scheduling-engine-base@5.43.0
  - @memberjunction/scheduling-engine@5.43.0
  - @memberjunction/search-engine@5.43.0
  - @memberjunction/server-extensions-core@5.43.0
  - @memberjunction/templates@5.43.0
  - @memberjunction/testing-engine@5.43.0
  - @memberjunction/esignature@5.43.0
  - @memberjunction/geo-core@5.43.0
  - @memberjunction/ai-anthropic@5.43.0
  - @memberjunction/ai-assemblyai@5.43.0
  - @memberjunction/ai-azure@5.43.0
  - @memberjunction/ai-bedrock@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/ai-blackforestlabs@5.43.0
  - @memberjunction/ai-cerebras@5.43.0
  - @memberjunction/ai-cohere@5.43.0
  - @memberjunction/ai-elevenlabs@5.43.0
  - @memberjunction/ai-fireworks@5.43.0
  - @memberjunction/ai-groq@5.43.0
  - @memberjunction/ai-heygen@5.43.0
  - @memberjunction/ai-inception@5.43.0
  - @memberjunction/ai-inworld@5.43.0
  - @memberjunction/ai-lmstudio@5.43.0
  - @memberjunction/ai-llamacpp@5.43.0
  - @memberjunction/ai-local-embeddings@5.43.0
  - @memberjunction/ai-minimax@5.43.0
  - @memberjunction/ai-mistral@5.43.0
  - @memberjunction/ai-ollama@5.43.0
  - @memberjunction/ai-openrouter@5.43.0
  - @memberjunction/ai-vertex@5.43.0
  - @memberjunction/ai-zhipu@5.43.0
  - @memberjunction/ai-xai@5.43.0
  - @memberjunction/esignature-docusign@5.43.0
  - @memberjunction/esignature-dropboxsign@5.43.0
  - @memberjunction/esignature-pandadoc@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0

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

### Patch Changes

- 08c016c: Add `@memberjunction/ai-bridge-livekit-native` — the real native LiveKit room client that wraps `@livekit/rtc-node` behind the `NativeRoomModule` contract `LiveKitNativeMeetingSdk` expects, giving the agent two-way audio (publish the agent's voice + subscribe to per-participant audio for diarized hearing) in a live LiveKit room. `@livekit/rtc-node` is an optionalDependency loaded lazily, so the package builds/tests with no addon (fake-module tests). Also regenerates the pre-built class-registration manifests to include `LoopbackBridge` from `@memberjunction/ai-bridge-server`.
- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [a37bc0c]
- Updated dependencies [3080b58]
- Updated dependencies [e7c2437]
- Updated dependencies [03aa04d]
- Updated dependencies [6a3288b]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [ded7a20]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [8c896c4]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [6520bea]
- Updated dependencies [008f449]
- Updated dependencies [4b9361b]
- Updated dependencies [675b8b8]
- Updated dependencies [5ebf0e9]
- Updated dependencies [4027e6f]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [3ee0f22]
- Updated dependencies [e8be085]
- Updated dependencies [da5a3dd]
- Updated dependencies [34152e1]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/server@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/scheduling-engine@5.42.0
  - @memberjunction/auth-providers@5.42.0
  - @memberjunction/computer-use-engine@5.42.0
  - @memberjunction/remote-browser-server@5.42.0
  - @memberjunction/integration-connectors@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/templates@5.42.0
  - @memberjunction/core-actions@5.42.0
  - @memberjunction/ai-agent-manager@5.42.0
  - @memberjunction/ai-vectors-memory@5.42.0
  - @memberjunction/codegen-lib@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/ai-bridge-livekit@5.42.0
  - @memberjunction/ai-bridge-server@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/archiving-engine@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/record-set-processor@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/database-designer-core@5.42.0
  - @memberjunction/ai-form-builder@5.42.0
  - @memberjunction/action-runtime-host@5.42.0
  - @memberjunction/messaging-adapters@5.42.0
  - @memberjunction/testing-engine@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/ai-reranker@5.42.0
  - @memberjunction/content-autotagging@5.42.0
  - @memberjunction/database-designer-actions@5.42.0
  - @memberjunction/tag-engine-base@5.42.0
  - @memberjunction/ai-recommendations-rex@5.42.0
  - @memberjunction/remote-browser-selfhost@5.42.0
  - @memberjunction/ai-vectors-pinecone@5.42.0
  - @memberjunction/ai-vectors-qdrant@5.42.0
  - @memberjunction/ai-vectors-sqlserver@5.42.0
  - @memberjunction/ai-vectors-pgvector@5.42.0
  - @memberjunction/actions-apollo@5.42.0
  - @memberjunction/actions-bizapps-accounting@5.42.0
  - @memberjunction/actions-bizapps-crm@5.42.0
  - @memberjunction/actions-bizapps-formbuilders@5.42.0
  - @memberjunction/actions-bizapps-lms@5.42.0
  - @memberjunction/actions-bizapps-social@5.42.0
  - @memberjunction/actions-content-autotag@5.42.0
  - @memberjunction/archiving-action@5.42.0
  - @memberjunction/entity-communications-base@5.42.0
  - @memberjunction/communication-ms-graph@5.42.0
  - @memberjunction/communication-sendgrid@5.42.0
  - @memberjunction/doc-utils@5.42.0
  - @memberjunction/encryption@5.42.0
  - @memberjunction/integration-actions@5.42.0
  - @memberjunction/data-context-server@5.42.0
  - @memberjunction/queue@5.42.0
  - @memberjunction/storage@5.42.0
  - @memberjunction/react-linter@5.42.0
  - @memberjunction/scheduling-actions@5.42.0
  - @memberjunction/scheduling-engine-base@5.42.0
  - @memberjunction/search-engine@5.42.0
  - @memberjunction/server-extensions-core@5.42.0
  - @memberjunction/esignature@5.42.0
  - @memberjunction/geo-core@5.42.0
  - @memberjunction/ai-anthropic@5.42.0
  - @memberjunction/ai-assemblyai@5.42.0
  - @memberjunction/ai-azure@5.42.0
  - @memberjunction/ai-bedrock@5.42.0
  - @memberjunction/ai-betty-bot@5.42.0
  - @memberjunction/ai-blackforestlabs@5.42.0
  - @memberjunction/ai-cerebras@5.42.0
  - @memberjunction/ai-cohere@5.42.0
  - @memberjunction/ai-elevenlabs@5.42.0
  - @memberjunction/ai-fireworks@5.42.0
  - @memberjunction/ai-gemini@5.42.0
  - @memberjunction/ai-groq@5.42.0
  - @memberjunction/ai-heygen@5.42.0
  - @memberjunction/ai-inception@5.42.0
  - @memberjunction/ai-inworld@5.42.0
  - @memberjunction/ai-lmstudio@5.42.0
  - @memberjunction/ai-llamacpp@5.42.0
  - @memberjunction/ai-local-embeddings@5.42.0
  - @memberjunction/ai-minimax@5.42.0
  - @memberjunction/ai-mistral@5.42.0
  - @memberjunction/ai-ollama@5.42.0
  - @memberjunction/ai-openai@5.42.0
  - @memberjunction/ai-openrouter@5.42.0
  - @memberjunction/ai-vertex@5.42.0
  - @memberjunction/ai-zhipu@5.42.0
  - @memberjunction/ai-xai@5.42.0
  - @memberjunction/esignature-docusign@5.42.0
  - @memberjunction/esignature-dropboxsign@5.42.0
  - @memberjunction/esignature-pandadoc@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).
- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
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
- Updated dependencies [cb1c102]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/server@5.41.0
  - @memberjunction/codegen-lib@5.41.0
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-xai@5.41.0
  - @memberjunction/scheduling-engine@5.41.0
  - @memberjunction/ai-gemini@5.41.0
  - @memberjunction/ai-cohere@5.41.0
  - @memberjunction/ai-vertex@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/ai-elevenlabs@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-openai@5.41.0
  - @memberjunction/ai-assemblyai@5.41.0
  - @memberjunction/core-actions@5.41.0
  - @memberjunction/remote-browser-server@5.41.0
  - @memberjunction/remote-browser-selfhost@5.41.0
  - @memberjunction/ai-inworld@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-agent-manager@5.41.0
  - @memberjunction/database-designer-actions@5.41.0
  - @memberjunction/database-designer-core@5.41.0
  - @memberjunction/ai-form-builder@5.41.0
  - @memberjunction/tag-engine-base@5.41.0
  - @memberjunction/computer-use-engine@5.41.0
  - @memberjunction/ai-recommendations-rex@5.41.0
  - @memberjunction/ai-reranker@5.41.0
  - @memberjunction/ai-vectors-memory@5.41.0
  - @memberjunction/ai-vectors-pinecone@5.41.0
  - @memberjunction/ai-vectors-qdrant@5.41.0
  - @memberjunction/ai-vectors-sqlserver@5.41.0
  - @memberjunction/ai-vectors-pgvector@5.41.0
  - @memberjunction/actions-apollo@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions-bizapps-accounting@5.41.0
  - @memberjunction/actions-bizapps-crm@5.41.0
  - @memberjunction/actions-bizapps-formbuilders@5.41.0
  - @memberjunction/actions-bizapps-lms@5.41.0
  - @memberjunction/actions-bizapps-social@5.41.0
  - @memberjunction/actions-content-autotag@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/action-runtime-host@5.41.0
  - @memberjunction/archiving-action@5.41.0
  - @memberjunction/archiving-engine@5.41.0
  - @memberjunction/auth-providers@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/entity-communications-base@5.41.0
  - @memberjunction/communication-ms-graph@5.41.0
  - @memberjunction/communication-sendgrid@5.41.0
  - @memberjunction/content-autotagging@5.41.0
  - @memberjunction/doc-utils@5.41.0
  - @memberjunction/encryption@5.41.0
  - @memberjunction/integration-actions@5.41.0
  - @memberjunction/integration-connectors@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/data-context-server@5.41.0
  - @memberjunction/queue@5.41.0
  - @memberjunction/storage@5.41.0
  - @memberjunction/messaging-adapters@5.41.0
  - @memberjunction/react-linter@5.41.0
  - @memberjunction/scheduling-actions@5.41.0
  - @memberjunction/scheduling-engine-base@5.41.0
  - @memberjunction/search-engine@5.41.0
  - @memberjunction/server-extensions-core@5.41.0
  - @memberjunction/templates@5.41.0
  - @memberjunction/testing-engine@5.41.0
  - @memberjunction/esignature@5.41.0
  - @memberjunction/geo-core@5.41.0
  - @memberjunction/ai-anthropic@5.41.0
  - @memberjunction/ai-azure@5.41.0
  - @memberjunction/ai-bedrock@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/ai-blackforestlabs@5.41.0
  - @memberjunction/ai-cerebras@5.41.0
  - @memberjunction/ai-fireworks@5.41.0
  - @memberjunction/ai-groq@5.41.0
  - @memberjunction/ai-heygen@5.41.0
  - @memberjunction/ai-inception@5.41.0
  - @memberjunction/ai-lmstudio@5.41.0
  - @memberjunction/ai-llamacpp@5.41.0
  - @memberjunction/ai-local-embeddings@5.41.0
  - @memberjunction/ai-minimax@5.41.0
  - @memberjunction/ai-mistral@5.41.0
  - @memberjunction/ai-ollama@5.41.0
  - @memberjunction/ai-openrouter@5.41.0
  - @memberjunction/ai-zhipu@5.41.0
  - @memberjunction/esignature-docusign@5.41.0
  - @memberjunction/esignature-dropboxsign@5.41.0
  - @memberjunction/esignature-pandadoc@5.41.0

## 5.40.2

### Patch Changes

- 3da89ef: Add configurable CORS origins and opt-in rate limiting to MJ Server, add client-side permission evaluation for component artifacts, and fix CI publish failures in light-command and db-auto-doc bootstrap
- Updated dependencies [3da89ef]
- Updated dependencies [1131ff9]
- Updated dependencies [da2ee38]
  - @memberjunction/server@5.40.2
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/core-actions@5.40.2
  - @memberjunction/codegen-lib@5.40.2
  - @memberjunction/ai-agent-manager@5.40.2
  - @memberjunction/database-designer-core@5.40.2
  - @memberjunction/ai-form-builder@5.40.2
  - @memberjunction/action-runtime-host@5.40.2
  - @memberjunction/messaging-adapters@5.40.2
  - @memberjunction/scheduling-engine@5.40.2
  - @memberjunction/testing-engine@5.40.2
  - @memberjunction/communication-ms-graph@5.40.2
  - @memberjunction/actions-content-autotag@5.40.2
  - @memberjunction/database-designer-actions@5.40.2
  - @memberjunction/computer-use-engine@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/tag-engine-base@5.40.2
  - @memberjunction/ai-anthropic@5.40.2
  - @memberjunction/ai-azure@5.40.2
  - @memberjunction/ai-bedrock@5.40.2
  - @memberjunction/ai-betty-bot@5.40.2
  - @memberjunction/ai-blackforestlabs@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/ai-cerebras@5.40.2
  - @memberjunction/ai-cohere@5.40.2
  - @memberjunction/ai-elevenlabs@5.40.2
  - @memberjunction/ai-fireworks@5.40.2
  - @memberjunction/ai-gemini@5.40.2
  - @memberjunction/ai-groq@5.40.2
  - @memberjunction/ai-heygen@5.40.2
  - @memberjunction/ai-inception@5.40.2
  - @memberjunction/ai-lmstudio@5.40.2
  - @memberjunction/ai-llamacpp@5.40.2
  - @memberjunction/ai-local-embeddings@5.40.2
  - @memberjunction/ai-minimax@5.40.2
  - @memberjunction/ai-mistral@5.40.2
  - @memberjunction/ai-ollama@5.40.2
  - @memberjunction/ai-openai@5.40.2
  - @memberjunction/ai-openrouter@5.40.2
  - @memberjunction/ai-recommendations-rex@5.40.2
  - @memberjunction/ai-vertex@5.40.2
  - @memberjunction/ai-zhipu@5.40.2
  - @memberjunction/ai-xai@5.40.2
  - @memberjunction/ai-reranker@5.40.2
  - @memberjunction/ai-vectors-memory@5.40.2
  - @memberjunction/ai-vectors-pinecone@5.40.2
  - @memberjunction/ai-vectors-qdrant@5.40.2
  - @memberjunction/ai-vectors-sqlserver@5.40.2
  - @memberjunction/ai-vectors-pgvector@5.40.2
  - @memberjunction/actions-apollo@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions-bizapps-accounting@5.40.2
  - @memberjunction/actions-bizapps-crm@5.40.2
  - @memberjunction/actions-bizapps-formbuilders@5.40.2
  - @memberjunction/actions-bizapps-lms@5.40.2
  - @memberjunction/actions-bizapps-social@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/archiving-action@5.40.2
  - @memberjunction/archiving-engine@5.40.2
  - @memberjunction/auth-providers@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/entity-communications-base@5.40.2
  - @memberjunction/communication-sendgrid@5.40.2
  - @memberjunction/content-autotagging@5.40.2
  - @memberjunction/doc-utils@5.40.2
  - @memberjunction/encryption@5.40.2
  - @memberjunction/integration-actions@5.40.2
  - @memberjunction/integration-connectors@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/data-context-server@5.40.2
  - @memberjunction/queue@5.40.2
  - @memberjunction/storage@5.40.2
  - @memberjunction/react-linter@5.40.2
  - @memberjunction/scheduling-actions@5.40.2
  - @memberjunction/scheduling-engine-base@5.40.2
  - @memberjunction/search-engine@5.40.2
  - @memberjunction/server-extensions-core@5.40.2
  - @memberjunction/templates@5.40.2
  - @memberjunction/esignature@5.40.2
  - @memberjunction/esignature-docusign@5.40.2
  - @memberjunction/esignature-dropboxsign@5.40.2
  - @memberjunction/esignature-pandadoc@5.40.2
  - @memberjunction/geo-core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-manager@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/database-designer-actions@5.40.1
  - @memberjunction/database-designer-core@5.40.1
  - @memberjunction/ai-form-builder@5.40.1
  - @memberjunction/tag-engine-base@5.40.1
  - @memberjunction/computer-use-engine@5.40.1
  - @memberjunction/ai-recommendations-rex@5.40.1
  - @memberjunction/ai-reranker@5.40.1
  - @memberjunction/ai-vectors-memory@5.40.1
  - @memberjunction/ai-vectors-pinecone@5.40.1
  - @memberjunction/ai-vectors-qdrant@5.40.1
  - @memberjunction/ai-vectors-sqlserver@5.40.1
  - @memberjunction/ai-vectors-pgvector@5.40.1
  - @memberjunction/actions-apollo@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions-bizapps-accounting@5.40.1
  - @memberjunction/actions-bizapps-crm@5.40.1
  - @memberjunction/actions-bizapps-formbuilders@5.40.1
  - @memberjunction/actions-bizapps-lms@5.40.1
  - @memberjunction/actions-bizapps-social@5.40.1
  - @memberjunction/actions-content-autotag@5.40.1
  - @memberjunction/core-actions@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/action-runtime-host@5.40.1
  - @memberjunction/archiving-action@5.40.1
  - @memberjunction/archiving-engine@5.40.1
  - @memberjunction/auth-providers@5.40.1
  - @memberjunction/codegen-lib@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/entity-communications-base@5.40.1
  - @memberjunction/communication-ms-graph@5.40.1
  - @memberjunction/communication-sendgrid@5.40.1
  - @memberjunction/content-autotagging@5.40.1
  - @memberjunction/doc-utils@5.40.1
  - @memberjunction/encryption@5.40.1
  - @memberjunction/integration-actions@5.40.1
  - @memberjunction/integration-connectors@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/data-context-server@5.40.1
  - @memberjunction/queue@5.40.1
  - @memberjunction/server@5.40.1
  - @memberjunction/storage@5.40.1
  - @memberjunction/messaging-adapters@5.40.1
  - @memberjunction/react-linter@5.40.1
  - @memberjunction/scheduling-actions@5.40.1
  - @memberjunction/scheduling-engine-base@5.40.1
  - @memberjunction/scheduling-engine@5.40.1
  - @memberjunction/search-engine@5.40.1
  - @memberjunction/server-extensions-core@5.40.1
  - @memberjunction/templates@5.40.1
  - @memberjunction/testing-engine@5.40.1
  - @memberjunction/esignature@5.40.1
  - @memberjunction/geo-core@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/esignature-docusign@5.40.1
  - @memberjunction/esignature-dropboxsign@5.40.1
  - @memberjunction/esignature-pandadoc@5.40.1
  - @memberjunction/ai-anthropic@5.40.1
  - @memberjunction/ai-azure@5.40.1
  - @memberjunction/ai-bedrock@5.40.1
  - @memberjunction/ai-betty-bot@5.40.1
  - @memberjunction/ai-blackforestlabs@5.40.1
  - @memberjunction/ai-cerebras@5.40.1
  - @memberjunction/ai-cohere@5.40.1
  - @memberjunction/ai-elevenlabs@5.40.1
  - @memberjunction/ai-fireworks@5.40.1
  - @memberjunction/ai-gemini@5.40.1
  - @memberjunction/ai-groq@5.40.1
  - @memberjunction/ai-heygen@5.40.1
  - @memberjunction/ai-inception@5.40.1
  - @memberjunction/ai-lmstudio@5.40.1
  - @memberjunction/ai-llamacpp@5.40.1
  - @memberjunction/ai-local-embeddings@5.40.1
  - @memberjunction/ai-minimax@5.40.1
  - @memberjunction/ai-mistral@5.40.1
  - @memberjunction/ai-ollama@5.40.1
  - @memberjunction/ai-openai@5.40.1
  - @memberjunction/ai-openrouter@5.40.1
  - @memberjunction/ai-vertex@5.40.1
  - @memberjunction/ai-zhipu@5.40.1
  - @memberjunction/ai-xai@5.40.1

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
- Updated dependencies [7bbfd62]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [9ddea03]
- Updated dependencies [6ea4de7]
- Updated dependencies [54c9526]
  - @memberjunction/server@5.40.0
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/codegen-lib@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/auth-providers@5.40.0
  - @memberjunction/content-autotagging@5.40.0
  - @memberjunction/core-actions@5.40.0
  - @memberjunction/tag-engine-base@5.40.0
  - @memberjunction/esignature@5.40.0
  - @memberjunction/esignature-docusign@5.40.0
  - @memberjunction/esignature-dropboxsign@5.40.0
  - @memberjunction/esignature-pandadoc@5.40.0
  - @memberjunction/scheduling-engine@5.40.0
  - @memberjunction/ai-agent-manager@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/database-designer-actions@5.40.0
  - @memberjunction/database-designer-core@5.40.0
  - @memberjunction/ai-form-builder@5.40.0
  - @memberjunction/computer-use-engine@5.40.0
  - @memberjunction/ai-recommendations-rex@5.40.0
  - @memberjunction/ai-reranker@5.40.0
  - @memberjunction/ai-vectors-memory@5.40.0
  - @memberjunction/ai-vectors-pinecone@5.40.0
  - @memberjunction/ai-vectors-qdrant@5.40.0
  - @memberjunction/ai-vectors-sqlserver@5.40.0
  - @memberjunction/ai-vectors-pgvector@5.40.0
  - @memberjunction/actions-apollo@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions-bizapps-accounting@5.40.0
  - @memberjunction/actions-bizapps-crm@5.40.0
  - @memberjunction/actions-bizapps-formbuilders@5.40.0
  - @memberjunction/actions-bizapps-lms@5.40.0
  - @memberjunction/actions-bizapps-social@5.40.0
  - @memberjunction/actions-content-autotag@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/action-runtime-host@5.40.0
  - @memberjunction/archiving-action@5.40.0
  - @memberjunction/archiving-engine@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/entity-communications-base@5.40.0
  - @memberjunction/communication-ms-graph@5.40.0
  - @memberjunction/communication-sendgrid@5.40.0
  - @memberjunction/doc-utils@5.40.0
  - @memberjunction/encryption@5.40.0
  - @memberjunction/integration-actions@5.40.0
  - @memberjunction/integration-connectors@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/data-context-server@5.40.0
  - @memberjunction/queue@5.40.0
  - @memberjunction/storage@5.40.0
  - @memberjunction/messaging-adapters@5.40.0
  - @memberjunction/react-linter@5.40.0
  - @memberjunction/scheduling-actions@5.40.0
  - @memberjunction/scheduling-engine-base@5.40.0
  - @memberjunction/search-engine@5.40.0
  - @memberjunction/server-extensions-core@5.40.0
  - @memberjunction/templates@5.40.0
  - @memberjunction/testing-engine@5.40.0
  - @memberjunction/geo-core@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai-anthropic@5.40.0
  - @memberjunction/ai-azure@5.40.0
  - @memberjunction/ai-bedrock@5.40.0
  - @memberjunction/ai-betty-bot@5.40.0
  - @memberjunction/ai-blackforestlabs@5.40.0
  - @memberjunction/ai-cerebras@5.40.0
  - @memberjunction/ai-cohere@5.40.0
  - @memberjunction/ai-elevenlabs@5.40.0
  - @memberjunction/ai-fireworks@5.40.0
  - @memberjunction/ai-gemini@5.40.0
  - @memberjunction/ai-groq@5.40.0
  - @memberjunction/ai-heygen@5.40.0
  - @memberjunction/ai-inception@5.40.0
  - @memberjunction/ai-lmstudio@5.40.0
  - @memberjunction/ai-llamacpp@5.40.0
  - @memberjunction/ai-local-embeddings@5.40.0
  - @memberjunction/ai-minimax@5.40.0
  - @memberjunction/ai-mistral@5.40.0
  - @memberjunction/ai-ollama@5.40.0
  - @memberjunction/ai-openai@5.40.0
  - @memberjunction/ai-openrouter@5.40.0
  - @memberjunction/ai-vertex@5.40.0
  - @memberjunction/ai-zhipu@5.40.0
  - @memberjunction/ai-xai@5.40.0

## 5.39.0

### Patch Changes

- 7dfacc7: Add support for storing and querying embeddings inside the application's own database instead of a separate vector service. `VectorDBBase` gains an `IColocatedVectorHost` adapter (implemented by the PostgreSQL and SQL Server data providers) and a `ColocatedQuery` API; the new `PgVectorColocated` provider does vector + keyword (RRF) search in one statement, and the new `@memberjunction/ai-vectors-sqlserver` package adds a SQL Server 2025 native `VECTOR` provider with sibling-table and entity-column storage modes. `VectorSearchProvider` and `EntityVectorSyncer` route these indexes through the borrowed connection.
- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [7dfacc7]
- Updated dependencies [0bef51b]
- Updated dependencies [a1e2776]
- Updated dependencies [93a99a4]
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
- Updated dependencies [315ff4d]
- Updated dependencies [f1e52fa]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/server@5.39.0
  - @memberjunction/scheduling-engine@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/ai-vectors-pgvector@5.39.0
  - @memberjunction/ai-vectors-sqlserver@5.39.0
  - @memberjunction/search-engine@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/integration-connectors@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/codegen-lib@5.39.0
  - @memberjunction/core-actions@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-gemini@5.39.0
  - @memberjunction/ai-anthropic@5.39.0
  - @memberjunction/ai-azure@5.39.0
  - @memberjunction/ai-bedrock@5.39.0
  - @memberjunction/ai-cerebras@5.39.0
  - @memberjunction/ai-fireworks@5.39.0
  - @memberjunction/ai-groq@5.39.0
  - @memberjunction/ai-openai@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/ai-openrouter@5.39.0
  - @memberjunction/react-linter@5.39.0
  - @memberjunction/computer-use-engine@5.39.0
  - @memberjunction/database-designer-actions@5.39.0
  - @memberjunction/ai-form-builder@5.39.0
  - @memberjunction/actions-apollo@5.39.0
  - @memberjunction/actions-bizapps-accounting@5.39.0
  - @memberjunction/actions-bizapps-crm@5.39.0
  - @memberjunction/actions-bizapps-formbuilders@5.39.0
  - @memberjunction/actions-bizapps-lms@5.39.0
  - @memberjunction/actions-bizapps-social@5.39.0
  - @memberjunction/actions-content-autotag@5.39.0
  - @memberjunction/action-runtime-host@5.39.0
  - @memberjunction/archiving-action@5.39.0
  - @memberjunction/integration-actions@5.39.0
  - @memberjunction/scheduling-actions@5.39.0
  - @memberjunction/ai-agent-manager@5.39.0
  - @memberjunction/database-designer-core@5.39.0
  - @memberjunction/messaging-adapters@5.39.0
  - @memberjunction/testing-engine@5.39.0
  - @memberjunction/tag-engine-base@5.39.0
  - @memberjunction/ai-recommendations-rex@5.39.0
  - @memberjunction/ai-reranker@5.39.0
  - @memberjunction/ai-vectors-memory@5.39.0
  - @memberjunction/ai-vectors-pinecone@5.39.0
  - @memberjunction/ai-vectors-qdrant@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/archiving-engine@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/entity-communications-base@5.39.0
  - @memberjunction/communication-ms-graph@5.39.0
  - @memberjunction/communication-sendgrid@5.39.0
  - @memberjunction/content-autotagging@5.39.0
  - @memberjunction/doc-utils@5.39.0
  - @memberjunction/encryption@5.39.0
  - @memberjunction/data-context-server@5.39.0
  - @memberjunction/queue@5.39.0
  - @memberjunction/storage@5.39.0
  - @memberjunction/scheduling-engine-base@5.39.0
  - @memberjunction/server-extensions-core@5.39.0
  - @memberjunction/templates@5.39.0
  - @memberjunction/geo-core@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/ai-vertex@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/ai-blackforestlabs@5.39.0
  - @memberjunction/ai-cohere@5.39.0
  - @memberjunction/ai-elevenlabs@5.39.0
  - @memberjunction/ai-heygen@5.39.0
  - @memberjunction/ai-inception@5.39.0
  - @memberjunction/ai-lmstudio@5.39.0
  - @memberjunction/ai-llamacpp@5.39.0
  - @memberjunction/ai-local-embeddings@5.39.0
  - @memberjunction/ai-minimax@5.39.0
  - @memberjunction/ai-mistral@5.39.0
  - @memberjunction/ai-ollama@5.39.0
  - @memberjunction/ai-zhipu@5.39.0
  - @memberjunction/ai-xai@5.39.0

## 5.38.0

### Patch Changes

- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [67d6562]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [b2ad244]
- Updated dependencies [275afda]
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
  - @memberjunction/computer-use-engine@5.38.0
  - @memberjunction/testing-engine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/content-autotagging@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/server@5.38.0
  - @memberjunction/codegen-lib@5.38.0
  - @memberjunction/search-engine@5.38.0
  - @memberjunction/core-actions@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/ai-agent-manager@5.38.0
  - @memberjunction/database-designer-core@5.38.0
  - @memberjunction/ai-form-builder@5.38.0
  - @memberjunction/action-runtime-host@5.38.0
  - @memberjunction/messaging-adapters@5.38.0
  - @memberjunction/scheduling-engine@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ai-reranker@5.38.0
  - @memberjunction/templates@5.38.0
  - @memberjunction/ai-vectors-pinecone@5.38.0
  - @memberjunction/communication-ms-graph@5.38.0
  - @memberjunction/queue@5.38.0
  - @memberjunction/database-designer-actions@5.38.0
  - @memberjunction/tag-engine-base@5.38.0
  - @memberjunction/ai-recommendations-rex@5.38.0
  - @memberjunction/ai-vectors-memory@5.38.0
  - @memberjunction/ai-vectors-qdrant@5.38.0
  - @memberjunction/ai-vectors-pgvector@5.38.0
  - @memberjunction/actions-apollo@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions-bizapps-accounting@5.38.0
  - @memberjunction/actions-bizapps-crm@5.38.0
  - @memberjunction/actions-bizapps-formbuilders@5.38.0
  - @memberjunction/actions-bizapps-lms@5.38.0
  - @memberjunction/actions-bizapps-social@5.38.0
  - @memberjunction/actions-content-autotag@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/archiving-action@5.38.0
  - @memberjunction/archiving-engine@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/entity-communications-base@5.38.0
  - @memberjunction/communication-sendgrid@5.38.0
  - @memberjunction/doc-utils@5.38.0
  - @memberjunction/encryption@5.38.0
  - @memberjunction/integration-actions@5.38.0
  - @memberjunction/integration-connectors@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/data-context-server@5.38.0
  - @memberjunction/storage@5.38.0
  - @memberjunction/react-linter@5.38.0
  - @memberjunction/scheduling-actions@5.38.0
  - @memberjunction/scheduling-engine-base@5.38.0
  - @memberjunction/server-extensions-core@5.38.0
  - @memberjunction/geo-core@5.38.0
  - @memberjunction/ai-anthropic@5.38.0
  - @memberjunction/ai-azure@5.38.0
  - @memberjunction/ai-bedrock@5.38.0
  - @memberjunction/ai-betty-bot@5.38.0
  - @memberjunction/ai-blackforestlabs@5.38.0
  - @memberjunction/ai-cerebras@5.38.0
  - @memberjunction/ai-cohere@5.38.0
  - @memberjunction/ai-elevenlabs@5.38.0
  - @memberjunction/ai-fireworks@5.38.0
  - @memberjunction/ai-gemini@5.38.0
  - @memberjunction/ai-groq@5.38.0
  - @memberjunction/ai-heygen@5.38.0
  - @memberjunction/ai-inception@5.38.0
  - @memberjunction/ai-lmstudio@5.38.0
  - @memberjunction/ai-llamacpp@5.38.0
  - @memberjunction/ai-local-embeddings@5.38.0
  - @memberjunction/ai-minimax@5.38.0
  - @memberjunction/ai-mistral@5.38.0
  - @memberjunction/ai-ollama@5.38.0
  - @memberjunction/ai-openai@5.38.0
  - @memberjunction/ai-openrouter@5.38.0
  - @memberjunction/ai-vertex@5.38.0
  - @memberjunction/ai-zhipu@5.38.0
  - @memberjunction/ai-xai@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0

## 5.37.0

### Patch Changes

- 464f30c: Refresh pre-built class registration manifests from a full repo-wide rebuild.
- Updated dependencies [e32f21f]
- Updated dependencies [baf3032]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/core-actions@5.37.0
  - @memberjunction/codegen-lib@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/server@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/actions-content-autotag@5.37.0
  - @memberjunction/ai-agent-manager@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/database-designer-core@5.37.0
  - @memberjunction/computer-use-engine@5.37.0
  - @memberjunction/ai-reranker@5.37.0
  - @memberjunction/action-runtime-host@5.37.0
  - @memberjunction/content-autotagging@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/messaging-adapters@5.37.0
  - @memberjunction/scheduling-engine@5.37.0
  - @memberjunction/templates@5.37.0
  - @memberjunction/testing-engine@5.37.0
  - @memberjunction/database-designer-actions@5.37.0
  - @memberjunction/actions-apollo@5.37.0
  - @memberjunction/actions-bizapps-accounting@5.37.0
  - @memberjunction/actions-bizapps-crm@5.37.0
  - @memberjunction/actions-bizapps-formbuilders@5.37.0
  - @memberjunction/actions-bizapps-lms@5.37.0
  - @memberjunction/actions-bizapps-social@5.37.0
  - @memberjunction/archiving-action@5.37.0
  - @memberjunction/integration-actions@5.37.0
  - @memberjunction/scheduling-actions@5.37.0
  - @memberjunction/tag-engine-base@5.37.0
  - @memberjunction/ai-recommendations-rex@5.37.0
  - @memberjunction/ai-vectors-memory@5.37.0
  - @memberjunction/ai-vectors-pinecone@5.37.0
  - @memberjunction/ai-vectors-qdrant@5.37.0
  - @memberjunction/ai-vectors-pgvector@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/archiving-engine@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/entity-communications-base@5.37.0
  - @memberjunction/communication-ms-graph@5.37.0
  - @memberjunction/communication-sendgrid@5.37.0
  - @memberjunction/doc-utils@5.37.0
  - @memberjunction/encryption@5.37.0
  - @memberjunction/integration-connectors@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/data-context-server@5.37.0
  - @memberjunction/queue@5.37.0
  - @memberjunction/storage@5.37.0
  - @memberjunction/scheduling-engine-base@5.37.0
  - @memberjunction/search-engine@5.37.0
  - @memberjunction/server-extensions-core@5.37.0
  - @memberjunction/geo-core@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai-anthropic@5.37.0
  - @memberjunction/ai-azure@5.37.0
  - @memberjunction/ai-bedrock@5.37.0
  - @memberjunction/ai-betty-bot@5.37.0
  - @memberjunction/ai-blackforestlabs@5.37.0
  - @memberjunction/ai-cerebras@5.37.0
  - @memberjunction/ai-cohere@5.37.0
  - @memberjunction/ai-elevenlabs@5.37.0
  - @memberjunction/ai-fireworks@5.37.0
  - @memberjunction/ai-gemini@5.37.0
  - @memberjunction/ai-groq@5.37.0
  - @memberjunction/ai-heygen@5.37.0
  - @memberjunction/ai-inception@5.37.0
  - @memberjunction/ai-lmstudio@5.37.0
  - @memberjunction/ai-llamacpp@5.37.0
  - @memberjunction/ai-local-embeddings@5.37.0
  - @memberjunction/ai-minimax@5.37.0
  - @memberjunction/ai-mistral@5.37.0
  - @memberjunction/ai-ollama@5.37.0
  - @memberjunction/ai-openai@5.37.0
  - @memberjunction/ai-openrouter@5.37.0
  - @memberjunction/ai-vertex@5.37.0
  - @memberjunction/ai-zhipu@5.37.0
  - @memberjunction/ai-xai@5.37.0

## 5.36.0

### Patch Changes

- 1c0fce9: Section 10 interior chrome pattern applied to every MJ Explorer left-rail shell (Admin × 4, AI Analytics, Knowledge Hub × 4, Testing Explorer, Database Designer, SQL Logging, Dev Tools inspectors, API Keys, App Roles). New shared primitives — `<mj-left-nav>` with optional tree support, two-row `<mj-page-header-interior>`, paired `<mj-page-body-interior>` — replace bespoke per-shell sidebar and chrome implementations across ~25 sub-pages. Chrome slot discipline audit standardizes tab-nav placement, `[meta]` badge content, and `[actions]` ordering across ~65 dashboards; two pre-existing bugs fixed along the way (nested `:has()` SyntaxError that silently hid the interior toolbar row, and an invisible page-header drop shadow).
- Updated dependencies [f29b7c0]
- Updated dependencies [e215af2]
- Updated dependencies [97270c7]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server@5.36.0
  - @memberjunction/codegen-lib@5.36.0
  - @memberjunction/integration-connectors@5.36.0
  - @memberjunction/core-actions@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/actions-content-autotag@5.36.0
  - @memberjunction/ai-agent-manager@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/database-designer-actions@5.36.0
  - @memberjunction/database-designer-core@5.36.0
  - @memberjunction/tag-engine-base@5.36.0
  - @memberjunction/computer-use-engine@5.36.0
  - @memberjunction/ai-recommendations-rex@5.36.0
  - @memberjunction/ai-reranker@5.36.0
  - @memberjunction/actions-apollo@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions-bizapps-accounting@5.36.0
  - @memberjunction/actions-bizapps-crm@5.36.0
  - @memberjunction/actions-bizapps-formbuilders@5.36.0
  - @memberjunction/actions-bizapps-lms@5.36.0
  - @memberjunction/actions-bizapps-social@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/action-runtime-host@5.36.0
  - @memberjunction/archiving-engine@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/entity-communications-base@5.36.0
  - @memberjunction/communication-ms-graph@5.36.0
  - @memberjunction/communication-sendgrid@5.36.0
  - @memberjunction/content-autotagging@5.36.0
  - @memberjunction/doc-utils@5.36.0
  - @memberjunction/encryption@5.36.0
  - @memberjunction/integration-actions@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/queue@5.36.0
  - @memberjunction/storage@5.36.0
  - @memberjunction/messaging-adapters@5.36.0
  - @memberjunction/scheduling-actions@5.36.0
  - @memberjunction/scheduling-engine-base@5.36.0
  - @memberjunction/scheduling-engine@5.36.0
  - @memberjunction/search-engine@5.36.0
  - @memberjunction/templates@5.36.0
  - @memberjunction/testing-engine@5.36.0
  - @memberjunction/geo-core@5.36.0
  - @memberjunction/ai-vectors-memory@5.36.0
  - @memberjunction/ai-vectors-pinecone@5.36.0
  - @memberjunction/ai-vectors-qdrant@5.36.0
  - @memberjunction/ai-vectors-pgvector@5.36.0
  - @memberjunction/archiving-action@5.36.0
  - @memberjunction/data-context-server@5.36.0
  - @memberjunction/server-extensions-core@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai-anthropic@5.36.0
  - @memberjunction/ai-azure@5.36.0
  - @memberjunction/ai-bedrock@5.36.0
  - @memberjunction/ai-betty-bot@5.36.0
  - @memberjunction/ai-blackforestlabs@5.36.0
  - @memberjunction/ai-cerebras@5.36.0
  - @memberjunction/ai-cohere@5.36.0
  - @memberjunction/ai-elevenlabs@5.36.0
  - @memberjunction/ai-fireworks@5.36.0
  - @memberjunction/ai-gemini@5.36.0
  - @memberjunction/ai-groq@5.36.0
  - @memberjunction/ai-heygen@5.36.0
  - @memberjunction/ai-inception@5.36.0
  - @memberjunction/ai-lmstudio@5.36.0
  - @memberjunction/ai-llamacpp@5.36.0
  - @memberjunction/ai-local-embeddings@5.36.0
  - @memberjunction/ai-minimax@5.36.0
  - @memberjunction/ai-mistral@5.36.0
  - @memberjunction/ai-ollama@5.36.0
  - @memberjunction/ai-openai@5.36.0
  - @memberjunction/ai-openrouter@5.36.0
  - @memberjunction/ai-vertex@5.36.0
  - @memberjunction/ai-zhipu@5.36.0
  - @memberjunction/ai-xai@5.36.0

## 5.35.0

### Patch Changes

- c1f1cad: Add pluggable geocoding provider abstraction with Google, Geocod.io, and HERE implementations (expands GeoCodeSource enum and adds provider registry). Polish the Home dashboard pin empty state with a dismissible "Don't show this again" preference persisted via UserInfoEngine, and speed up the Add Pin panel by reading from cached DashboardEngine, UserViewEngine, QueryEngine, and ActionEngineBase singletons instead of firing fresh RunViews on every open, with background pre-warm on home load.
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [77e4782]
- Updated dependencies [32c4a02]
- Updated dependencies [7332992]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [c3f4154]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/geo-core@5.35.0
  - @memberjunction/core-actions@5.35.0
  - @memberjunction/server@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/codegen-lib@5.35.0
  - @memberjunction/ai-gemini@5.35.0
  - @memberjunction/ai-agent-manager@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/database-designer-actions@5.35.0
  - @memberjunction/database-designer-core@5.35.0
  - @memberjunction/tag-engine-base@5.35.0
  - @memberjunction/computer-use-engine@5.35.0
  - @memberjunction/ai-recommendations-rex@5.35.0
  - @memberjunction/ai-reranker@5.35.0
  - @memberjunction/ai-vectors-memory@5.35.0
  - @memberjunction/ai-vectors-pinecone@5.35.0
  - @memberjunction/ai-vectors-qdrant@5.35.0
  - @memberjunction/ai-vectors-pgvector@5.35.0
  - @memberjunction/actions-apollo@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions-bizapps-accounting@5.35.0
  - @memberjunction/actions-bizapps-crm@5.35.0
  - @memberjunction/actions-bizapps-formbuilders@5.35.0
  - @memberjunction/actions-bizapps-lms@5.35.0
  - @memberjunction/actions-bizapps-social@5.35.0
  - @memberjunction/actions-content-autotag@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/action-runtime-host@5.35.0
  - @memberjunction/archiving-action@5.35.0
  - @memberjunction/archiving-engine@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/entity-communications-base@5.35.0
  - @memberjunction/communication-ms-graph@5.35.0
  - @memberjunction/communication-sendgrid@5.35.0
  - @memberjunction/content-autotagging@5.35.0
  - @memberjunction/doc-utils@5.35.0
  - @memberjunction/encryption@5.35.0
  - @memberjunction/integration-actions@5.35.0
  - @memberjunction/integration-connectors@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/data-context-server@5.35.0
  - @memberjunction/queue@5.35.0
  - @memberjunction/storage@5.35.0
  - @memberjunction/messaging-adapters@5.35.0
  - @memberjunction/scheduling-actions@5.35.0
  - @memberjunction/scheduling-engine-base@5.35.0
  - @memberjunction/scheduling-engine@5.35.0
  - @memberjunction/search-engine@5.35.0
  - @memberjunction/server-extensions-core@5.35.0
  - @memberjunction/templates@5.35.0
  - @memberjunction/testing-engine@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai-vertex@5.35.0
  - @memberjunction/ai-anthropic@5.35.0
  - @memberjunction/ai-azure@5.35.0
  - @memberjunction/ai-bedrock@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/ai-blackforestlabs@5.35.0
  - @memberjunction/ai-cerebras@5.35.0
  - @memberjunction/ai-cohere@5.35.0
  - @memberjunction/ai-elevenlabs@5.35.0
  - @memberjunction/ai-fireworks@5.35.0
  - @memberjunction/ai-groq@5.35.0
  - @memberjunction/ai-heygen@5.35.0
  - @memberjunction/ai-inception@5.35.0
  - @memberjunction/ai-lmstudio@5.35.0
  - @memberjunction/ai-llamacpp@5.35.0
  - @memberjunction/ai-local-embeddings@5.35.0
  - @memberjunction/ai-minimax@5.35.0
  - @memberjunction/ai-mistral@5.35.0
  - @memberjunction/ai-ollama@5.35.0
  - @memberjunction/ai-openai@5.35.0
  - @memberjunction/ai-openrouter@5.35.0
  - @memberjunction/ai-zhipu@5.35.0
  - @memberjunction/ai-xai@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
- Updated dependencies [5abf790]
- Updated dependencies [16e799c]
  - @memberjunction/core@5.34.1
  - @memberjunction/server@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/codegen-lib@5.34.1
  - @memberjunction/ai-agent-manager@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/database-designer-actions@5.34.1
  - @memberjunction/database-designer-core@5.34.1
  - @memberjunction/tag-engine-base@5.34.1
  - @memberjunction/computer-use-engine@5.34.1
  - @memberjunction/ai-recommendations-rex@5.34.1
  - @memberjunction/ai-reranker@5.34.1
  - @memberjunction/ai-vectors-memory@5.34.1
  - @memberjunction/ai-vectors-pinecone@5.34.1
  - @memberjunction/ai-vectors-qdrant@5.34.1
  - @memberjunction/ai-vectors-pgvector@5.34.1
  - @memberjunction/actions-apollo@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions-bizapps-accounting@5.34.1
  - @memberjunction/actions-bizapps-crm@5.34.1
  - @memberjunction/actions-bizapps-formbuilders@5.34.1
  - @memberjunction/actions-bizapps-lms@5.34.1
  - @memberjunction/actions-bizapps-social@5.34.1
  - @memberjunction/actions-content-autotag@5.34.1
  - @memberjunction/core-actions@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/action-runtime-host@5.34.1
  - @memberjunction/archiving-action@5.34.1
  - @memberjunction/archiving-engine@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/entity-communications-base@5.34.1
  - @memberjunction/communication-ms-graph@5.34.1
  - @memberjunction/communication-sendgrid@5.34.1
  - @memberjunction/content-autotagging@5.34.1
  - @memberjunction/doc-utils@5.34.1
  - @memberjunction/encryption@5.34.1
  - @memberjunction/integration-actions@5.34.1
  - @memberjunction/integration-connectors@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/data-context-server@5.34.1
  - @memberjunction/queue@5.34.1
  - @memberjunction/storage@5.34.1
  - @memberjunction/messaging-adapters@5.34.1
  - @memberjunction/scheduling-actions@5.34.1
  - @memberjunction/scheduling-engine-base@5.34.1
  - @memberjunction/scheduling-engine@5.34.1
  - @memberjunction/search-engine@5.34.1
  - @memberjunction/server-extensions-core@5.34.1
  - @memberjunction/templates@5.34.1
  - @memberjunction/testing-engine@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai-anthropic@5.34.1
  - @memberjunction/ai-azure@5.34.1
  - @memberjunction/ai-bedrock@5.34.1
  - @memberjunction/ai-betty-bot@5.34.1
  - @memberjunction/ai-blackforestlabs@5.34.1
  - @memberjunction/ai-cerebras@5.34.1
  - @memberjunction/ai-cohere@5.34.1
  - @memberjunction/ai-elevenlabs@5.34.1
  - @memberjunction/ai-fireworks@5.34.1
  - @memberjunction/ai-gemini@5.34.1
  - @memberjunction/ai-groq@5.34.1
  - @memberjunction/ai-heygen@5.34.1
  - @memberjunction/ai-inception@5.34.1
  - @memberjunction/ai-lmstudio@5.34.1
  - @memberjunction/ai-llamacpp@5.34.1
  - @memberjunction/ai-local-embeddings@5.34.1
  - @memberjunction/ai-minimax@5.34.1
  - @memberjunction/ai-mistral@5.34.1
  - @memberjunction/ai-ollama@5.34.1
  - @memberjunction/ai-openai@5.34.1
  - @memberjunction/ai-openrouter@5.34.1
  - @memberjunction/ai-vertex@5.34.1
  - @memberjunction/ai-zhipu@5.34.1
  - @memberjunction/ai-xai@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [9081314]
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [5d6110f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [1b258e6]
- Updated dependencies [e999e0d]
- Updated dependencies [7ccaf70]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [8dad9c5]
- Updated dependencies [72cb92e]
  - @memberjunction/server@5.34.0
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agent-manager@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/database-designer-actions@5.34.0
  - @memberjunction/database-designer-core@5.34.0
  - @memberjunction/tag-engine-base@5.34.0
  - @memberjunction/computer-use-engine@5.34.0
  - @memberjunction/ai-azure@5.34.0
  - @memberjunction/ai-bedrock@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-blackforestlabs@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/ai-cerebras@5.34.0
  - @memberjunction/ai-cohere@5.34.0
  - @memberjunction/ai-elevenlabs@5.34.0
  - @memberjunction/ai-fireworks@5.34.0
  - @memberjunction/ai-groq@5.34.0
  - @memberjunction/ai-heygen@5.34.0
  - @memberjunction/ai-inception@5.34.0
  - @memberjunction/ai-lmstudio@5.34.0
  - @memberjunction/ai-llamacpp@5.34.0
  - @memberjunction/ai-local-embeddings@5.34.0
  - @memberjunction/ai-minimax@5.34.0
  - @memberjunction/ai-ollama@5.34.0
  - @memberjunction/ai-openrouter@5.34.0
  - @memberjunction/ai-recommendations-rex@5.34.0
  - @memberjunction/ai-vertex@5.34.0
  - @memberjunction/ai-zhipu@5.34.0
  - @memberjunction/ai-xai@5.34.0
  - @memberjunction/ai-reranker@5.34.0
  - @memberjunction/ai-vectors-memory@5.34.0
  - @memberjunction/ai-vectors-pinecone@5.34.0
  - @memberjunction/ai-vectors-qdrant@5.34.0
  - @memberjunction/ai-vectors-pgvector@5.34.0
  - @memberjunction/actions-apollo@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions-bizapps-accounting@5.34.0
  - @memberjunction/actions-bizapps-crm@5.34.0
  - @memberjunction/actions-bizapps-formbuilders@5.34.0
  - @memberjunction/actions-bizapps-lms@5.34.0
  - @memberjunction/actions-bizapps-social@5.34.0
  - @memberjunction/actions-content-autotag@5.34.0
  - @memberjunction/core-actions@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/action-runtime-host@5.34.0
  - @memberjunction/archiving-action@5.34.0
  - @memberjunction/archiving-engine@5.34.0
  - @memberjunction/codegen-lib@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/entity-communications-base@5.34.0
  - @memberjunction/communication-sendgrid@5.34.0
  - @memberjunction/content-autotagging@5.34.0
  - @memberjunction/doc-utils@5.34.0
  - @memberjunction/encryption@5.34.0
  - @memberjunction/integration-actions@5.34.0
  - @memberjunction/integration-connectors@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/data-context-server@5.34.0
  - @memberjunction/storage@5.34.0
  - @memberjunction/messaging-adapters@5.34.0
  - @memberjunction/scheduling-actions@5.34.0
  - @memberjunction/scheduling-engine-base@5.34.0
  - @memberjunction/scheduling-engine@5.34.0
  - @memberjunction/search-engine@5.34.0
  - @memberjunction/server-extensions-core@5.34.0
  - @memberjunction/templates@5.34.0
  - @memberjunction/testing-engine@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/communication-ms-graph@5.34.0
  - @memberjunction/queue@5.34.0
  - @memberjunction/ai-anthropic@5.34.0
  - @memberjunction/ai-gemini@5.34.0
  - @memberjunction/ai-mistral@5.34.0
  - @memberjunction/ai-openai@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [8836d2d]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [af7180f]
- Updated dependencies [7e4957d]
- Updated dependencies [c8039b3]
- Updated dependencies [b0329f6]
  - @memberjunction/core@5.33.0
  - @memberjunction/codegen-lib@5.33.0
  - @memberjunction/server@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/core-actions@5.33.0
  - @memberjunction/search-engine@5.33.0
  - @memberjunction/ai-agent-manager@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/database-designer-actions@5.33.0
  - @memberjunction/database-designer-core@5.33.0
  - @memberjunction/tag-engine-base@5.33.0
  - @memberjunction/computer-use-engine@5.33.0
  - @memberjunction/ai-recommendations-rex@5.33.0
  - @memberjunction/ai-reranker@5.33.0
  - @memberjunction/ai-vectors-pinecone@5.33.0
  - @memberjunction/ai-vectors-qdrant@5.33.0
  - @memberjunction/ai-vectors-pgvector@5.33.0
  - @memberjunction/actions-apollo@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions-bizapps-accounting@5.33.0
  - @memberjunction/actions-bizapps-crm@5.33.0
  - @memberjunction/actions-bizapps-formbuilders@5.33.0
  - @memberjunction/actions-bizapps-lms@5.33.0
  - @memberjunction/actions-bizapps-social@5.33.0
  - @memberjunction/actions-content-autotag@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/action-runtime-host@5.33.0
  - @memberjunction/archiving-action@5.33.0
  - @memberjunction/archiving-engine@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/entity-communications-base@5.33.0
  - @memberjunction/communication-ms-graph@5.33.0
  - @memberjunction/communication-sendgrid@5.33.0
  - @memberjunction/content-autotagging@5.33.0
  - @memberjunction/doc-utils@5.33.0
  - @memberjunction/encryption@5.33.0
  - @memberjunction/integration-actions@5.33.0
  - @memberjunction/integration-connectors@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/data-context-server@5.33.0
  - @memberjunction/queue@5.33.0
  - @memberjunction/storage@5.33.0
  - @memberjunction/messaging-adapters@5.33.0
  - @memberjunction/scheduling-actions@5.33.0
  - @memberjunction/scheduling-engine-base@5.33.0
  - @memberjunction/scheduling-engine@5.33.0
  - @memberjunction/server-extensions-core@5.33.0
  - @memberjunction/templates@5.33.0
  - @memberjunction/testing-engine@5.33.0
  - @memberjunction/ai-anthropic@5.33.0
  - @memberjunction/ai-azure@5.33.0
  - @memberjunction/ai-bedrock@5.33.0
  - @memberjunction/ai-betty-bot@5.33.0
  - @memberjunction/ai-blackforestlabs@5.33.0
  - @memberjunction/ai-cerebras@5.33.0
  - @memberjunction/ai-cohere@5.33.0
  - @memberjunction/ai-elevenlabs@5.33.0
  - @memberjunction/ai-fireworks@5.33.0
  - @memberjunction/ai-gemini@5.33.0
  - @memberjunction/ai-groq@5.33.0
  - @memberjunction/ai-heygen@5.33.0
  - @memberjunction/ai-inception@5.33.0
  - @memberjunction/ai-lmstudio@5.33.0
  - @memberjunction/ai-llamacpp@5.33.0
  - @memberjunction/ai-local-embeddings@5.33.0
  - @memberjunction/ai-minimax@5.33.0
  - @memberjunction/ai-mistral@5.33.0
  - @memberjunction/ai-ollama@5.33.0
  - @memberjunction/ai-openai@5.33.0
  - @memberjunction/ai-openrouter@5.33.0
  - @memberjunction/ai-vertex@5.33.0
  - @memberjunction/ai-zhipu@5.33.0
  - @memberjunction/ai-xai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [26ee07c]
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
- Updated dependencies [ef8f900]
  - @memberjunction/actions-content-autotag@5.32.0
  - @memberjunction/scheduling-engine@5.32.0
  - @memberjunction/core@5.32.0
  - @memberjunction/core-actions@5.32.0
  - @memberjunction/codegen-lib@5.32.0
  - @memberjunction/server@5.32.0
  - @memberjunction/ai-agent-manager@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/database-designer-actions@5.32.0
  - @memberjunction/database-designer-core@5.32.0
  - @memberjunction/tag-engine-base@5.32.0
  - @memberjunction/computer-use-engine@5.32.0
  - @memberjunction/ai-recommendations-rex@5.32.0
  - @memberjunction/ai-reranker@5.32.0
  - @memberjunction/ai-vectors-pinecone@5.32.0
  - @memberjunction/ai-vectors-qdrant@5.32.0
  - @memberjunction/ai-vectors-pgvector@5.32.0
  - @memberjunction/actions-apollo@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions-bizapps-accounting@5.32.0
  - @memberjunction/actions-bizapps-crm@5.32.0
  - @memberjunction/actions-bizapps-formbuilders@5.32.0
  - @memberjunction/actions-bizapps-lms@5.32.0
  - @memberjunction/actions-bizapps-social@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/action-runtime-host@5.32.0
  - @memberjunction/archiving-action@5.32.0
  - @memberjunction/archiving-engine@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/entity-communications-base@5.32.0
  - @memberjunction/communication-ms-graph@5.32.0
  - @memberjunction/communication-sendgrid@5.32.0
  - @memberjunction/content-autotagging@5.32.0
  - @memberjunction/doc-utils@5.32.0
  - @memberjunction/encryption@5.32.0
  - @memberjunction/integration-actions@5.32.0
  - @memberjunction/integration-connectors@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/data-context-server@5.32.0
  - @memberjunction/queue@5.32.0
  - @memberjunction/storage@5.32.0
  - @memberjunction/messaging-adapters@5.32.0
  - @memberjunction/scheduling-actions@5.32.0
  - @memberjunction/scheduling-engine-base@5.32.0
  - @memberjunction/search-engine@5.32.0
  - @memberjunction/server-extensions-core@5.32.0
  - @memberjunction/templates@5.32.0
  - @memberjunction/testing-engine@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai-anthropic@5.32.0
  - @memberjunction/ai-azure@5.32.0
  - @memberjunction/ai-bedrock@5.32.0
  - @memberjunction/ai-betty-bot@5.32.0
  - @memberjunction/ai-blackforestlabs@5.32.0
  - @memberjunction/ai-cerebras@5.32.0
  - @memberjunction/ai-cohere@5.32.0
  - @memberjunction/ai-elevenlabs@5.32.0
  - @memberjunction/ai-fireworks@5.32.0
  - @memberjunction/ai-gemini@5.32.0
  - @memberjunction/ai-groq@5.32.0
  - @memberjunction/ai-heygen@5.32.0
  - @memberjunction/ai-inception@5.32.0
  - @memberjunction/ai-lmstudio@5.32.0
  - @memberjunction/ai-llamacpp@5.32.0
  - @memberjunction/ai-local-embeddings@5.32.0
  - @memberjunction/ai-minimax@5.32.0
  - @memberjunction/ai-mistral@5.32.0
  - @memberjunction/ai-ollama@5.32.0
  - @memberjunction/ai-openai@5.32.0
  - @memberjunction/ai-openrouter@5.32.0
  - @memberjunction/ai-vertex@5.32.0
  - @memberjunction/ai-zhipu@5.32.0
  - @memberjunction/ai-xai@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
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
  - @memberjunction/tag-engine-base@5.31.0
  - @memberjunction/content-autotagging@5.31.0
  - @memberjunction/server@5.31.0
  - @memberjunction/ai-agent-manager@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/computer-use-engine@5.31.0
  - @memberjunction/ai-anthropic@5.31.0
  - @memberjunction/ai-azure@5.31.0
  - @memberjunction/ai-bedrock@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-blackforestlabs@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/ai-cerebras@5.31.0
  - @memberjunction/ai-cohere@5.31.0
  - @memberjunction/ai-elevenlabs@5.31.0
  - @memberjunction/ai-fireworks@5.31.0
  - @memberjunction/ai-gemini@5.31.0
  - @memberjunction/ai-groq@5.31.0
  - @memberjunction/ai-heygen@5.31.0
  - @memberjunction/ai-inception@5.31.0
  - @memberjunction/ai-lmstudio@5.31.0
  - @memberjunction/ai-llamacpp@5.31.0
  - @memberjunction/ai-local-embeddings@5.31.0
  - @memberjunction/ai-minimax@5.31.0
  - @memberjunction/ai-mistral@5.31.0
  - @memberjunction/ai-ollama@5.31.0
  - @memberjunction/ai-openai@5.31.0
  - @memberjunction/ai-openrouter@5.31.0
  - @memberjunction/ai-recommendations-rex@5.31.0
  - @memberjunction/ai-vertex@5.31.0
  - @memberjunction/ai-zhipu@5.31.0
  - @memberjunction/ai-xai@5.31.0
  - @memberjunction/ai-reranker@5.31.0
  - @memberjunction/ai-vectors-pinecone@5.31.0
  - @memberjunction/ai-vectors-qdrant@5.31.0
  - @memberjunction/ai-vectors-pgvector@5.31.0
  - @memberjunction/actions-apollo@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions-bizapps-accounting@5.31.0
  - @memberjunction/actions-bizapps-crm@5.31.0
  - @memberjunction/actions-bizapps-formbuilders@5.31.0
  - @memberjunction/actions-bizapps-lms@5.31.0
  - @memberjunction/actions-bizapps-social@5.31.0
  - @memberjunction/actions-content-autotag@5.31.0
  - @memberjunction/core-actions@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/action-runtime-host@5.31.0
  - @memberjunction/archiving-action@5.31.0
  - @memberjunction/archiving-engine@5.31.0
  - @memberjunction/codegen-lib@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/entity-communications-base@5.31.0
  - @memberjunction/communication-ms-graph@5.31.0
  - @memberjunction/communication-sendgrid@5.31.0
  - @memberjunction/doc-utils@5.31.0
  - @memberjunction/encryption@5.31.0
  - @memberjunction/integration-actions@5.31.0
  - @memberjunction/integration-connectors@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/data-context-server@5.31.0
  - @memberjunction/queue@5.31.0
  - @memberjunction/storage@5.31.0
  - @memberjunction/messaging-adapters@5.31.0
  - @memberjunction/scheduling-actions@5.31.0
  - @memberjunction/scheduling-engine-base@5.31.0
  - @memberjunction/scheduling-engine@5.31.0
  - @memberjunction/search-engine@5.31.0
  - @memberjunction/server-extensions-core@5.31.0
  - @memberjunction/templates@5.31.0
  - @memberjunction/testing-engine@5.31.0
  - @memberjunction/database-designer-actions@5.31.0
  - @memberjunction/database-designer-core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.30.1
- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/tag-engine-base@5.30.1
- @memberjunction/computer-use-engine@5.30.1
- @memberjunction/ai-anthropic@5.30.1
- @memberjunction/ai-azure@5.30.1
- @memberjunction/ai-bedrock@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-blackforestlabs@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/ai-cerebras@5.30.1
- @memberjunction/ai-cohere@5.30.1
- @memberjunction/ai-elevenlabs@5.30.1
- @memberjunction/ai-fireworks@5.30.1
- @memberjunction/ai-gemini@5.30.1
- @memberjunction/ai-groq@5.30.1
- @memberjunction/ai-heygen@5.30.1
- @memberjunction/ai-inception@5.30.1
- @memberjunction/ai-lmstudio@5.30.1
- @memberjunction/ai-llamacpp@5.30.1
- @memberjunction/ai-local-embeddings@5.30.1
- @memberjunction/ai-minimax@5.30.1
- @memberjunction/ai-mistral@5.30.1
- @memberjunction/ai-ollama@5.30.1
- @memberjunction/ai-openai@5.30.1
- @memberjunction/ai-openrouter@5.30.1
- @memberjunction/ai-recommendations-rex@5.30.1
- @memberjunction/ai-vertex@5.30.1
- @memberjunction/ai-zhipu@5.30.1
- @memberjunction/ai-xai@5.30.1
- @memberjunction/ai-reranker@5.30.1
- @memberjunction/ai-vectors-pinecone@5.30.1
- @memberjunction/ai-vectors-qdrant@5.30.1
- @memberjunction/ai-vectors-pgvector@5.30.1
- @memberjunction/actions-apollo@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions-bizapps-accounting@5.30.1
- @memberjunction/actions-bizapps-crm@5.30.1
- @memberjunction/actions-bizapps-formbuilders@5.30.1
- @memberjunction/actions-bizapps-lms@5.30.1
- @memberjunction/actions-bizapps-social@5.30.1
- @memberjunction/actions-content-autotag@5.30.1
- @memberjunction/core-actions@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/action-runtime-host@5.30.1
- @memberjunction/archiving-action@5.30.1
- @memberjunction/archiving-engine@5.30.1
- @memberjunction/codegen-lib@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/entity-communications-base@5.30.1
- @memberjunction/communication-ms-graph@5.30.1
- @memberjunction/communication-sendgrid@5.30.1
- @memberjunction/content-autotagging@5.30.1
- @memberjunction/doc-utils@5.30.1
- @memberjunction/encryption@5.30.1
- @memberjunction/integration-actions@5.30.1
- @memberjunction/integration-connectors@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/data-context-server@5.30.1
- @memberjunction/queue@5.30.1
- @memberjunction/server@5.30.1
- @memberjunction/storage@5.30.1
- @memberjunction/messaging-adapters@5.30.1
- @memberjunction/scheduling-actions@5.30.1
- @memberjunction/scheduling-engine-base@5.30.1
- @memberjunction/scheduling-engine@5.30.1
- @memberjunction/search-engine@5.30.1
- @memberjunction/server-extensions-core@5.30.1
- @memberjunction/templates@5.30.1
- @memberjunction/testing-engine@5.30.1

## 5.30.0

### Minor Changes

- 4729398: Runtime Actions — Phase 1 complete. Introduces `Action.Type='Runtime'`, a new action type where agents dynamically generate, test, and persist JavaScript actions that execute in MJ's isolated-vm sandbox with a permissioned bridge to metadata, views, queries, entity CRUD, other actions, agents, and AI prompts. Ships the v5.29.x migration (new `RuntimeActionConfiguration`, universal `MaxExecutionTimeMS`, and `CreatedByAgentID` columns on `Action`), the JSONType-authored config interface, the Zod validator with drift detection, the bidirectional IPC bridge in WorkerPool, the full `utilities.*` handler surface, the ActionSmith meta-agent with `Create Runtime Action` / `Test Runtime Action` helpers, Agent Manager wiring, the generic `Execute Agent` action, and Runtime-aware approval UI enhancements. Minor bumps across all touched packages because the schema migration + metadata records are coupled surface changes.

### Patch Changes

- 366e646: Refactor component linter: extract rules into self-registering individual files, then consolidate overlapping rules from 63 down to 55 (including merging 10 RunView/RunQuery rules into 3). Add search utility validation rules, improve render-loop detection with rate-of-growth analysis, fix variable reference resolution in RunQuery parameters, and fix @babel/traverse ESM default imports. Enhance TypeInferenceEngine with useState/callback/setState type propagation, implement 3-tier metadata fallback (spec → registry → skip-with-warning), and add individual-test-per-fixture for clear regression debugging. Includes architecture documentation updates.
- c199f3b: Phase 2 of the unified permissions architecture: introduces the `IPermissionProvider` interface with 9 domain providers (Entity, Application Role, Dashboard, Resource, Artifact, AI Agent, Collection, Query, Access Control Rule) aggregated by a new `PermissionEngine` singleton, adds explicit Allow/Deny support to `EntityPermission`, and ships the Permissions admin dashboard. Includes migrations for the Permission Domain catalog, EntityPermission.Type column, Dashboard FK cascade delete, ResourcePermission.SharedByUserID, and UI role permission fixes.
- Updated dependencies [8980b38]
- Updated dependencies [c2c5892]
- Updated dependencies [e7e6bf5]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [fe35537]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/codegen-lib@5.30.0
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/server@5.30.0
  - @memberjunction/integration-connectors@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-llamacpp@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/core-actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/ai-inception@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/communication-sendgrid@5.30.0
  - @memberjunction/encryption@5.30.0
  - @memberjunction/ai-agent-manager@5.30.0
  - @memberjunction/action-runtime-host@5.30.0
  - @memberjunction/messaging-adapters@5.30.0
  - @memberjunction/scheduling-engine@5.30.0
  - @memberjunction/testing-engine@5.30.0
  - @memberjunction/computer-use-engine@5.30.0
  - @memberjunction/ai-reranker@5.30.0
  - @memberjunction/ai-vectors-pinecone@5.30.0
  - @memberjunction/communication-ms-graph@5.30.0
  - @memberjunction/content-autotagging@5.30.0
  - @memberjunction/queue@5.30.0
  - @memberjunction/search-engine@5.30.0
  - @memberjunction/templates@5.30.0
  - @memberjunction/tag-engine-base@5.30.0
  - @memberjunction/ai-recommendations-rex@5.30.0
  - @memberjunction/actions-apollo@5.30.0
  - @memberjunction/actions-bizapps-accounting@5.30.0
  - @memberjunction/actions-bizapps-crm@5.30.0
  - @memberjunction/actions-bizapps-formbuilders@5.30.0
  - @memberjunction/actions-bizapps-lms@5.30.0
  - @memberjunction/actions-bizapps-social@5.30.0
  - @memberjunction/actions-content-autotag@5.30.0
  - @memberjunction/archiving-engine@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/entity-communications-base@5.30.0
  - @memberjunction/doc-utils@5.30.0
  - @memberjunction/integration-actions@5.30.0
  - @memberjunction/storage@5.30.0
  - @memberjunction/scheduling-actions@5.30.0
  - @memberjunction/scheduling-engine-base@5.30.0
  - @memberjunction/ai-vectors-qdrant@5.30.0
  - @memberjunction/ai-vectors-pgvector@5.30.0
  - @memberjunction/archiving-action@5.30.0
  - @memberjunction/data-context-server@5.30.0
  - @memberjunction/server-extensions-core@5.30.0
  - @memberjunction/ai-anthropic@5.30.0
  - @memberjunction/ai-azure@5.30.0
  - @memberjunction/ai-bedrock@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/ai-blackforestlabs@5.30.0
  - @memberjunction/ai-cerebras@5.30.0
  - @memberjunction/ai-cohere@5.30.0
  - @memberjunction/ai-elevenlabs@5.30.0
  - @memberjunction/ai-fireworks@5.30.0
  - @memberjunction/ai-gemini@5.30.0
  - @memberjunction/ai-groq@5.30.0
  - @memberjunction/ai-heygen@5.30.0
  - @memberjunction/ai-lmstudio@5.30.0
  - @memberjunction/ai-local-embeddings@5.30.0
  - @memberjunction/ai-minimax@5.30.0
  - @memberjunction/ai-mistral@5.30.0
  - @memberjunction/ai-ollama@5.30.0
  - @memberjunction/ai-openai@5.30.0
  - @memberjunction/ai-openrouter@5.30.0
  - @memberjunction/ai-vertex@5.30.0
  - @memberjunction/ai-zhipu@5.30.0
  - @memberjunction/ai-xai@5.30.0

## 5.29.0

### Patch Changes

- 5c7a57f: Add in-app feedback system with mj-dialog UI, GitHub App authentication for issue creation, and shell header integration. Feedback submissions create formatted GitHub issues with labels, severity, environment info, and browser details.
- Updated dependencies [1b0e04f]
- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [bc0b6b3]
- Updated dependencies [5585961]
- Updated dependencies [7006276]
- Updated dependencies [90a0fec]
- Updated dependencies [98bad3a]
  - @memberjunction/archiving-engine@5.29.0
  - @memberjunction/archiving-action@5.29.0
  - @memberjunction/server@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/codegen-lib@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agent-manager@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/tag-engine-base@5.29.0
  - @memberjunction/computer-use-engine@5.29.0
  - @memberjunction/ai-recommendations-rex@5.29.0
  - @memberjunction/ai-reranker@5.29.0
  - @memberjunction/ai-vectors-pinecone@5.29.0
  - @memberjunction/ai-vectors-qdrant@5.29.0
  - @memberjunction/ai-vectors-pgvector@5.29.0
  - @memberjunction/actions-apollo@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions-bizapps-accounting@5.29.0
  - @memberjunction/actions-bizapps-crm@5.29.0
  - @memberjunction/actions-bizapps-formbuilders@5.29.0
  - @memberjunction/actions-bizapps-lms@5.29.0
  - @memberjunction/actions-bizapps-social@5.29.0
  - @memberjunction/actions-content-autotag@5.29.0
  - @memberjunction/core-actions@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/entity-communications-base@5.29.0
  - @memberjunction/communication-ms-graph@5.29.0
  - @memberjunction/communication-sendgrid@5.29.0
  - @memberjunction/content-autotagging@5.29.0
  - @memberjunction/doc-utils@5.29.0
  - @memberjunction/encryption@5.29.0
  - @memberjunction/integration-actions@5.29.0
  - @memberjunction/integration-connectors@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/data-context-server@5.29.0
  - @memberjunction/queue@5.29.0
  - @memberjunction/storage@5.29.0
  - @memberjunction/messaging-adapters@5.29.0
  - @memberjunction/scheduling-actions@5.29.0
  - @memberjunction/scheduling-engine-base@5.29.0
  - @memberjunction/scheduling-engine@5.29.0
  - @memberjunction/search-engine@5.29.0
  - @memberjunction/server-extensions-core@5.29.0
  - @memberjunction/templates@5.29.0
  - @memberjunction/testing-engine@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai-anthropic@5.29.0
  - @memberjunction/ai-azure@5.29.0
  - @memberjunction/ai-bedrock@5.29.0
  - @memberjunction/ai-betty-bot@5.29.0
  - @memberjunction/ai-blackforestlabs@5.29.0
  - @memberjunction/ai-cerebras@5.29.0
  - @memberjunction/ai-cohere@5.29.0
  - @memberjunction/ai-elevenlabs@5.29.0
  - @memberjunction/ai-fireworks@5.29.0
  - @memberjunction/ai-gemini@5.29.0
  - @memberjunction/ai-groq@5.29.0
  - @memberjunction/ai-heygen@5.29.0
  - @memberjunction/ai-lmstudio@5.29.0
  - @memberjunction/ai-local-embeddings@5.29.0
  - @memberjunction/ai-minimax@5.29.0
  - @memberjunction/ai-mistral@5.29.0
  - @memberjunction/ai-ollama@5.29.0
  - @memberjunction/ai-openai@5.29.0
  - @memberjunction/ai-openrouter@5.29.0
  - @memberjunction/ai-vertex@5.29.0
  - @memberjunction/ai-zhipu@5.29.0
  - @memberjunction/ai-xai@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [0779734]
- Updated dependencies [1d62875]
- Updated dependencies [115e4da]
  - @memberjunction/codegen-lib@5.28.0
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/integration-connectors@5.28.0
  - @memberjunction/server@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/core-actions@5.28.0
  - @memberjunction/integration-actions@5.28.0
  - @memberjunction/scheduling-engine@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/computer-use-engine@5.28.0
  - @memberjunction/ai-reranker@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/content-autotagging@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/testing-engine@5.28.0
  - @memberjunction/ai-agent-manager@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/tag-engine-base@5.28.0
  - @memberjunction/ai-recommendations-rex@5.28.0
  - @memberjunction/ai-vectors-pinecone@5.28.0
  - @memberjunction/ai-vectors-qdrant@5.28.0
  - @memberjunction/ai-vectors-pgvector@5.28.0
  - @memberjunction/actions-apollo@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/actions-bizapps-accounting@5.28.0
  - @memberjunction/actions-bizapps-crm@5.28.0
  - @memberjunction/actions-bizapps-formbuilders@5.28.0
  - @memberjunction/actions-bizapps-lms@5.28.0
  - @memberjunction/actions-bizapps-social@5.28.0
  - @memberjunction/actions-content-autotag@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/entity-communications-base@5.28.0
  - @memberjunction/communication-ms-graph@5.28.0
  - @memberjunction/communication-sendgrid@5.28.0
  - @memberjunction/doc-utils@5.28.0
  - @memberjunction/encryption@5.28.0
  - @memberjunction/data-context-server@5.28.0
  - @memberjunction/queue@5.28.0
  - @memberjunction/storage@5.28.0
  - @memberjunction/messaging-adapters@5.28.0
  - @memberjunction/scheduling-actions@5.28.0
  - @memberjunction/scheduling-engine-base@5.28.0
  - @memberjunction/search-engine@5.28.0
  - @memberjunction/server-extensions-core@5.28.0
  - @memberjunction/templates@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai-anthropic@5.28.0
  - @memberjunction/ai-azure@5.28.0
  - @memberjunction/ai-bedrock@5.28.0
  - @memberjunction/ai-betty-bot@5.28.0
  - @memberjunction/ai-blackforestlabs@5.28.0
  - @memberjunction/ai-cerebras@5.28.0
  - @memberjunction/ai-cohere@5.28.0
  - @memberjunction/ai-elevenlabs@5.28.0
  - @memberjunction/ai-fireworks@5.28.0
  - @memberjunction/ai-gemini@5.28.0
  - @memberjunction/ai-groq@5.28.0
  - @memberjunction/ai-heygen@5.28.0
  - @memberjunction/ai-lmstudio@5.28.0
  - @memberjunction/ai-local-embeddings@5.28.0
  - @memberjunction/ai-minimax@5.28.0
  - @memberjunction/ai-mistral@5.28.0
  - @memberjunction/ai-ollama@5.28.0
  - @memberjunction/ai-openai@5.28.0
  - @memberjunction/ai-openrouter@5.28.0
  - @memberjunction/ai-vertex@5.28.0
  - @memberjunction/ai-zhipu@5.28.0
  - @memberjunction/ai-xai@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [6c39ff0]
  - @memberjunction/server@5.27.1
  - @memberjunction/ai-agent-manager@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/tag-engine-base@5.27.1
  - @memberjunction/computer-use-engine@5.27.1
  - @memberjunction/ai-anthropic@5.27.1
  - @memberjunction/ai-azure@5.27.1
  - @memberjunction/ai-bedrock@5.27.1
  - @memberjunction/ai-betty-bot@5.27.1
  - @memberjunction/ai-blackforestlabs@5.27.1
  - @memberjunction/ai-cerebras@5.27.1
  - @memberjunction/ai-cohere@5.27.1
  - @memberjunction/ai-elevenlabs@5.27.1
  - @memberjunction/ai-fireworks@5.27.1
  - @memberjunction/ai-gemini@5.27.1
  - @memberjunction/ai-groq@5.27.1
  - @memberjunction/ai-heygen@5.27.1
  - @memberjunction/ai-lmstudio@5.27.1
  - @memberjunction/ai-local-embeddings@5.27.1
  - @memberjunction/ai-minimax@5.27.1
  - @memberjunction/ai-mistral@5.27.1
  - @memberjunction/ai-ollama@5.27.1
  - @memberjunction/ai-openai@5.27.1
  - @memberjunction/ai-openrouter@5.27.1
  - @memberjunction/ai-recommendations-rex@5.27.1
  - @memberjunction/ai-vertex@5.27.1
  - @memberjunction/ai-zhipu@5.27.1
  - @memberjunction/ai-xai@5.27.1
  - @memberjunction/ai-reranker@5.27.1
  - @memberjunction/ai-vectors-pinecone@5.27.1
  - @memberjunction/ai-vectors-qdrant@5.27.1
  - @memberjunction/ai-vectors-pgvector@5.27.1
  - @memberjunction/actions-apollo@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions-bizapps-accounting@5.27.1
  - @memberjunction/actions-bizapps-crm@5.27.1
  - @memberjunction/actions-bizapps-formbuilders@5.27.1
  - @memberjunction/actions-bizapps-lms@5.27.1
  - @memberjunction/actions-bizapps-social@5.27.1
  - @memberjunction/actions-content-autotag@5.27.1
  - @memberjunction/core-actions@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/codegen-lib@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/entity-communications-base@5.27.1
  - @memberjunction/communication-ms-graph@5.27.1
  - @memberjunction/communication-sendgrid@5.27.1
  - @memberjunction/content-autotagging@5.27.1
  - @memberjunction/doc-utils@5.27.1
  - @memberjunction/encryption@5.27.1
  - @memberjunction/integration-actions@5.27.1
  - @memberjunction/integration-connectors@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/data-context-server@5.27.1
  - @memberjunction/queue@5.27.1
  - @memberjunction/storage@5.27.1
  - @memberjunction/messaging-adapters@5.27.1
  - @memberjunction/scheduling-actions@5.27.1
  - @memberjunction/scheduling-engine-base@5.27.1
  - @memberjunction/scheduling-engine@5.27.1
  - @memberjunction/search-engine@5.27.1
  - @memberjunction/server-extensions-core@5.27.1
  - @memberjunction/templates@5.27.1
  - @memberjunction/testing-engine@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
  - @memberjunction/content-autotagging@5.27.0
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/actions-content-autotag@5.27.0
  - @memberjunction/core-actions@5.27.0
  - @memberjunction/server@5.27.0
  - @memberjunction/codegen-lib@5.27.0
  - @memberjunction/communication-ms-graph@5.27.0
  - @memberjunction/messaging-adapters@5.27.0
  - @memberjunction/scheduling-engine@5.27.0
  - @memberjunction/ai-agent-manager@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/tag-engine-base@5.27.0
  - @memberjunction/computer-use-engine@5.27.0
  - @memberjunction/ai-anthropic@5.27.0
  - @memberjunction/ai-azure@5.27.0
  - @memberjunction/ai-bedrock@5.27.0
  - @memberjunction/ai-betty-bot@5.27.0
  - @memberjunction/ai-blackforestlabs@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/ai-cerebras@5.27.0
  - @memberjunction/ai-cohere@5.27.0
  - @memberjunction/ai-elevenlabs@5.27.0
  - @memberjunction/ai-fireworks@5.27.0
  - @memberjunction/ai-gemini@5.27.0
  - @memberjunction/ai-groq@5.27.0
  - @memberjunction/ai-heygen@5.27.0
  - @memberjunction/ai-lmstudio@5.27.0
  - @memberjunction/ai-local-embeddings@5.27.0
  - @memberjunction/ai-minimax@5.27.0
  - @memberjunction/ai-mistral@5.27.0
  - @memberjunction/ai-ollama@5.27.0
  - @memberjunction/ai-openai@5.27.0
  - @memberjunction/ai-openrouter@5.27.0
  - @memberjunction/ai-recommendations-rex@5.27.0
  - @memberjunction/ai-vertex@5.27.0
  - @memberjunction/ai-zhipu@5.27.0
  - @memberjunction/ai-xai@5.27.0
  - @memberjunction/ai-reranker@5.27.0
  - @memberjunction/ai-vectors-pinecone@5.27.0
  - @memberjunction/ai-vectors-qdrant@5.27.0
  - @memberjunction/ai-vectors-pgvector@5.27.0
  - @memberjunction/actions-apollo@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions-bizapps-accounting@5.27.0
  - @memberjunction/actions-bizapps-crm@5.27.0
  - @memberjunction/actions-bizapps-formbuilders@5.27.0
  - @memberjunction/actions-bizapps-lms@5.27.0
  - @memberjunction/actions-bizapps-social@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/entity-communications-base@5.27.0
  - @memberjunction/communication-sendgrid@5.27.0
  - @memberjunction/doc-utils@5.27.0
  - @memberjunction/encryption@5.27.0
  - @memberjunction/integration-actions@5.27.0
  - @memberjunction/integration-connectors@5.27.0
  - @memberjunction/integration-engine@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/data-context-server@5.27.0
  - @memberjunction/queue@5.27.0
  - @memberjunction/storage@5.27.0
  - @memberjunction/scheduling-actions@5.27.0
  - @memberjunction/scheduling-engine-base@5.27.0
  - @memberjunction/search-engine@5.27.0
  - @memberjunction/server-extensions-core@5.27.0
  - @memberjunction/templates@5.27.0
  - @memberjunction/testing-engine@5.27.0

## 5.26.0

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for
- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-actions@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/integration-actions@5.26.0
  - @memberjunction/server@5.26.0
  - @memberjunction/codegen-lib@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-agent-manager@5.26.0
  - @memberjunction/messaging-adapters@5.26.0
  - @memberjunction/scheduling-engine@5.26.0
  - @memberjunction/testing-engine@5.26.0
  - @memberjunction/actions-content-autotag@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/tag-engine-base@5.26.0
  - @memberjunction/computer-use-engine@5.26.0
  - @memberjunction/ai-recommendations-rex@5.26.0
  - @memberjunction/ai-reranker@5.26.0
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
  - @memberjunction/communication-ms-graph@5.26.0
  - @memberjunction/communication-sendgrid@5.26.0
  - @memberjunction/content-autotagging@5.26.0
  - @memberjunction/doc-utils@5.26.0
  - @memberjunction/encryption@5.26.0
  - @memberjunction/integration-connectors@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/queue@5.26.0
  - @memberjunction/storage@5.26.0
  - @memberjunction/scheduling-actions@5.26.0
  - @memberjunction/scheduling-engine-base@5.26.0
  - @memberjunction/search-engine@5.26.0
  - @memberjunction/templates@5.26.0
  - @memberjunction/ai-vectors-pinecone@5.26.0
  - @memberjunction/ai-vectors-qdrant@5.26.0
  - @memberjunction/ai-vectors-pgvector@5.26.0
  - @memberjunction/data-context-server@5.26.0
  - @memberjunction/server-extensions-core@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai-anthropic@5.26.0
  - @memberjunction/ai-azure@5.26.0
  - @memberjunction/ai-bedrock@5.26.0
  - @memberjunction/ai-betty-bot@5.26.0
  - @memberjunction/ai-blackforestlabs@5.26.0
  - @memberjunction/ai-cerebras@5.26.0
  - @memberjunction/ai-cohere@5.26.0
  - @memberjunction/ai-elevenlabs@5.26.0
  - @memberjunction/ai-fireworks@5.26.0
  - @memberjunction/ai-gemini@5.26.0
  - @memberjunction/ai-groq@5.26.0
  - @memberjunction/ai-heygen@5.26.0
  - @memberjunction/ai-lmstudio@5.26.0
  - @memberjunction/ai-local-embeddings@5.26.0
  - @memberjunction/ai-minimax@5.26.0
  - @memberjunction/ai-mistral@5.26.0
  - @memberjunction/ai-ollama@5.26.0
  - @memberjunction/ai-openai@5.26.0
  - @memberjunction/ai-openrouter@5.26.0
  - @memberjunction/ai-vertex@5.26.0
  - @memberjunction/ai-zhipu@5.26.0
  - @memberjunction/ai-xai@5.26.0

## 5.25.0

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
  - @memberjunction/actions-content-autotag@5.25.0
  - @memberjunction/content-autotagging@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/server@5.25.0
  - @memberjunction/codegen-lib@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/actions-bizapps-social@5.25.0
  - @memberjunction/ai-agent-manager@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/tag-engine-base@5.25.0
  - @memberjunction/computer-use-engine@5.25.0
  - @memberjunction/ai-recommendations-rex@5.25.0
  - @memberjunction/ai-reranker@5.25.0
  - @memberjunction/ai-vectors-pinecone@5.25.0
  - @memberjunction/ai-vectors-qdrant@5.25.0
  - @memberjunction/ai-vectors-pgvector@5.25.0
  - @memberjunction/actions-apollo@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/actions-bizapps-accounting@5.25.0
  - @memberjunction/actions-bizapps-crm@5.25.0
  - @memberjunction/actions-bizapps-formbuilders@5.25.0
  - @memberjunction/actions-bizapps-lms@5.25.0
  - @memberjunction/core-actions@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/entity-communications-base@5.25.0
  - @memberjunction/communication-ms-graph@5.25.0
  - @memberjunction/communication-sendgrid@5.25.0
  - @memberjunction/doc-utils@5.25.0
  - @memberjunction/encryption@5.25.0
  - @memberjunction/integration-actions@5.25.0
  - @memberjunction/integration-connectors@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/data-context-server@5.25.0
  - @memberjunction/queue@5.25.0
  - @memberjunction/storage@5.25.0
  - @memberjunction/messaging-adapters@5.25.0
  - @memberjunction/scheduling-actions@5.25.0
  - @memberjunction/scheduling-engine-base@5.25.0
  - @memberjunction/scheduling-engine@5.25.0
  - @memberjunction/server-extensions-core@5.25.0
  - @memberjunction/templates@5.25.0
  - @memberjunction/testing-engine@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai-anthropic@5.25.0
  - @memberjunction/ai-azure@5.25.0
  - @memberjunction/ai-bedrock@5.25.0
  - @memberjunction/ai-betty-bot@5.25.0
  - @memberjunction/ai-blackforestlabs@5.25.0
  - @memberjunction/ai-cerebras@5.25.0
  - @memberjunction/ai-cohere@5.25.0
  - @memberjunction/ai-elevenlabs@5.25.0
  - @memberjunction/ai-fireworks@5.25.0
  - @memberjunction/ai-gemini@5.25.0
  - @memberjunction/ai-groq@5.25.0
  - @memberjunction/ai-heygen@5.25.0
  - @memberjunction/ai-lmstudio@5.25.0
  - @memberjunction/ai-local-embeddings@5.25.0
  - @memberjunction/ai-minimax@5.25.0
  - @memberjunction/ai-mistral@5.25.0
  - @memberjunction/ai-ollama@5.25.0
  - @memberjunction/ai-openai@5.25.0
  - @memberjunction/ai-openrouter@5.25.0
  - @memberjunction/ai-vertex@5.25.0
  - @memberjunction/ai-zhipu@5.25.0
  - @memberjunction/ai-xai@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [c8caf2c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/tag-engine-base@5.24.0
  - @memberjunction/ai-vectors-pinecone@5.24.0
  - @memberjunction/ai-vectors-qdrant@5.24.0
  - @memberjunction/ai-vectors-pgvector@5.24.0
  - @memberjunction/actions-content-autotag@5.24.0
  - @memberjunction/codegen-lib@5.24.0
  - @memberjunction/content-autotagging@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/server@5.24.0
  - @memberjunction/actions-bizapps-lms@5.24.0
  - @memberjunction/ai-agent-manager@5.24.0
  - @memberjunction/core-actions@5.24.0
  - @memberjunction/messaging-adapters@5.24.0
  - @memberjunction/scheduling-engine@5.24.0
  - @memberjunction/testing-engine@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/computer-use-engine@5.24.0
  - @memberjunction/ai-reranker@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/templates@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/ai-recommendations-rex@5.24.0
  - @memberjunction/actions-apollo@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/actions-bizapps-accounting@5.24.0
  - @memberjunction/actions-bizapps-crm@5.24.0
  - @memberjunction/actions-bizapps-formbuilders@5.24.0
  - @memberjunction/actions-bizapps-social@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/entity-communications-base@5.24.0
  - @memberjunction/communication-ms-graph@5.24.0
  - @memberjunction/communication-sendgrid@5.24.0
  - @memberjunction/doc-utils@5.24.0
  - @memberjunction/encryption@5.24.0
  - @memberjunction/integration-actions@5.24.0
  - @memberjunction/integration-connectors@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/data-context-server@5.24.0
  - @memberjunction/queue@5.24.0
  - @memberjunction/storage@5.24.0
  - @memberjunction/scheduling-actions@5.24.0
  - @memberjunction/scheduling-engine-base@5.24.0
  - @memberjunction/server-extensions-core@5.24.0
  - @memberjunction/ai-anthropic@5.24.0
  - @memberjunction/ai-azure@5.24.0
  - @memberjunction/ai-bedrock@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/ai-blackforestlabs@5.24.0
  - @memberjunction/ai-cerebras@5.24.0
  - @memberjunction/ai-cohere@5.24.0
  - @memberjunction/ai-elevenlabs@5.24.0
  - @memberjunction/ai-fireworks@5.24.0
  - @memberjunction/ai-gemini@5.24.0
  - @memberjunction/ai-groq@5.24.0
  - @memberjunction/ai-heygen@5.24.0
  - @memberjunction/ai-lmstudio@5.24.0
  - @memberjunction/ai-local-embeddings@5.24.0
  - @memberjunction/ai-minimax@5.24.0
  - @memberjunction/ai-mistral@5.24.0
  - @memberjunction/ai-ollama@5.24.0
  - @memberjunction/ai-openai@5.24.0
  - @memberjunction/ai-openrouter@5.24.0
  - @memberjunction/ai-vertex@5.24.0
  - @memberjunction/ai-zhipu@5.24.0
  - @memberjunction/ai-xai@5.24.0

## 5.23.0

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
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/codegen-lib@5.23.0
  - @memberjunction/ai-vectors-pinecone@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/server@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/content-autotagging@5.23.0
  - @memberjunction/actions-content-autotag@5.23.0
  - @memberjunction/computer-use-engine@5.23.0
  - @memberjunction/ai-agent-manager@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/ai-recommendations-rex@5.23.0
  - @memberjunction/ai-reranker@5.23.0
  - @memberjunction/actions-apollo@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions-bizapps-accounting@5.23.0
  - @memberjunction/actions-bizapps-crm@5.23.0
  - @memberjunction/actions-bizapps-formbuilders@5.23.0
  - @memberjunction/actions-bizapps-lms@5.23.0
  - @memberjunction/actions-bizapps-social@5.23.0
  - @memberjunction/core-actions@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/entity-communications-base@5.23.0
  - @memberjunction/communication-ms-graph@5.23.0
  - @memberjunction/communication-sendgrid@5.23.0
  - @memberjunction/doc-utils@5.23.0
  - @memberjunction/encryption@5.23.0
  - @memberjunction/integration-actions@5.23.0
  - @memberjunction/integration-connectors@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/data-context-server@5.23.0
  - @memberjunction/queue@5.23.0
  - @memberjunction/storage@5.23.0
  - @memberjunction/messaging-adapters@5.23.0
  - @memberjunction/scheduling-actions@5.23.0
  - @memberjunction/scheduling-engine-base@5.23.0
  - @memberjunction/scheduling-engine@5.23.0
  - @memberjunction/server-extensions-core@5.23.0
  - @memberjunction/templates@5.23.0
  - @memberjunction/testing-engine@5.23.0
  - @memberjunction/ai-anthropic@5.23.0
  - @memberjunction/ai-azure@5.23.0
  - @memberjunction/ai-bedrock@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/ai-blackforestlabs@5.23.0
  - @memberjunction/ai-cerebras@5.23.0
  - @memberjunction/ai-cohere@5.23.0
  - @memberjunction/ai-elevenlabs@5.23.0
  - @memberjunction/ai-fireworks@5.23.0
  - @memberjunction/ai-gemini@5.23.0
  - @memberjunction/ai-groq@5.23.0
  - @memberjunction/ai-heygen@5.23.0
  - @memberjunction/ai-lmstudio@5.23.0
  - @memberjunction/ai-local-embeddings@5.23.0
  - @memberjunction/ai-minimax@5.23.0
  - @memberjunction/ai-mistral@5.23.0
  - @memberjunction/ai-ollama@5.23.0
  - @memberjunction/ai-openai@5.23.0
  - @memberjunction/ai-openrouter@5.23.0
  - @memberjunction/ai-vertex@5.23.0
  - @memberjunction/ai-zhipu@5.23.0
  - @memberjunction/ai-xai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0

## 5.22.0

### Minor Changes

- a42aba6: metadata

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [21e0b69]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/server@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/ai-vectors-pinecone@5.22.0
  - @memberjunction/content-autotagging@5.22.0
  - @memberjunction/codegen-lib@5.22.0
  - @memberjunction/ai-agent-manager@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/computer-use-engine@5.22.0
  - @memberjunction/ai-reranker@5.22.0
  - @memberjunction/core-actions@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/messaging-adapters@5.22.0
  - @memberjunction/scheduling-engine@5.22.0
  - @memberjunction/templates@5.22.0
  - @memberjunction/testing-engine@5.22.0
  - @memberjunction/ai-recommendations-rex@5.22.0
  - @memberjunction/actions-apollo@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/actions-bizapps-accounting@5.22.0
  - @memberjunction/actions-bizapps-crm@5.22.0
  - @memberjunction/actions-bizapps-formbuilders@5.22.0
  - @memberjunction/actions-bizapps-lms@5.22.0
  - @memberjunction/actions-bizapps-social@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/entity-communications-base@5.22.0
  - @memberjunction/communication-ms-graph@5.22.0
  - @memberjunction/communication-sendgrid@5.22.0
  - @memberjunction/doc-utils@5.22.0
  - @memberjunction/encryption@5.22.0
  - @memberjunction/integration-actions@5.22.0
  - @memberjunction/integration-connectors@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/data-context-server@5.22.0
  - @memberjunction/queue@5.22.0
  - @memberjunction/storage@5.22.0
  - @memberjunction/scheduling-actions@5.22.0
  - @memberjunction/scheduling-engine-base@5.22.0
  - @memberjunction/server-extensions-core@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai-anthropic@5.22.0
  - @memberjunction/ai-azure@5.22.0
  - @memberjunction/ai-bedrock@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/ai-blackforestlabs@5.22.0
  - @memberjunction/ai-cerebras@5.22.0
  - @memberjunction/ai-cohere@5.22.0
  - @memberjunction/ai-elevenlabs@5.22.0
  - @memberjunction/ai-fireworks@5.22.0
  - @memberjunction/ai-gemini@5.22.0
  - @memberjunction/ai-groq@5.22.0
  - @memberjunction/ai-heygen@5.22.0
  - @memberjunction/ai-lmstudio@5.22.0
  - @memberjunction/ai-local-embeddings@5.22.0
  - @memberjunction/ai-minimax@5.22.0
  - @memberjunction/ai-mistral@5.22.0
  - @memberjunction/ai-ollama@5.22.0
  - @memberjunction/ai-openai@5.22.0
  - @memberjunction/ai-openrouter@5.22.0
  - @memberjunction/ai-vertex@5.22.0
  - @memberjunction/ai-zhipu@5.22.0
  - @memberjunction/ai-xai@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [1bf67de]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
  - @memberjunction/ai-vectors-pinecone@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/messaging-adapters@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/server@5.21.0
  - @memberjunction/core-actions@5.21.0
  - @memberjunction/ai-agent-manager@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/computer-use-engine@5.21.0
  - @memberjunction/ai-recommendations-rex@5.21.0
  - @memberjunction/ai-reranker@5.21.0
  - @memberjunction/actions-apollo@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions-bizapps-accounting@5.21.0
  - @memberjunction/actions-bizapps-crm@5.21.0
  - @memberjunction/actions-bizapps-formbuilders@5.21.0
  - @memberjunction/actions-bizapps-lms@5.21.0
  - @memberjunction/actions-bizapps-social@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/codegen-lib@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/entity-communications-base@5.21.0
  - @memberjunction/communication-ms-graph@5.21.0
  - @memberjunction/communication-sendgrid@5.21.0
  - @memberjunction/content-autotagging@5.21.0
  - @memberjunction/doc-utils@5.21.0
  - @memberjunction/encryption@5.21.0
  - @memberjunction/integration-actions@5.21.0
  - @memberjunction/integration-connectors@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/data-context-server@5.21.0
  - @memberjunction/queue@5.21.0
  - @memberjunction/storage@5.21.0
  - @memberjunction/scheduling-actions@5.21.0
  - @memberjunction/scheduling-engine-base@5.21.0
  - @memberjunction/scheduling-engine@5.21.0
  - @memberjunction/server-extensions-core@5.21.0
  - @memberjunction/templates@5.21.0
  - @memberjunction/testing-engine@5.21.0
  - @memberjunction/ai-anthropic@5.21.0
  - @memberjunction/ai-azure@5.21.0
  - @memberjunction/ai-bedrock@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/ai-blackforestlabs@5.21.0
  - @memberjunction/ai-cerebras@5.21.0
  - @memberjunction/ai-cohere@5.21.0
  - @memberjunction/ai-elevenlabs@5.21.0
  - @memberjunction/ai-fireworks@5.21.0
  - @memberjunction/ai-gemini@5.21.0
  - @memberjunction/ai-groq@5.21.0
  - @memberjunction/ai-heygen@5.21.0
  - @memberjunction/ai-lmstudio@5.21.0
  - @memberjunction/ai-local-embeddings@5.21.0
  - @memberjunction/ai-minimax@5.21.0
  - @memberjunction/ai-mistral@5.21.0
  - @memberjunction/ai-ollama@5.21.0
  - @memberjunction/ai-openai@5.21.0
  - @memberjunction/ai-openrouter@5.21.0
  - @memberjunction/ai-vertex@5.21.0
  - @memberjunction/ai-zhipu@5.21.0
  - @memberjunction/ai-xai@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-actions@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/server@5.20.0
  - @memberjunction/ai-agent-manager@5.20.0
  - @memberjunction/messaging-adapters@5.20.0
  - @memberjunction/scheduling-engine@5.20.0
  - @memberjunction/testing-engine@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/computer-use-engine@5.20.0
  - @memberjunction/ai-recommendations-rex@5.20.0
  - @memberjunction/ai-vectors-pinecone@5.20.0
  - @memberjunction/ai-reranker@5.20.0
  - @memberjunction/actions-apollo@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions-bizapps-accounting@5.20.0
  - @memberjunction/actions-bizapps-crm@5.20.0
  - @memberjunction/actions-bizapps-formbuilders@5.20.0
  - @memberjunction/actions-bizapps-lms@5.20.0
  - @memberjunction/actions-bizapps-social@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/codegen-lib@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/entity-communications-base@5.20.0
  - @memberjunction/communication-ms-graph@5.20.0
  - @memberjunction/communication-sendgrid@5.20.0
  - @memberjunction/content-autotagging@5.20.0
  - @memberjunction/doc-utils@5.20.0
  - @memberjunction/encryption@5.20.0
  - @memberjunction/integration-actions@5.20.0
  - @memberjunction/integration-connectors@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/data-context-server@5.20.0
  - @memberjunction/queue@5.20.0
  - @memberjunction/storage@5.20.0
  - @memberjunction/scheduling-actions@5.20.0
  - @memberjunction/scheduling-engine-base@5.20.0
  - @memberjunction/server-extensions-core@5.20.0
  - @memberjunction/templates@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai-anthropic@5.20.0
  - @memberjunction/ai-azure@5.20.0
  - @memberjunction/ai-bedrock@5.20.0
  - @memberjunction/ai-betty-bot@5.20.0
  - @memberjunction/ai-blackforestlabs@5.20.0
  - @memberjunction/ai-cerebras@5.20.0
  - @memberjunction/ai-cohere@5.20.0
  - @memberjunction/ai-elevenlabs@5.20.0
  - @memberjunction/ai-fireworks@5.20.0
  - @memberjunction/ai-gemini@5.20.0
  - @memberjunction/ai-groq@5.20.0
  - @memberjunction/ai-heygen@5.20.0
  - @memberjunction/ai-lmstudio@5.20.0
  - @memberjunction/ai-local-embeddings@5.20.0
  - @memberjunction/ai-minimax@5.20.0
  - @memberjunction/ai-mistral@5.20.0
  - @memberjunction/ai-ollama@5.20.0
  - @memberjunction/ai-openai@5.20.0
  - @memberjunction/ai-openrouter@5.20.0
  - @memberjunction/ai-vertex@5.20.0
  - @memberjunction/ai-zhipu@5.20.0
  - @memberjunction/ai-xai@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-agent-manager@5.19.0
  - @memberjunction/core-actions@5.19.0
  - @memberjunction/server@5.19.0
  - @memberjunction/messaging-adapters@5.19.0
  - @memberjunction/scheduling-engine@5.19.0
  - @memberjunction/testing-engine@5.19.0
  - @memberjunction/codegen-lib@5.19.0
  - @memberjunction/computer-use-engine@5.19.0
  - @memberjunction/ai-engine-base@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/ai-anthropic@5.19.0
  - @memberjunction/ai-azure@5.19.0
  - @memberjunction/ai-bedrock@5.19.0
  - @memberjunction/ai-betty-bot@5.19.0
  - @memberjunction/ai-blackforestlabs@5.19.0
  - @memberjunction/ai-provider-bundle@5.19.0
  - @memberjunction/ai-cerebras@5.19.0
  - @memberjunction/ai-cohere@5.19.0
  - @memberjunction/ai-elevenlabs@5.19.0
  - @memberjunction/ai-fireworks@5.19.0
  - @memberjunction/ai-gemini@5.19.0
  - @memberjunction/ai-groq@5.19.0
  - @memberjunction/ai-heygen@5.19.0
  - @memberjunction/ai-lmstudio@5.19.0
  - @memberjunction/ai-local-embeddings@5.19.0
  - @memberjunction/ai-minimax@5.19.0
  - @memberjunction/ai-mistral@5.19.0
  - @memberjunction/ai-ollama@5.19.0
  - @memberjunction/ai-openai@5.19.0
  - @memberjunction/ai-openrouter@5.19.0
  - @memberjunction/ai-recommendations-rex@5.19.0
  - @memberjunction/ai-vectors-pinecone@5.19.0
  - @memberjunction/ai-vertex@5.19.0
  - @memberjunction/ai-zhipu@5.19.0
  - @memberjunction/ai-xai@5.19.0
  - @memberjunction/ai-reranker@5.19.0
  - @memberjunction/actions-apollo@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/actions-bizapps-accounting@5.19.0
  - @memberjunction/actions-bizapps-crm@5.19.0
  - @memberjunction/actions-bizapps-formbuilders@5.19.0
  - @memberjunction/actions-bizapps-lms@5.19.0
  - @memberjunction/actions-bizapps-social@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/communication-types@5.19.0
  - @memberjunction/entity-communications-base@5.19.0
  - @memberjunction/communication-ms-graph@5.19.0
  - @memberjunction/communication-sendgrid@5.19.0
  - @memberjunction/content-autotagging@5.19.0
  - @memberjunction/doc-utils@5.19.0
  - @memberjunction/encryption@5.19.0
  - @memberjunction/integration-actions@5.19.0
  - @memberjunction/integration-connectors@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/data-context-server@5.19.0
  - @memberjunction/queue@5.19.0
  - @memberjunction/storage@5.19.0
  - @memberjunction/scheduling-actions@5.19.0
  - @memberjunction/scheduling-engine-base@5.19.0
  - @memberjunction/server-extensions-core@5.19.0
  - @memberjunction/templates@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [5f91957]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-agent-manager@5.18.0
  - @memberjunction/core-actions@5.18.0
  - @memberjunction/server@5.18.0
  - @memberjunction/messaging-adapters@5.18.0
  - @memberjunction/scheduling-engine@5.18.0
  - @memberjunction/testing-engine@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/computer-use-engine@5.18.0
  - @memberjunction/ai-reranker@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/codegen-lib@5.18.0
  - @memberjunction/templates@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/ai-vectors-pinecone@5.18.0
  - @memberjunction/communication-ms-graph@5.18.0
  - @memberjunction/content-autotagging@5.18.0
  - @memberjunction/queue@5.18.0
  - @memberjunction/actions-apollo@5.18.0
  - @memberjunction/actions-bizapps-accounting@5.18.0
  - @memberjunction/actions-bizapps-crm@5.18.0
  - @memberjunction/actions-bizapps-formbuilders@5.18.0
  - @memberjunction/actions-bizapps-lms@5.18.0
  - @memberjunction/actions-bizapps-social@5.18.0
  - @memberjunction/integration-actions@5.18.0
  - @memberjunction/scheduling-actions@5.18.0
  - @memberjunction/integration-connectors@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai-anthropic@5.18.0
  - @memberjunction/ai-azure@5.18.0
  - @memberjunction/ai-bedrock@5.18.0
  - @memberjunction/ai-betty-bot@5.18.0
  - @memberjunction/ai-blackforestlabs@5.18.0
  - @memberjunction/ai-cerebras@5.18.0
  - @memberjunction/ai-cohere@5.18.0
  - @memberjunction/ai-elevenlabs@5.18.0
  - @memberjunction/ai-fireworks@5.18.0
  - @memberjunction/ai-gemini@5.18.0
  - @memberjunction/ai-groq@5.18.0
  - @memberjunction/ai-heygen@5.18.0
  - @memberjunction/ai-lmstudio@5.18.0
  - @memberjunction/ai-local-embeddings@5.18.0
  - @memberjunction/ai-minimax@5.18.0
  - @memberjunction/ai-mistral@5.18.0
  - @memberjunction/ai-ollama@5.18.0
  - @memberjunction/ai-openai@5.18.0
  - @memberjunction/ai-openrouter@5.18.0
  - @memberjunction/ai-recommendations-rex@5.18.0
  - @memberjunction/ai-vertex@5.18.0
  - @memberjunction/ai-zhipu@5.18.0
  - @memberjunction/ai-xai@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/entity-communications-base@5.18.0
  - @memberjunction/communication-sendgrid@5.18.0
  - @memberjunction/doc-utils@5.18.0
  - @memberjunction/encryption@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/data-context-server@5.18.0
  - @memberjunction/storage@5.18.0
  - @memberjunction/scheduling-engine-base@5.18.0
  - @memberjunction/server-extensions-core@5.18.0

## 5.17.0

### Patch Changes

- bbfbf5e: Runtime Schema Update (RSU) system with 32 integration lifecycle API endpoints, schema evolution, sync cancellation, watermark filtering, progress polling, and cascade delete fixes.
- ecf8b77: Add Slack and Teams messaging adapters for MJ AI agents with server extension framework
- Updated dependencies [4b6fd2a]
- Updated dependencies [bbfbf5e]
- Updated dependencies [001fd3e]
- Updated dependencies [ecf8b77]
- Updated dependencies [9881045]
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/server@5.17.0
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/codegen-lib@5.17.0
  - @memberjunction/messaging-adapters@5.17.0
  - @memberjunction/server-extensions-core@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/core-actions@5.17.0
  - @memberjunction/integration-actions@5.17.0
  - @memberjunction/integration-connectors@5.17.0
  - @memberjunction/scheduling-engine@5.17.0
  - @memberjunction/ai-agent-manager@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/computer-use-engine@5.17.0
  - @memberjunction/ai-recommendations-rex@5.17.0
  - @memberjunction/ai-vectors-pinecone@5.17.0
  - @memberjunction/ai-reranker@5.17.0
  - @memberjunction/actions-apollo@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions-bizapps-accounting@5.17.0
  - @memberjunction/actions-bizapps-crm@5.17.0
  - @memberjunction/actions-bizapps-formbuilders@5.17.0
  - @memberjunction/actions-bizapps-lms@5.17.0
  - @memberjunction/actions-bizapps-social@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/entity-communications-base@5.17.0
  - @memberjunction/communication-ms-graph@5.17.0
  - @memberjunction/communication-sendgrid@5.17.0
  - @memberjunction/content-autotagging@5.17.0
  - @memberjunction/doc-utils@5.17.0
  - @memberjunction/encryption@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/data-context-server@5.17.0
  - @memberjunction/queue@5.17.0
  - @memberjunction/storage@5.17.0
  - @memberjunction/scheduling-actions@5.17.0
  - @memberjunction/scheduling-engine-base@5.17.0
  - @memberjunction/templates@5.17.0
  - @memberjunction/testing-engine@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai-anthropic@5.17.0
  - @memberjunction/ai-azure@5.17.0
  - @memberjunction/ai-bedrock@5.17.0
  - @memberjunction/ai-betty-bot@5.17.0
  - @memberjunction/ai-blackforestlabs@5.17.0
  - @memberjunction/ai-cerebras@5.17.0
  - @memberjunction/ai-cohere@5.17.0
  - @memberjunction/ai-elevenlabs@5.17.0
  - @memberjunction/ai-fireworks@5.17.0
  - @memberjunction/ai-gemini@5.17.0
  - @memberjunction/ai-groq@5.17.0
  - @memberjunction/ai-heygen@5.17.0
  - @memberjunction/ai-lmstudio@5.17.0
  - @memberjunction/ai-local-embeddings@5.17.0
  - @memberjunction/ai-minimax@5.17.0
  - @memberjunction/ai-mistral@5.17.0
  - @memberjunction/ai-ollama@5.17.0
  - @memberjunction/ai-openai@5.17.0
  - @memberjunction/ai-openrouter@5.17.0
  - @memberjunction/ai-vertex@5.17.0
  - @memberjunction/ai-zhipu@5.17.0
  - @memberjunction/ai-xai@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [526cfb8]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/server@5.16.0
  - @memberjunction/ai-agent-manager@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/computer-use-engine@5.16.0
  - @memberjunction/ai-recommendations-rex@5.16.0
  - @memberjunction/ai-vectors-pinecone@5.16.0
  - @memberjunction/ai-reranker@5.16.0
  - @memberjunction/actions-apollo@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions-bizapps-accounting@5.16.0
  - @memberjunction/actions-bizapps-crm@5.16.0
  - @memberjunction/actions-bizapps-formbuilders@5.16.0
  - @memberjunction/actions-bizapps-lms@5.16.0
  - @memberjunction/actions-bizapps-social@5.16.0
  - @memberjunction/core-actions@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/entity-communications-base@5.16.0
  - @memberjunction/communication-ms-graph@5.16.0
  - @memberjunction/communication-sendgrid@5.16.0
  - @memberjunction/content-autotagging@5.16.0
  - @memberjunction/doc-utils@5.16.0
  - @memberjunction/encryption@5.16.0
  - @memberjunction/integration-actions@5.16.0
  - @memberjunction/integration-connectors@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/data-context-server@5.16.0
  - @memberjunction/queue@5.16.0
  - @memberjunction/storage@5.16.0
  - @memberjunction/scheduling-actions@5.16.0
  - @memberjunction/scheduling-engine-base@5.16.0
  - @memberjunction/scheduling-engine@5.16.0
  - @memberjunction/templates@5.16.0
  - @memberjunction/testing-engine@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai-anthropic@5.16.0
  - @memberjunction/ai-azure@5.16.0
  - @memberjunction/ai-bedrock@5.16.0
  - @memberjunction/ai-betty-bot@5.16.0
  - @memberjunction/ai-blackforestlabs@5.16.0
  - @memberjunction/ai-cerebras@5.16.0
  - @memberjunction/ai-cohere@5.16.0
  - @memberjunction/ai-elevenlabs@5.16.0
  - @memberjunction/ai-fireworks@5.16.0
  - @memberjunction/ai-gemini@5.16.0
  - @memberjunction/ai-groq@5.16.0
  - @memberjunction/ai-heygen@5.16.0
  - @memberjunction/ai-lmstudio@5.16.0
  - @memberjunction/ai-local-embeddings@5.16.0
  - @memberjunction/ai-minimax@5.16.0
  - @memberjunction/ai-mistral@5.16.0
  - @memberjunction/ai-ollama@5.16.0
  - @memberjunction/ai-openai@5.16.0
  - @memberjunction/ai-openrouter@5.16.0
  - @memberjunction/ai-vertex@5.16.0
  - @memberjunction/ai-zhipu@5.16.0
  - @memberjunction/ai-xai@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [95a7b8e]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
- Updated dependencies [ee64a9a]
  - @memberjunction/core@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/core-actions@5.15.0
  - @memberjunction/actions-bizapps-crm@5.15.0
  - @memberjunction/integration-actions@5.15.0
  - @memberjunction/integration-connectors@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-anthropic@5.15.0
  - @memberjunction/ai-azure@5.15.0
  - @memberjunction/ai-bedrock@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-blackforestlabs@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/ai-cerebras@5.15.0
  - @memberjunction/ai-cohere@5.15.0
  - @memberjunction/ai-elevenlabs@5.15.0
  - @memberjunction/ai-fireworks@5.15.0
  - @memberjunction/ai-gemini@5.15.0
  - @memberjunction/ai-groq@5.15.0
  - @memberjunction/ai-heygen@5.15.0
  - @memberjunction/ai-lmstudio@5.15.0
  - @memberjunction/ai-local-embeddings@5.15.0
  - @memberjunction/ai-minimax@5.15.0
  - @memberjunction/ai-mistral@5.15.0
  - @memberjunction/ai-ollama@5.15.0
  - @memberjunction/ai-openai@5.15.0
  - @memberjunction/ai-openrouter@5.15.0
  - @memberjunction/ai-vectors-pinecone@5.15.0
  - @memberjunction/ai-vertex@5.15.0
  - @memberjunction/ai-zhipu@5.15.0
  - @memberjunction/ai-xai@5.15.0
  - @memberjunction/ai-agent-manager@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/computer-use-engine@5.15.0
  - @memberjunction/ai-recommendations-rex@5.15.0
  - @memberjunction/ai-reranker@5.15.0
  - @memberjunction/actions-apollo@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions-bizapps-accounting@5.15.0
  - @memberjunction/actions-bizapps-formbuilders@5.15.0
  - @memberjunction/actions-bizapps-lms@5.15.0
  - @memberjunction/actions-bizapps-social@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/entity-communications-base@5.15.0
  - @memberjunction/communication-ms-graph@5.15.0
  - @memberjunction/communication-sendgrid@5.15.0
  - @memberjunction/content-autotagging@5.15.0
  - @memberjunction/doc-utils@5.15.0
  - @memberjunction/encryption@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/data-context-server@5.15.0
  - @memberjunction/queue@5.15.0
  - @memberjunction/server@5.15.0
  - @memberjunction/storage@5.15.0
  - @memberjunction/scheduling-actions@5.15.0
  - @memberjunction/scheduling-engine-base@5.15.0
  - @memberjunction/scheduling-engine@5.15.0
  - @memberjunction/templates@5.15.0
  - @memberjunction/testing-engine@5.15.0

## 5.14.0

### Patch Changes

- 69b5af4: Add TestQuerySQL resolver and client method for query execution testing, refactor CreateQueryResolver into QuerySystemUserResolver composing CodeGen-generated MJQuery\_ types, add lightweight query catalog for collision detection, unit tests for transitive template composition and ORDER BY stripping, and updated class registration manifests
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/server@5.14.0
  - @memberjunction/integration-connectors@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/ai-openai@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/core-actions@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agent-manager@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/computer-use-engine@5.14.0
  - @memberjunction/ai-recommendations-rex@5.14.0
  - @memberjunction/ai-vectors-pinecone@5.14.0
  - @memberjunction/ai-reranker@5.14.0
  - @memberjunction/actions-apollo@5.14.0
  - @memberjunction/actions-bizapps-accounting@5.14.0
  - @memberjunction/actions-bizapps-crm@5.14.0
  - @memberjunction/actions-bizapps-formbuilders@5.14.0
  - @memberjunction/actions-bizapps-lms@5.14.0
  - @memberjunction/actions-bizapps-social@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/entity-communications-base@5.14.0
  - @memberjunction/communication-ms-graph@5.14.0
  - @memberjunction/communication-sendgrid@5.14.0
  - @memberjunction/content-autotagging@5.14.0
  - @memberjunction/doc-utils@5.14.0
  - @memberjunction/encryption@5.14.0
  - @memberjunction/integration-actions@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/data-context-server@5.14.0
  - @memberjunction/queue@5.14.0
  - @memberjunction/storage@5.14.0
  - @memberjunction/scheduling-actions@5.14.0
  - @memberjunction/scheduling-engine-base@5.14.0
  - @memberjunction/scheduling-engine@5.14.0
  - @memberjunction/templates@5.14.0
  - @memberjunction/testing-engine@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai-minimax@5.14.0
  - @memberjunction/ai-openrouter@5.14.0
  - @memberjunction/ai-zhipu@5.14.0
  - @memberjunction/ai-xai@5.14.0
  - @memberjunction/ai-anthropic@5.14.0
  - @memberjunction/ai-azure@5.14.0
  - @memberjunction/ai-bedrock@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/ai-blackforestlabs@5.14.0
  - @memberjunction/ai-cerebras@5.14.0
  - @memberjunction/ai-cohere@5.14.0
  - @memberjunction/ai-elevenlabs@5.14.0
  - @memberjunction/ai-fireworks@5.14.0
  - @memberjunction/ai-gemini@5.14.0
  - @memberjunction/ai-groq@5.14.0
  - @memberjunction/ai-heygen@5.14.0
  - @memberjunction/ai-lmstudio@5.14.0
  - @memberjunction/ai-local-embeddings@5.14.0
  - @memberjunction/ai-mistral@5.14.0
  - @memberjunction/ai-ollama@5.14.0
  - @memberjunction/ai-vertex@5.14.0

## 5.13.0

### Patch Changes

- 9474e4a: Fix transaction race condition in ExternalChangeDetection concurrent replay by creating per-save provider instances with independent transaction state, sharing the singleton's connection pool
- f72b538: Replace HookRegistry and DynamicPackageLoader with @RegisterClass + ClassFactory middleware pattern, and add GetResolverPaths() to BaseServerMiddleware for auto-discovery of middleware-contributed GraphQL resolvers
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/server@5.13.0
  - @memberjunction/core-actions@5.13.0
  - @memberjunction/ai-agent-manager@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/computer-use-engine@5.13.0
  - @memberjunction/ai-recommendations-rex@5.13.0
  - @memberjunction/ai-vectors-pinecone@5.13.0
  - @memberjunction/ai-reranker@5.13.0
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
  - @memberjunction/communication-ms-graph@5.13.0
  - @memberjunction/communication-sendgrid@5.13.0
  - @memberjunction/content-autotagging@5.13.0
  - @memberjunction/doc-utils@5.13.0
  - @memberjunction/encryption@5.13.0
  - @memberjunction/integration-actions@5.13.0
  - @memberjunction/integration-connectors@5.13.0
  - @memberjunction/integration-engine@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/data-context-server@5.13.0
  - @memberjunction/queue@5.13.0
  - @memberjunction/storage@5.13.0
  - @memberjunction/scheduling-actions@5.13.0
  - @memberjunction/scheduling-engine-base@5.13.0
  - @memberjunction/scheduling-engine@5.13.0
  - @memberjunction/templates@5.13.0
  - @memberjunction/testing-engine@5.13.0
  - @memberjunction/ai-anthropic@5.13.0
  - @memberjunction/ai-azure@5.13.0
  - @memberjunction/ai-bedrock@5.13.0
  - @memberjunction/ai-betty-bot@5.13.0
  - @memberjunction/ai-blackforestlabs@5.13.0
  - @memberjunction/ai-cerebras@5.13.0
  - @memberjunction/ai-cohere@5.13.0
  - @memberjunction/ai-elevenlabs@5.13.0
  - @memberjunction/ai-fireworks@5.13.0
  - @memberjunction/ai-gemini@5.13.0
  - @memberjunction/ai-groq@5.13.0
  - @memberjunction/ai-heygen@5.13.0
  - @memberjunction/ai-lmstudio@5.13.0
  - @memberjunction/ai-local-embeddings@5.13.0
  - @memberjunction/ai-minimax@5.13.0
  - @memberjunction/ai-mistral@5.13.0
  - @memberjunction/ai-ollama@5.13.0
  - @memberjunction/ai-openai@5.13.0
  - @memberjunction/ai-openrouter@5.13.0
  - @memberjunction/ai-vertex@5.13.0
  - @memberjunction/ai-zhipu@5.13.0
  - @memberjunction/ai-xai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0

## 5.12.0

### Minor Changes

- 1e5d181: migration

### Patch Changes

- 7def002: Fix ExternalChangeDetection unquoted string IDs and log spam, add /healthcheck endpoint before auth middleware, return TechnicalDescription in CreateQuery/UpdateQuery mutations, and improve MJCLI config validation errors with env var hints
- Updated dependencies [6f9350c]
- Updated dependencies [05f19ff]
- Updated dependencies [c21c28c]
- Updated dependencies [257512b]
- Updated dependencies [7def002]
- Updated dependencies [93a9f7d]
- Updated dependencies [492de8e]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/integration-actions@5.12.0
  - @memberjunction/integration-connectors@5.12.0
  - @memberjunction/integration-engine@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/core-actions@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/server@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/ai-azure@5.12.0
  - @memberjunction/ai-bedrock@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/scheduling-engine@5.12.0
  - @memberjunction/ai-agent-manager@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/computer-use-engine@5.12.0
  - @memberjunction/ai-recommendations-rex@5.12.0
  - @memberjunction/ai-vectors-pinecone@5.12.0
  - @memberjunction/ai-reranker@5.12.0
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
  - @memberjunction/communication-ms-graph@5.12.0
  - @memberjunction/communication-sendgrid@5.12.0
  - @memberjunction/content-autotagging@5.12.0
  - @memberjunction/doc-utils@5.12.0
  - @memberjunction/encryption@5.12.0
  - @memberjunction/data-context-server@5.12.0
  - @memberjunction/queue@5.12.0
  - @memberjunction/storage@5.12.0
  - @memberjunction/scheduling-actions@5.12.0
  - @memberjunction/scheduling-engine-base@5.12.0
  - @memberjunction/templates@5.12.0
  - @memberjunction/testing-engine@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai-anthropic@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/ai-blackforestlabs@5.12.0
  - @memberjunction/ai-cerebras@5.12.0
  - @memberjunction/ai-cohere@5.12.0
  - @memberjunction/ai-elevenlabs@5.12.0
  - @memberjunction/ai-fireworks@5.12.0
  - @memberjunction/ai-gemini@5.12.0
  - @memberjunction/ai-groq@5.12.0
  - @memberjunction/ai-heygen@5.12.0
  - @memberjunction/ai-lmstudio@5.12.0
  - @memberjunction/ai-local-embeddings@5.12.0
  - @memberjunction/ai-minimax@5.12.0
  - @memberjunction/ai-mistral@5.12.0
  - @memberjunction/ai-ollama@5.12.0
  - @memberjunction/ai-openai@5.12.0
  - @memberjunction/ai-openrouter@5.12.0
  - @memberjunction/ai-vertex@5.12.0
  - @memberjunction/ai-zhipu@5.12.0
  - @memberjunction/ai-xai@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/server@5.11.0
  - @memberjunction/ai-agent-manager@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/computer-use-engine@5.11.0
  - @memberjunction/ai-recommendations-rex@5.11.0
  - @memberjunction/ai-vectors-pinecone@5.11.0
  - @memberjunction/ai-reranker@5.11.0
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
  - @memberjunction/communication-ms-graph@5.11.0
  - @memberjunction/communication-sendgrid@5.11.0
  - @memberjunction/content-autotagging@5.11.0
  - @memberjunction/doc-utils@5.11.0
  - @memberjunction/encryption@5.11.0
  - @memberjunction/integration-connectors@5.11.0
  - @memberjunction/integration-engine@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/data-context-server@5.11.0
  - @memberjunction/queue@5.11.0
  - @memberjunction/storage@5.11.0
  - @memberjunction/scheduling-actions@5.11.0
  - @memberjunction/scheduling-engine-base@5.11.0
  - @memberjunction/scheduling-engine@5.11.0
  - @memberjunction/templates@5.11.0
  - @memberjunction/testing-engine@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai-anthropic@5.11.0
  - @memberjunction/ai-azure@5.11.0
  - @memberjunction/ai-bedrock@5.11.0
  - @memberjunction/ai-betty-bot@5.11.0
  - @memberjunction/ai-blackforestlabs@5.11.0
  - @memberjunction/ai-cerebras@5.11.0
  - @memberjunction/ai-cohere@5.11.0
  - @memberjunction/ai-elevenlabs@5.11.0
  - @memberjunction/ai-fireworks@5.11.0
  - @memberjunction/ai-gemini@5.11.0
  - @memberjunction/ai-groq@5.11.0
  - @memberjunction/ai-heygen@5.11.0
  - @memberjunction/ai-lmstudio@5.11.0
  - @memberjunction/ai-local-embeddings@5.11.0
  - @memberjunction/ai-minimax@5.11.0
  - @memberjunction/ai-mistral@5.11.0
  - @memberjunction/ai-ollama@5.11.0
  - @memberjunction/ai-openai@5.11.0
  - @memberjunction/ai-openrouter@5.11.0
  - @memberjunction/ai-vertex@5.11.0
  - @memberjunction/ai-zhipu@5.11.0
  - @memberjunction/ai-xai@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.10.1
- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/computer-use-engine@5.10.1
- @memberjunction/ai-anthropic@5.10.1
- @memberjunction/ai-azure@5.10.1
- @memberjunction/ai-bedrock@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-blackforestlabs@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/ai-cerebras@5.10.1
- @memberjunction/ai-cohere@5.10.1
- @memberjunction/ai-elevenlabs@5.10.1
- @memberjunction/ai-fireworks@5.10.1
- @memberjunction/ai-gemini@5.10.1
- @memberjunction/ai-groq@5.10.1
- @memberjunction/ai-heygen@5.10.1
- @memberjunction/ai-lmstudio@5.10.1
- @memberjunction/ai-local-embeddings@5.10.1
- @memberjunction/ai-minimax@5.10.1
- @memberjunction/ai-mistral@5.10.1
- @memberjunction/ai-ollama@5.10.1
- @memberjunction/ai-openai@5.10.1
- @memberjunction/ai-openrouter@5.10.1
- @memberjunction/ai-recommendations-rex@5.10.1
- @memberjunction/ai-vectors-pinecone@5.10.1
- @memberjunction/ai-vertex@5.10.1
- @memberjunction/ai-zhipu@5.10.1
- @memberjunction/ai-xai@5.10.1
- @memberjunction/ai-reranker@5.10.1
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
- @memberjunction/communication-ms-graph@5.10.1
- @memberjunction/communication-sendgrid@5.10.1
- @memberjunction/content-autotagging@5.10.1
- @memberjunction/doc-utils@5.10.1
- @memberjunction/encryption@5.10.1
- @memberjunction/integration-connectors@5.10.1
- @memberjunction/integration-engine@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/data-context-server@5.10.1
- @memberjunction/queue@5.10.1
- @memberjunction/server@5.10.1
- @memberjunction/storage@5.10.1
- @memberjunction/scheduling-actions@5.10.1
- @memberjunction/scheduling-engine-base@5.10.1
- @memberjunction/scheduling-engine@5.10.1
- @memberjunction/templates@5.10.1
- @memberjunction/testing-engine@5.10.1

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
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-agent-manager@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/computer-use-engine@5.10.0
  - @memberjunction/ai-recommendations-rex@5.10.0
  - @memberjunction/ai-vectors-pinecone@5.10.0
  - @memberjunction/ai-reranker@5.10.0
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
  - @memberjunction/communication-ms-graph@5.10.0
  - @memberjunction/communication-sendgrid@5.10.0
  - @memberjunction/content-autotagging@5.10.0
  - @memberjunction/doc-utils@5.10.0
  - @memberjunction/encryption@5.10.0
  - @memberjunction/integration-connectors@5.10.0
  - @memberjunction/integration-engine@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/data-context-server@5.10.0
  - @memberjunction/queue@5.10.0
  - @memberjunction/storage@5.10.0
  - @memberjunction/scheduling-actions@5.10.0
  - @memberjunction/scheduling-engine-base@5.10.0
  - @memberjunction/scheduling-engine@5.10.0
  - @memberjunction/templates@5.10.0
  - @memberjunction/testing-engine@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai-anthropic@5.10.0
  - @memberjunction/ai-azure@5.10.0
  - @memberjunction/ai-bedrock@5.10.0
  - @memberjunction/ai-betty-bot@5.10.0
  - @memberjunction/ai-blackforestlabs@5.10.0
  - @memberjunction/ai-cerebras@5.10.0
  - @memberjunction/ai-cohere@5.10.0
  - @memberjunction/ai-elevenlabs@5.10.0
  - @memberjunction/ai-fireworks@5.10.0
  - @memberjunction/ai-gemini@5.10.0
  - @memberjunction/ai-groq@5.10.0
  - @memberjunction/ai-heygen@5.10.0
  - @memberjunction/ai-lmstudio@5.10.0
  - @memberjunction/ai-local-embeddings@5.10.0
  - @memberjunction/ai-minimax@5.10.0
  - @memberjunction/ai-mistral@5.10.0
  - @memberjunction/ai-ollama@5.10.0
  - @memberjunction/ai-openai@5.10.0
  - @memberjunction/ai-openrouter@5.10.0
  - @memberjunction/ai-vertex@5.10.0
  - @memberjunction/ai-zhipu@5.10.0
  - @memberjunction/ai-xai@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [89b6abe]
- Updated dependencies [194ddf2]
  - @memberjunction/core-actions@5.9.0
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/integration-connectors@5.9.0
  - @memberjunction/integration-engine@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/server@5.9.0
  - @memberjunction/ai-agent-manager@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/computer-use-engine@5.9.0
  - @memberjunction/ai-recommendations-rex@5.9.0
  - @memberjunction/ai-reranker@5.9.0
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
  - @memberjunction/communication-ms-graph@5.9.0
  - @memberjunction/communication-sendgrid@5.9.0
  - @memberjunction/content-autotagging@5.9.0
  - @memberjunction/doc-utils@5.9.0
  - @memberjunction/encryption@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/queue@5.9.0
  - @memberjunction/storage@5.9.0
  - @memberjunction/scheduling-actions@5.9.0
  - @memberjunction/scheduling-engine-base@5.9.0
  - @memberjunction/scheduling-engine@5.9.0
  - @memberjunction/templates@5.9.0
  - @memberjunction/testing-engine@5.9.0
  - @memberjunction/ai-anthropic@5.9.0
  - @memberjunction/ai-azure@5.9.0
  - @memberjunction/ai-bedrock@5.9.0
  - @memberjunction/ai-betty-bot@5.9.0
  - @memberjunction/ai-blackforestlabs@5.9.0
  - @memberjunction/ai-cerebras@5.9.0
  - @memberjunction/ai-cohere@5.9.0
  - @memberjunction/ai-elevenlabs@5.9.0
  - @memberjunction/ai-fireworks@5.9.0
  - @memberjunction/ai-gemini@5.9.0
  - @memberjunction/ai-groq@5.9.0
  - @memberjunction/ai-heygen@5.9.0
  - @memberjunction/ai-lmstudio@5.9.0
  - @memberjunction/ai-local-embeddings@5.9.0
  - @memberjunction/ai-minimax@5.9.0
  - @memberjunction/ai-mistral@5.9.0
  - @memberjunction/ai-ollama@5.9.0
  - @memberjunction/ai-openai@5.9.0
  - @memberjunction/ai-openrouter@5.9.0
  - @memberjunction/ai-vectors-pinecone@5.9.0
  - @memberjunction/ai-vertex@5.9.0
  - @memberjunction/ai-zhipu@5.9.0
  - @memberjunction/ai-xai@5.9.0
  - @memberjunction/data-context-server@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [064cf3a]
- Updated dependencies [4b26456]
- Updated dependencies [0753249]
  - @memberjunction/server@5.8.0
  - @memberjunction/actions-bizapps-lms@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/ai-agent-manager@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/ai-reranker@5.8.0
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
  - @memberjunction/communication-ms-graph@5.8.0
  - @memberjunction/communication-sendgrid@5.8.0
  - @memberjunction/content-autotagging@5.8.0
  - @memberjunction/doc-utils@5.8.0
  - @memberjunction/encryption@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/data-context-server@5.8.0
  - @memberjunction/queue@5.8.0
  - @memberjunction/storage@5.8.0
  - @memberjunction/scheduling-actions@5.8.0
  - @memberjunction/scheduling-engine-base@5.8.0
  - @memberjunction/scheduling-engine@5.8.0
  - @memberjunction/templates@5.8.0
  - @memberjunction/testing-engine@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/ai-reranker@5.7.0
  - @memberjunction/core-actions@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/communication-ms-graph@5.7.0
  - @memberjunction/content-autotagging@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/queue@5.7.0
  - @memberjunction/server@5.7.0
  - @memberjunction/templates@5.7.0
  - @memberjunction/testing-engine@5.7.0
  - @memberjunction/ai-agent-manager@5.7.0
  - @memberjunction/scheduling-engine@5.7.0
  - @memberjunction/actions-apollo@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/actions-bizapps-accounting@5.7.0
  - @memberjunction/actions-bizapps-crm@5.7.0
  - @memberjunction/actions-bizapps-formbuilders@5.7.0
  - @memberjunction/actions-bizapps-lms@5.7.0
  - @memberjunction/actions-bizapps-social@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/entity-communications-base@5.7.0
  - @memberjunction/communication-sendgrid@5.7.0
  - @memberjunction/doc-utils@5.7.0
  - @memberjunction/encryption@5.7.0
  - @memberjunction/data-context-server@5.7.0
  - @memberjunction/storage@5.7.0
  - @memberjunction/scheduling-actions@5.7.0
  - @memberjunction/scheduling-engine-base@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [cf9ac82]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/core-actions@5.6.0
  - @memberjunction/ai-agent-manager@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/ai-reranker@5.6.0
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
  - @memberjunction/communication-ms-graph@5.6.0
  - @memberjunction/communication-sendgrid@5.6.0
  - @memberjunction/content-autotagging@5.6.0
  - @memberjunction/doc-utils@5.6.0
  - @memberjunction/encryption@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/data-context-server@5.6.0
  - @memberjunction/queue@5.6.0
  - @memberjunction/server@5.6.0
  - @memberjunction/storage@5.6.0
  - @memberjunction/scheduling-actions@5.6.0
  - @memberjunction/scheduling-engine-base@5.6.0
  - @memberjunction/scheduling-engine@5.6.0
  - @memberjunction/templates@5.6.0
  - @memberjunction/testing-engine@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0

## 5.5.0

### Patch Changes

- a1648c5: Add MiniMax AI provider package, add MiniMax and Gemini 3.1 Pro models to AI model catalog, fix ng-conversations to prevent client from overwriting server-completed conversation details, and align metadata files with SQL logger output to prevent phantom mj-sync updates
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
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/server@5.5.0
  - @memberjunction/ai-agent-manager@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/ai-reranker@5.5.0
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
  - @memberjunction/communication-ms-graph@5.5.0
  - @memberjunction/communication-sendgrid@5.5.0
  - @memberjunction/content-autotagging@5.5.0
  - @memberjunction/doc-utils@5.5.0
  - @memberjunction/encryption@5.5.0
  - @memberjunction/data-context-server@5.5.0
  - @memberjunction/queue@5.5.0
  - @memberjunction/storage@5.5.0
  - @memberjunction/scheduling-actions@5.5.0
  - @memberjunction/scheduling-engine-base@5.5.0
  - @memberjunction/scheduling-engine@5.5.0
  - @memberjunction/templates@5.5.0
  - @memberjunction/testing-engine@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.4.1
- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai-engine-base@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/ai-reranker@5.4.1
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
- @memberjunction/communication-ms-graph@5.4.1
- @memberjunction/communication-sendgrid@5.4.1
- @memberjunction/content-autotagging@5.4.1
- @memberjunction/doc-utils@5.4.1
- @memberjunction/encryption@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/data-context-server@5.4.1
- @memberjunction/queue@5.4.1
- @memberjunction/server@5.4.1
- @memberjunction/storage@5.4.1
- @memberjunction/scheduling-actions@5.4.1
- @memberjunction/scheduling-engine-base@5.4.1
- @memberjunction/scheduling-engine@5.4.1
- @memberjunction/templates@5.4.1
- @memberjunction/testing-engine@5.4.1

## 5.4.0

### Patch Changes

- c9a760c: no migration
- Updated dependencies [8a11457]
- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
- Updated dependencies [cde53a9]
- Updated dependencies [9604926]
  - @memberjunction/server@5.4.0
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/actions-bizapps-lms@5.4.0
  - @memberjunction/ai-agent-manager@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/ai-reranker@5.4.0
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
  - @memberjunction/communication-ms-graph@5.4.0
  - @memberjunction/communication-sendgrid@5.4.0
  - @memberjunction/content-autotagging@5.4.0
  - @memberjunction/doc-utils@5.4.0
  - @memberjunction/encryption@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/queue@5.4.0
  - @memberjunction/storage@5.4.0
  - @memberjunction/scheduling-actions@5.4.0
  - @memberjunction/scheduling-engine-base@5.4.0
  - @memberjunction/scheduling-engine@5.4.0
  - @memberjunction/templates@5.4.0
  - @memberjunction/testing-engine@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/data-context-server@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/server@5.3.1
- @memberjunction/ai-agent-manager@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/ai-reranker@5.3.1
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
- @memberjunction/communication-ms-graph@5.3.1
- @memberjunction/communication-sendgrid@5.3.1
- @memberjunction/content-autotagging@5.3.1
- @memberjunction/doc-utils@5.3.1
- @memberjunction/encryption@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/data-context-server@5.3.1
- @memberjunction/queue@5.3.1
- @memberjunction/storage@5.3.1
- @memberjunction/scheduling-actions@5.3.1
- @memberjunction/scheduling-engine-base@5.3.1
- @memberjunction/scheduling-engine@5.3.1
- @memberjunction/templates@5.3.1
- @memberjunction/testing-engine@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [a6aea29]
- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/server@5.3.0
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-agent-manager@5.3.0
  - @memberjunction/core-actions@5.3.0
  - @memberjunction/scheduling-engine@5.3.0
  - @memberjunction/testing-engine@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/ai-reranker@5.3.0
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
  - @memberjunction/communication-ms-graph@5.3.0
  - @memberjunction/communication-sendgrid@5.3.0
  - @memberjunction/content-autotagging@5.3.0
  - @memberjunction/doc-utils@5.3.0
  - @memberjunction/encryption@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/queue@5.3.0
  - @memberjunction/storage@5.3.0
  - @memberjunction/scheduling-actions@5.3.0
  - @memberjunction/scheduling-engine-base@5.3.0
  - @memberjunction/templates@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/data-context-server@5.3.0
  - @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server@5.2.0
  - @memberjunction/doc-utils@5.2.0
  - @memberjunction/ai-agent-manager@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/ai-reranker@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/core-actions@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/entity-communications-base@5.2.0
  - @memberjunction/scheduling-engine-base@5.2.0
  - @memberjunction/scheduling-engine@5.2.0
  - @memberjunction/templates@5.2.0
  - @memberjunction/actions-apollo@5.2.0
  - @memberjunction/actions-bizapps-accounting@5.2.0
  - @memberjunction/actions-bizapps-crm@5.2.0
  - @memberjunction/actions-bizapps-formbuilders@5.2.0
  - @memberjunction/actions-bizapps-lms@5.2.0
  - @memberjunction/actions-bizapps-social@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/communication-ms-graph@5.2.0
  - @memberjunction/communication-sendgrid@5.2.0
  - @memberjunction/content-autotagging@5.2.0
  - @memberjunction/encryption@5.2.0
  - @memberjunction/queue@5.2.0
  - @memberjunction/storage@5.2.0
  - @memberjunction/scheduling-actions@5.2.0
  - @memberjunction/testing-engine@5.2.0
  - @memberjunction/data-context-server@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0

## 5.1.0

### Minor Changes

- 61079e9: Add Open App system for installing, managing, and removing third-party apps via `mj app` CLI commands. Includes manifest validation, dependency resolution, schema isolation, migration execution, npm package management, and config-manager integration.

### Patch Changes

- f426d43: Fix CodeGen to apply excludeSchemas filter consistently across all generators (TypeScript, Angular, GraphQL), not just SQL generation. Also adds cleanup for orphaned Angular entity form directories when entities are renamed or deleted.
  - @memberjunction/ai-agent-manager@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/ai-reranker@5.1.0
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
  - @memberjunction/communication-ms-graph@5.1.0
  - @memberjunction/communication-sendgrid@5.1.0
  - @memberjunction/content-autotagging@5.1.0
  - @memberjunction/doc-utils@5.1.0
  - @memberjunction/encryption@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/data-context-server@5.1.0
  - @memberjunction/queue@5.1.0
  - @memberjunction/server@5.1.0
  - @memberjunction/storage@5.1.0
  - @memberjunction/scheduling-actions@5.1.0
  - @memberjunction/scheduling-engine-base@5.1.0
  - @memberjunction/scheduling-engine@5.1.0
  - @memberjunction/templates@5.1.0
  - @memberjunction/testing-engine@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 786a390: Remove explicit 3.0 references in several areas
- 737b56b: Add SimpleQueryFieldInfo for query field lineage tracking in InteractiveComponents, sync DeleteOptionsInput fields with server schema in GraphQLDataProvider, and flatten tsconfig files in distribution for cleaner package builds
- Updated dependencies [786a390]
- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/server@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ai-agent-manager@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/ai-reranker@5.0.0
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
  - @memberjunction/communication-ms-graph@5.0.0
  - @memberjunction/communication-sendgrid@5.0.0
  - @memberjunction/content-autotagging@5.0.0
  - @memberjunction/doc-utils@5.0.0
  - @memberjunction/encryption@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/data-context-server@5.0.0
  - @memberjunction/queue@5.0.0
  - @memberjunction/storage@5.0.0
  - @memberjunction/scheduling-actions@5.0.0
  - @memberjunction/scheduling-engine-base@5.0.0
  - @memberjunction/scheduling-engine@5.0.0
  - @memberjunction/templates@5.0.0
  - @memberjunction/testing-engine@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [c433302]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/communication-ms-graph@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-agent-manager@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/ai-reranker@4.4.0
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
  - @memberjunction/communication-sendgrid@4.4.0
  - @memberjunction/content-autotagging@4.4.0
  - @memberjunction/doc-utils@4.4.0
  - @memberjunction/encryption@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/data-context-server@4.4.0
  - @memberjunction/queue@4.4.0
  - @memberjunction/server@4.4.0
  - @memberjunction/storage@4.4.0
  - @memberjunction/scheduling-actions@4.4.0
  - @memberjunction/scheduling-engine-base@4.4.0
  - @memberjunction/scheduling-engine@4.4.0
  - @memberjunction/templates@4.4.0
  - @memberjunction/testing-engine@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@4.3.1
- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai-engine-base@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/ai-reranker@4.3.1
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
- @memberjunction/communication-ms-graph@4.3.1
- @memberjunction/communication-sendgrid@4.3.1
- @memberjunction/content-autotagging@4.3.1
- @memberjunction/doc-utils@4.3.1
- @memberjunction/encryption@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/core-entities-server@4.3.1
- @memberjunction/data-context-server@4.3.1
- @memberjunction/queue@4.3.1
- @memberjunction/server@4.3.1
- @memberjunction/storage@4.3.1
- @memberjunction/scheduling-actions@4.3.1
- @memberjunction/scheduling-engine-base@4.3.1
- @memberjunction/scheduling-engine@4.3.1
- @memberjunction/templates@4.3.1
- @memberjunction/testing-engine@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/server@4.3.0
  - @memberjunction/ai-agent-manager@4.3.0
  - @memberjunction/core-actions@4.3.0
  - @memberjunction/scheduling-engine@4.3.0
  - @memberjunction/testing-engine@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/ai-reranker@4.3.0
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
  - @memberjunction/communication-ms-graph@4.3.0
  - @memberjunction/communication-sendgrid@4.3.0
  - @memberjunction/content-autotagging@4.3.0
  - @memberjunction/doc-utils@4.3.0
  - @memberjunction/encryption@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/data-context-server@4.3.0
  - @memberjunction/queue@4.3.0
  - @memberjunction/storage@4.3.0
  - @memberjunction/scheduling-actions@4.3.0
  - @memberjunction/scheduling-engine-base@4.3.0
  - @memberjunction/templates@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/server@4.2.0
  - @memberjunction/ai-agent-manager@4.2.0
  - @memberjunction/ai-agents@4.2.0
  - @memberjunction/ai-engine-base@4.2.0
  - @memberjunction/ai-core-plus@4.2.0
  - @memberjunction/ai-provider-bundle@4.2.0
  - @memberjunction/ai-reranker@4.2.0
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
  - @memberjunction/communication-ms-graph@4.2.0
  - @memberjunction/communication-sendgrid@4.2.0
  - @memberjunction/content-autotagging@4.2.0
  - @memberjunction/doc-utils@4.2.0
  - @memberjunction/encryption@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/core-entities@4.2.0
  - @memberjunction/core-entities-server@4.2.0
  - @memberjunction/data-context-server@4.2.0
  - @memberjunction/queue@4.2.0
  - @memberjunction/storage@4.2.0
  - @memberjunction/scheduling-actions@4.2.0
  - @memberjunction/scheduling-engine-base@4.2.0
  - @memberjunction/scheduling-engine@4.2.0
  - @memberjunction/templates@4.2.0
  - @memberjunction/testing-engine@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/actions-bizapps-formbuilders@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-actions@4.1.0
  - @memberjunction/data-context-server@4.1.0
  - @memberjunction/content-autotagging@4.1.0
  - @memberjunction/templates@4.1.0
  - @memberjunction/storage@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/communication-ms-graph@4.1.0
  - @memberjunction/server@4.1.0
  - @memberjunction/scheduling-engine@4.1.0
  - @memberjunction/ai-agent-manager@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/ai-reranker@4.1.0
  - @memberjunction/actions-apollo@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions-bizapps-accounting@4.1.0
  - @memberjunction/actions-bizapps-crm@4.1.0
  - @memberjunction/actions-bizapps-lms@4.1.0
  - @memberjunction/actions-bizapps-social@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/entity-communications-base@4.1.0
  - @memberjunction/communication-sendgrid@4.1.0
  - @memberjunction/doc-utils@4.1.0
  - @memberjunction/encryption@4.1.0
  - @memberjunction/queue@4.1.0
  - @memberjunction/scheduling-actions@4.1.0
  - @memberjunction/scheduling-engine-base@4.1.0
  - @memberjunction/testing-engine@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 7aa23e7: 4.0
- 5f6306c: 4.0

### Minor Changes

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
- Updated dependencies [7aa23e7]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/communication-ms-graph@4.0.0
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/server@4.0.0
  - @memberjunction/ai-agent-manager@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/ai-reranker@4.0.0
  - @memberjunction/actions-apollo@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions-bizapps-accounting@4.0.0
  - @memberjunction/actions-bizapps-crm@4.0.0
  - @memberjunction/actions-bizapps-formbuilders@4.0.0
  - @memberjunction/actions-bizapps-lms@4.0.0
  - @memberjunction/actions-bizapps-social@4.0.0
  - @memberjunction/core-actions@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/entity-communications-base@4.0.0
  - @memberjunction/communication-sendgrid@4.0.0
  - @memberjunction/content-autotagging@4.0.0
  - @memberjunction/doc-utils@4.0.0
  - @memberjunction/encryption@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/data-context-server@4.0.0
  - @memberjunction/queue@4.0.0
  - @memberjunction/storage@4.0.0
  - @memberjunction/scheduling-actions@4.0.0
  - @memberjunction/scheduling-engine-base@4.0.0
  - @memberjunction/scheduling-engine@4.0.0
  - @memberjunction/templates@4.0.0
  - @memberjunction/testing-engine@4.0.0

## 3.4.0

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [e552e5f]
- Updated dependencies [a3961d5]
  - @memberjunction/server@3.4.0
  - @memberjunction/core@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ad32a98]
- Updated dependencies [6ccd9d0]
- Updated dependencies [3f17579]
  - @memberjunction/server@3.3.0
  - @memberjunction/core@3.3.0

## 3.2.0

### Minor Changes

- 6806a6c: Add enterprise file storage accounts with credential-based authentication

### Patch Changes

- Updated dependencies [cbd2714]
- Updated dependencies [582ca0c]
  - @memberjunction/server@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- Updated dependencies [8c0b624]
  - @memberjunction/server@3.1.1
  - @memberjunction/core@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/server@3.0.0
  - @memberjunction/core@3.0.0
