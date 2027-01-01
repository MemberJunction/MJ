# @memberjunction/predictive-studio

## 6.3.0-edge.9

### Patch Changes

- 5db905b: Consistent handling of encrypted fields in record change history, snapshots, restores and archives:
  - One shared rule for encrypted (`Encrypt = true`) fields, including fields inherited through IS-A, in `MJ: Record Changes` (`FullRecordJSON`, `ChangesJSON`, `ChangesDescription`) on create, update and delete. Values are stored in their stored encrypted form or as the `[!ENCRYPTED$]` placeholder. Empty values are left as they are.
  - Version label snapshots store encrypted fields in their stored encrypted form, so labels can restore them. A label restore reads the stored snapshot on the server (still leaving out fields the user may not read) and decrypts fields that are marked Encrypt, including fields inherited through IS-A. A field that is no longer marked Encrypt keeps its current value and is reported when its snapshot value is in stored encrypted form. Restores never write the placeholder or a value that can't be decrypted: those fields keep their current value and are listed in the result and in the restore audit record.
  - The record changes and form restore UIs skip only the placeholder; values in their stored encrypted form are restored.
  - Archive documents, including cascade batches of dependent records, store encrypted fields in their stored encrypted form. Archiving fails instead of storing the placeholder. Archive documents record which fields were encrypted (`encryptedFields`), and restores decrypt only those fields; other values are written as they are. Documents written before this was recorded decrypt only fields that are marked Encrypt now. A placeholder or a value that can't be decrypted leaves the field unchanged and is listed in the result (`FieldsNotRestored`, `Warning`) and in the restore action's message.
  - External change detection decrypts inherited encrypted fields before comparing, and logs the entity and field name when a value can't be decrypted.
  - New `mj encrypt scrub-record-changes` command (dry run by default, `--commit` to apply) and a matching action bring existing history rows in line. Rows that can't be read are reported as failed with their IDs. Enabling encryption on a field runs the same step, and works with keys stored in environment variables.

  Upgrade notes:
  - `BaseArchiveDriver.BuildArchiveDocument` is now async. Custom archive drivers that call it must `await` it.
  - Archive files and version label snapshots written by earlier versions keep their original content; the scrub command covers `MJ: Record Changes` only.
  - `mj encrypt scrub-record-changes --commit` can't be undone. Take a database backup first.

- fdd066b: Sign-in, authorization and server default updates:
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

- bf182b1: Harden template compilation, action authorization, transport boundaries, entity write policies, and runtime resource limits across MJ core packages:
  - **Template engine & preloading:** Restrict compiler-internal loop identifiers (`loop`, `t_*`, etc.), async loop tags, and file-loader tags (`include`/`import`/`from`/`extends`) in `NunjucksCompileGuard`; enforce an explicit keyword allowlist (`AIModel`, `AllowFormatting`) on `{% AIPrompt %}` tags; preserve compile guards across `SetupNunjucks()`; enforce principal visibility, render budgets, and closed-scope isolation in template extensions while allowing server-rendered prompts (such as agent/voice prompts) to render for widget guests and non-template-reader users; parse `EntityDocumentTemplateParserBase` expressions in a single plan over original source (custom entity document functions are no longer evaluated); project `AgentDataPreloader` rows as plain objects per acting user; pin `nunjucks` to `3.2.4` across all workspace consumers and installer templates.
  - **Action engine, scheduled jobs & bindings:** Enforce server-owned `ActionExecutionPrincipal`/`ActionExecutionContext` and `ActionExecutionPolicy` inside `ActionEngineServer.RunAction` across GraphQL, MCP, routines, scheduled jobs, record processors, autotag pipelines, and nested workflow actions (supporting `RunNestedAction` for fixed server-declared helper actions, schema-declared child→parent wrappers, and runtime `actionChanges` with `mode: 'add'`); enforce write-time authorization on agent action, agent step, skill action, agent skill, entity action, invocation, and filter bindings; backfill NULL-owner shipped scheduled jobs to the system user on startup (even when `scheduledJobs.systemUserEmail` names a custom user), auto-assign ownership when an Owner activates an ownerless shipped job, run scheduler ticks and task-graph passes as fresh action roots (`RunAsActionRoot`), and refuse ownerless execution and non-Owner hijacking of other users' jobs; support alias-aware API key scope evaluation (`ID` and `Name`) and expose the `ResourcePattern` field in the Explorer API key creation dialog for non-Owner keys.
  - **Transport, multi-tenancy & administrative resolvers:** Enforce subscription-only execution and depth/alias/batch limits over HTTP and `graphql-ws`; remove global provider fallback in `TransactionGroupResolver`; add fail-closed multi-tenancy `PreDelete` and stored-row truth loading for tenant-scoped updates (admins now require a valid tenant header when multi-tenancy is enabled for tenant-scoped entities, while unscoped shared core entities remain readable without a tenant context); guard all four `IntegrationDiscoveryResolver` mutations and all `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver` operations via `RequireAdministrativeAccess` (**note:** user API keys—including Owner user API keys—are rejected on `RSUResolver`, `RunTestResolver`, and `VectorizeEntityResolver`, which now require either the System API Key `x-mj-api-key` or an interactive Owner JWT); prevent non-Owner API key forging, scope escalation, or reactivation while still allowing Owners to revoke deactivated users' keys; add `Owner`-only server guards on core configuration entities (with system-user bookkeeping for MCP `LastSyncAt`) and entity-permission-backed template-write guards on `MJ: Template Contents` and `MJ: AI Prompts`.
  - **Diagnostics, error redaction, authentication & runtime policies:** Keep encryption key lookup metadata out of client responses and `.mjdiag` bundles while emitting deduplicated server-side warnings via `WithoutDiagnosticCapture`; redact raw database driver errors and unmarked application resolver errors (`"The operation failed."`) across GraphQL, REST, MCP, and A2A while preserving server-side diagnostic logs, client-safe validation/conflict/`REMOTE_BROWSER_REFUSED`/GraphQL protocol (`Unknown argument`, etc.) messages, and internal server diagnostics for ad-hoc SQL classification; keep `userHandling.requireVerifiedEmail` default `false` (opt-in `true` or implied by `inviteOnly: true`), treat local-dev tokens as verified internal identities, keep `verifiedEmailOptionalProviders` working for Entra ID tokens carrying only `preferred_username`, and skip `MJ: Authentication Providers` database rows whose `Name` matches a server-configured or environment-discovered provider (such as `'auth0'`) so database rows cannot override server configuration (**upgrade note:** installs that set provider env variables alongside a same-named `MJ: Authentication Providers` row to enable per-provider `requireVerifiedEmail` should move the provider into `mj.config.cjs` `authProviders`, enable global `userHandling.requireVerifiedEmail: true`, or remove the env variables); require verified-sender authentication evidence on inbound email wake triggers; keep `<mj-react-component>` defaulting to `'in-realm'` with opt-in `'iframe-opaque'` and approval-gated isolation policy; add `usage` and read-limit (`limits.resourceGuards`) settings, with default limits per user per day of `$10` of direct AI use (`usage.DailyCostUsd`, which also counts the user's agent runs) and `100` message recipients (`usage.DailyRecipients`) (**upgrade note:** both are on by default; raise them in `mj.config.cjs`, see "Usage and read limits" in the MJServer README), token/model-price-based daily AI usage reservations across `ExecuteSimplePrompt`, `EmbedText`, `RunAIPrompt`, and inline `{% AIPrompt %}` template tags (exempting system-key callers consistently), multi-channel recipient policy and daily caps on `send-single-message` (with a standalone default policy for CLI hosts), and request-scoped read/batch ceilings (`MaxViewRows: 10,000`, `MaxBatchItems: 100`) with `ServerOperationScopeManager.RunWithUnboundedRead` for trusted server scans and full-refresh fallback for differential cache overflow; gate the CodeGen database pool behind Runtime Schema Update enablement and verify read-only/ad-hoc pools independently; stop `CodeGenLib` from auto-granting `UI` read permission on newly created entities; add a reusable multi-principal live verification harness (`scripts/security/live-security-verification.mjs`).

- Updated dependencies [86b37a2]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [f0ddf1c]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [0b7f0f1]
- Updated dependencies [9031c11]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [221c32f]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [50e2c45]
- Updated dependencies [84c62db]
- Updated dependencies [c9e096d]
  - @memberjunction/ai-agents@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/scheduling-engine@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/testing-engine@6.3.0-edge.9
  - @memberjunction/record-set-processor@6.3.0-edge.9
  - @memberjunction/storage@6.3.0-edge.9
  - @memberjunction/feature-pipelines@6.3.0-edge.9
  - @memberjunction/record-set-processor-base@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/predictive-studio-core@6.3.0-edge.9
  - @memberjunction/scheduling-base-types@6.3.0-edge.9
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 78100ae: Fix concurrency, lease-fencing, state-machine, checkpoint-resume, and ordering bugs across Content Pipeline, Feature Pipelines, OpenApp Engine, Predictive Studio, Record Set Processor, TaskGraph, and Work Queue packages:
  - **@memberjunction/content-pipeline**: Guard static browser launch/disconnect and idle-timer replacement in `HeadlessPageRenderer`; suppress post-abort commits, child persistence, orphan sweeps, and owning-item settlements, leave chunks of a concurrent owner alone when sweeping superseded chunks, and withdraw the chunks that a cancelled delivery created in `PipelineProcessor`; serialize in-process child adoptions and revert cross-process cyclic adoptions with cache-bypassed ancestor reads in `WorkingRecordCommitter`.
  - **@memberjunction/feature-pipelines**: Capture `FeatureValueCacheService` write timestamps after acquiring open-row locks and ensure monotonic `ComputedAt` ordering; restrict latest-value reads to open rows when not excluding a run; recover from a duplicate key of a concurrent insert, recognised by the typed constraint violation of the save, and run that insert in a nested savepoint so that PostgreSQL can continue the transaction; lock pipeline versions transactionally on PostgreSQL (`pg_advisory_xact_lock` + `FOR UPDATE`); verify stored passing results match active `Activation` test, metric, and threshold in `FeaturePipelineVersionService`.
  - **@memberjunction/feature-pipelines-engine**: Serialize `FeaturePipelineVersionSteward.Backfill` per pipeline and withhold `MarkBackfilled` when re-derivation defers or skips records; isolate non-stale records from re-derivation deferral in `InferProcessor` dedup groups and guard fan-out writes against mid-batch lease loss; enforce consistent version-pin checks during `FeaturePipelineGoldenSetDriver` evaluation of unregistered pins, except for escalated cases, which carry the pin of the escalation target.
  - **@memberjunction/open-app-engine**: Prevent `InstallApp` and `UpgradeApp` from advancing linear `LastCompletedStep` past un-checkpointed npm-install failures; keep `UpgradeApp` resumable after post-`RecordUpdated` hook or dependency failures; serialize co-tenant schema teardown within one process and count a `Removing` app as a user of the schema until its database cleanup is done; avoid marking healthy apps `Error` on pre-mutation throws; reject `Removed` apps in `UpgradeApp`, and in `RemoveApp` unless a schema that was kept can now be dropped.
  - **@memberjunction/predictive-studio**: Persist monotonic lease epochs and fenced run IDs on a step of the session run in `AgentSessionLease` so live holders cannot be preempted by stale or resumed earlier runs; add savepoint-guarded single-shot lock acquisition (`PublishLocks.TryAcquireOnce`) for refusal recording; enforce `OnlyWhenNoPublished` and `AllowedFromStatuses` under locks in `LifecycleGate` and `PredictiveStudioRegistryCheckJobDriver` so concurrent promotions are never overwritten or archived.
  - **@memberjunction/record-set-processor**: Lock the run's row from the status check to the save in `RecordProcessControlOperations`, so a pause, resume or cancel request cannot overwrite a run that finishes at the same time (these operations need Update permission on `MJ: Process Runs`); read a pause or cancel request before each progress save in `GenericProcessRunTracker`; isolate per-record errors/signals, propagate `CanProcessBatch()`, and key batch results by `DeliveryID` in `WriteBackProcessor` and `RecordSetProcessor`; deduplicate batch watermark writes and retry insert collisions as updates in `WatermarkService`, with an uncached read of the row.
  - **@memberjunction/task-graph**: Serialize governance pause persistence, flushes, and `ApproveAndResumePausedGraph` per graph with monotonic pause epochs in `TaskGraphGovernanceCoordinator`; serialize queued graph materialization and empty-graph cancellation under `TaskGraphParentLockResource` with terminal-status guards in `TaskGraphService`; reload and lock waiting-step configuration updates and terminal transitions under `TaskGraphWaitingStepLockResource` in `WaitingStepRunner`, `ForEachEnqueueCoordinator`, and `TaskGraphService`; settle a finished fan-out under the same lock that stores its last item, and let the next sweep settle one whose write failed; store the item completions of a fan-out that arrive together in one locked write, reject a completion when the lookup of its step fails so that the queue delivers it again, and refuse an item number outside the fan-out; set the lock timeout with `set_config` on PostgreSQL, where the provider quoted the `LOCAL` of `SET LOCAL` and every locked operation failed.
  - **@memberjunction/work-queue-aws**: Key `SqsTransportConsumer` delivery tracking by `(DeliveryID, LeaseToken)` so concurrent redeliveries cannot overwrite or clear each other's receipt metadata; check `Delete` results in `AwsTransportOperator` and isolate per-item errors in `RestoreVisibility`; hold back subsequent messages in FIFO `MessageGroupId` groups after precheck failures in `PublishToSns`.
  - **@memberjunction/work-queue-azure**: Bind session handles to receiver identity in `SdkServiceBusGateway` so stale handles cannot renew or close live redelivered session receivers; prevent duplicate delivery on delayed retries in `CreateServiceBusFunctionHandler` and throw when dead-letter actions are unavailable; renew lock ownership before scheduling delayed retries and compensate on `LeaseLost` in `ServiceBusTransportConsumer`; isolate per-item `AbandonDeadLetter` errors and check `CompleteDeadLetter` outcomes in `AzureTransportOperator`.
  - **@memberjunction/work-queue-core**, **@memberjunction/work-queue-engine**: Report a replay whose dead letter could not be removed as done, with `DeadLetterRemains` on the transport result and a warning in the log.
  - **@memberjunction/work-queue-gcp**: Fall back to resource-path project IDs and fail closed when dead-letter publishing is unconfigured in `CreateCloudRunPushHandler`; guard pre-aborted signals, invocation timeout budgets, and client disconnects in Cloud Run push handling; prevent unbounded `tracked` map leaks in `PubSubTransportConsumer`; check `AcknowledgeDeadLetter` return values in `GcpTransportOperator`; hold back subsequent messages in FIFO ordering keys after precheck failures in `PublishToPubSub`.

- e4be30e: Fix CI source-guard, `test:types`, and unit-test failures following #8234: align `mj-bench-release-gate.yml` with workflow structure and Turbo remote-cache guards, replace `NO_ERRORS_SCHEMA` and `as never` in Testing DOM specs, fix `test:types` errors in `ng-rubrics`, `ng-core-entity-forms`, and `ng-dashboards` DOM specs, and implement `EntityByName` on `IMetadataProvider` test fakes in `@memberjunction/predictive-studio`.
- 06ac398: Predictive Studio adds `quantile_lgbm`, `quantile_linear`, `damped_holt_winters_ets`, and `fourier_ridge_ar1` as sidecar/core/engine-level drivers, matching the existing series drivers `ar1_const`, `trend_season_ols`, and `trend_season_ar1`. This patch leaves the database catalog rows in `MJ: ML Algorithms` unchanged.

  Quantile regression supports conformal calibration, pinball loss, CRPS and a P10–P90 coverage check that accounts for holdout size. The dashboard shows quantile levels and preserves them when editing a unit. Seasonal forecasts support conformal intervals by horizon. The sidecar can also find the smallest joint driver shock that breaches a weekly cash floor.

  `ArtifactEmbedFrameComponent` now forwards `QueryParameters` as `ComponentProps` (`{ Parameters, Input }`) when mounting `<mj-react-component>` for `InteractiveComponent` live blocks in MJ Docs and MJ Slides, and `utilities.ops.Execute` routes server-registered remote operations via `IRemoteOperationProvider.RouteOperation` when no local `BaseRemotableOperation` is registered in the browser bundle.

- Updated dependencies [d0ba4d4]
- Updated dependencies [e1de6f8]
- Updated dependencies [7e0a44c]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [3360bec]
- Updated dependencies [78100ae]
- Updated dependencies [89b1eeb]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [83519f0]
- Updated dependencies [40bc8ae]
- Updated dependencies [fb0e6b1]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [20ddd4f]
- Updated dependencies [170d527]
- Updated dependencies [728ebac]
- Updated dependencies [7b4afd3]
- Updated dependencies [aedaa65]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [7870f5f]
- Updated dependencies [f185101]
- Updated dependencies [7feeea1]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [f10b54c]
- Updated dependencies [e47b858]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [06ac398]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [235b9fe]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [8408e88]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [e52b40d]
- Updated dependencies [b7002ac]
- Updated dependencies [5c76424]
- Updated dependencies [8618012]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [4052286]
- Updated dependencies [5695bf3]
- Updated dependencies [0f43caf]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-agents@6.3.0-edge.8
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/testing-engine@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/record-set-processor-base@6.3.0-edge.8
  - @memberjunction/record-set-processor@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/feature-pipelines@6.3.0-edge.8
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.8
  - @memberjunction/predictive-studio-core@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/scheduling-engine@6.3.0-edge.8
  - @memberjunction/storage@6.3.0-edge.8
  - @memberjunction/scheduling-base-types@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 7a6fce5: Extract 10 P1 runtime prompt/directive/judge sites (12 `MJ: AI Prompts` records and Nunjucks `.template.md` files, including `OutputExample` JSON for `Content Pipeline - Answer Eval Pairwise Judge`) into declarative `metadata/prompts/` with a shared synchronous `AIEngine` lookup/render helper (`RenderMetadataPromptTemplate` / `ResolveActivePromptTemplate`), minimal DB-less fallbacks, and byte-for-byte parity unit tests. Four architecturally constrained items (`ai-bridge-base`, `ai-bridge-server`, `ai-openai`, and Layer-1 `computer-use` default header) are documented as intentionally deferred.

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [6856ece]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [f3daadc]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [6ca8d5d]
- Updated dependencies [3668d44]
- Updated dependencies [a6f9b2d]
- Updated dependencies [0205a1a]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [42f4c6a]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [40f3897]
- Updated dependencies [ae3ac16]
- Updated dependencies [52d9ee3]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [29987c6]
- Updated dependencies [d374cd5]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/ai-agents@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/feature-pipelines@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/testing-engine@6.3.0-edge.7
  - @memberjunction/record-set-processor@6.3.0-edge.7
  - @memberjunction/scheduling-engine@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/storage@6.3.0-edge.7
  - @memberjunction/record-set-processor-base@6.3.0-edge.7
  - @memberjunction/predictive-studio-core@6.3.0-edge.7
  - @memberjunction/scheduling-base-types@6.3.0-edge.7
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [d953084]
- Updated dependencies [9455f9c]
- Updated dependencies [57a3e8c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [d8116b5]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [2e247ea]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [2ce2a05]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [5c6de41]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/generic-database-provider@6.3.0-edge.6
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ai-agents@6.3.0-edge.6
  - @memberjunction/scheduling-engine@6.3.0-edge.6
  - @memberjunction/testing-engine@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.6
  - @memberjunction/feature-pipelines@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/storage@6.3.0-edge.6
  - @memberjunction/record-set-processor-base@6.3.0-edge.6
  - @memberjunction/record-set-processor@6.3.0-edge.6
  - @memberjunction/predictive-studio-core@6.3.0-edge.6
  - @memberjunction/scheduling-base-types@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- 8ac2001: Preserve each HTTP request’s timing context during shared compression. Share one input reservation per distinct response, stream oversized responses when a worker is free, and reduce compression effort when both budgets fill. Discard late responses for disconnected clients before hashing or compressing them. Starting or stopping diagnostics no longer cancels dataset loads.

  Reuse columnar JSON for repeated reads of the same protected, frozen result. Check date values on reuse and charge retained payloads against a per-process allowance. Set `cacheSettings.columnarMemoMB` to zero to disable reuse.

  Avoid initializing the Gantt chart after its view has been destroyed.

  Limit list membership reads to the current user’s lists for the selected entity. Batch large selections, reuse list counts, and allow retry after a failed lookup. Detect the Add All limit in one read.

  Skip the changed-row and deleted-ID queries when a stale page or aggregate needs a full refresh. Keep the existing cache check for current clients and incremental refresh for unbounded results.

  Order background scans consistently from the first page, skip unnecessary counts, and preserve the first count for record set progress. Skip the protected-table scan when enforcement is off with empty overrides.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [95a8dfe]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/record-set-processor-base@6.3.0-edge.5
  - @memberjunction/record-set-processor@6.3.0-edge.5
  - @memberjunction/ai-agents@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/storage@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/scheduling-engine@6.3.0-edge.5
  - @memberjunction/feature-pipelines@6.3.0-edge.5
  - @memberjunction/testing-engine@6.3.0-edge.5
  - @memberjunction/predictive-studio-core@6.3.0-edge.5
  - @memberjunction/scheduling-base-types@6.3.0-edge.5
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 63a0a01: Clear all 47 PostgreSQL deterministic integration KnownFailures to zero:
  - Add PG-only metadata and view parity migration (`V202612081030__v6.3.x__PG_Metadata_And_View_Parity.pg-only.sql`) restoring the 12 recursive hierarchy views/fields, 7 missing virtual fields (including `vwIdentityClaims` with `LEFT OUTER JOIN` and `security_invoker`/`security_barrier`), `MJ: AI Personas.Name` length parity, removing the stale v5 `MJ: System Events` metadata row, and matching SQL Server's `trgUpdateCommunicationLog` `__mj_UpdatedAt` guard (and updating `PostgreSQLCodeGenProvider.generateTimestampTrigger` so CodeGen preserves explicit `__mj_UpdatedAt` updates going forward).
  - Add the 10 missing PostgreSQL `.pg.sql` query variants for Predictive Studio (`metadata/queries/SQL/predictive-studio-*.pg.sql`, using `MATERIALIZED` CTE + `CROSS JOIN LATERAL` in `LockPipeline`/`LockModel` so the advisory lock runs unconditionally) and add `SHARE` to `PostgreSQLQuotingKeywords` in `@memberjunction/sql-dialect` so `FOR SHARE` row locks are not auto-quoted.
  - Isolate lock retries inside nested `BeginEntityTransaction()` savepoints in `PublishLocks.Acquire` and `FeatureValueLocks.Acquire` when inside an ambient transaction (`IsInTransaction === true`) so PostgreSQL lock-contention errors never poison retries with `25P02`.
  - Default `-c jit=off` in `PGConnectionManager` and `MJServer.ToPGPoolConfig` (`BuildPGStartupOptions`) to avoid PostgreSQL 16 LLVM JIT compilation timeouts on complex multi-view RLS queries such as `GetAgentRunTree`.
  - Add PostgreSQL branches to `V2SendService.tryAtomicClaimLog` and `claimDueDeferredLogs`, and serialize per-provider concurrent `HandoffOfferRegistry.ResolveForUser` calls so savepoints never interleave non-LIFO or leave PostgreSQL transactions aborted.
  - Port dual-dialect integration checks (`predictive-shadow-drift`, `ps-prediction-serving`, `scope-enforcement`, `comms-v2-send`, `fls-*`, `materialized-entity-read`, `materialized-read`, `rubrics`, `realtime-deterministic`), allowlist genuinely SQL-Server-only T-SQL/RxJS skips (`NT9`, `EF16`–`EF19`), and clear `.github/integration-known-failures/postgresql.json` to `{}`.

- eed908a: Predictive Studio PR 5: the agent as a drafter, and Feature Pipelines as a Predictive Studio input.
- 4ba07bc: Predictive Studio ship-readiness (PR 6): the plan card can be approved in Chat (the approve answer is matched to the card it answers, guarded so only the person's own save can approve, claimed once, and resumed without a second run); readiness checks for storage and the ML sidecar with setup guidance; the landing page lists trained models that are not yet published; the approval card renders every hashed plan slice; orchestrator time caps; guard-removal tests; the agent eval suite with its oracles and pass^k verdict; Model Development Agent prompt and metadata fixes; documentation of setup and known issues.

### Patch Changes

- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [cf964fe]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [b2939c5]
- Updated dependencies [9ccfb50]
- Updated dependencies [d14a61c]
- Updated dependencies [bed927d]
- Updated dependencies [de214d8]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [b473051]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [7322840]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [a1b86fd]
- Updated dependencies [b122654]
- Updated dependencies [26982e7]
- Updated dependencies [ada1a82]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [89009c8]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [f6745b1]
- Updated dependencies [1bcdb52]
- Updated dependencies [2e9a707]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [e82070d]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [ed086a0]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [f97a902]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [070a396]
- Updated dependencies [840d915]
- Updated dependencies [0107be8]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [e531f28]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [9d8af7d]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [54f98c8]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5119df4]
- Updated dependencies [8902dfc]
- Updated dependencies [3ffb4e4]
- Updated dependencies [9240cb4]
- Updated dependencies [6cc2e49]
- Updated dependencies [7b46cd2]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/ai-agents@6.3.0-edge.4
  - @memberjunction/scheduling-engine@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/feature-pipelines@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/testing-engine@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/storage@6.3.0-edge.4
  - @memberjunction/predictive-studio-core@6.3.0-edge.4
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/record-set-processor-base@6.3.0-edge.4
  - @memberjunction/record-set-processor@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/scheduling-base-types@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [8cf37fa]
- Updated dependencies [4984822]
- Updated dependencies [a122940]
- Updated dependencies [f493540]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [87d85c0]
- Updated dependencies [b399524]
- Updated dependencies [d1db07c]
- Updated dependencies [bc966ce]
- Updated dependencies [2ec5505]
- Updated dependencies [42f4bda]
- Updated dependencies [66ef76e]
- Updated dependencies [758370f]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [4a27c7b]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [1ff8a97]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ai-agents@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/scheduling-engine@6.3.0-edge.3
  - @memberjunction/feature-pipelines@6.3.0-edge.3
  - @memberjunction/storage@6.3.0-edge.3
  - @memberjunction/record-set-processor@6.3.0-edge.3
  - @memberjunction/record-set-processor-base@6.3.0-edge.3
  - @memberjunction/predictive-studio-core@6.3.0-edge.3
  - @memberjunction/scheduling-base-types@6.3.0-edge.3
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 9471265: Honest serving for Predictive Studio: models reach production only through one lifecycle gate (`PredictiveStudio.PromoteModel` takes a `transition`), artifacts are stored durably with a verified SHA-256, every scoring call is a recorded `MJ: ML Scoring Runs` row, predictions are effective-dated `MJ: Feature Values` rows served by `MJ: Latest Feature Values` behind a view authorization, and published models are monitored on real outcomes with automatic rollback.

  Deploy impact (one-time, on the first runs after upgrade):
  - The registry job re-verifies each `Published` model trained by the previous release's trainer on its stored gate record; one that does not re-verify becomes `Unevaluated` and stops serving (scoring refused `model-not-published` until a retrain publishes through the gate). Older models without a `Delivery` that are `Draft`, `Validated` or `Published` become `Unevaluated`; the one that served each pipeline keeps serving, flagged, until its pipeline is retrained under a protocol. Expect a burst of training compute: auto-train processes retrain on their next run and the registry job retrains at most 3 other pipelines per run; schedules of non-auto-train Record Processes bound to a non-serving demoted model are disabled until re-evaluation publishes.
  - The registry job copies legacy artifacts into file storage, 50 models per run, until none is `unverified`.
  - Duplicate `(PipelineID, Version)` model rows are renumbered (the old number kept in `Lineage`).
  - Existing scoring bindings are migrated (pipeline from their model, feature name from the pipeline name, their column kept as the optional copy); the "View Model Predictions" authorization (granted to Developer and Integration) is set on the daily prediction sweep's first run — until then their predictions are visible to no one through Feature Values. Grant it to the roles that should see predictions.
  - `MJ: Feature Values` and `MJ: Latest Feature Values` carry a row-level security filter on every role's read permission; pipeline and human values are unaffected.
  - Score Record Set returns `Success = false` for refusals and for runs with any failed record; direct `MJ: ML Models.Status` writes are refused (`status-changed-outside-gate`).
  - `MJ: ML Model Publish Records` is append-only and written only by the sign-off operation and the lifecycle gate: a direct create, update or delete through GraphQL, an Action or any other save is refused, whatever the caller's entity permissions.
  - A `PredictiveStudio.PromoteModel` call made with an API key, and a Promote ML Model Action run inside an agent run, are recorded as non-person initiators: they cannot roll back, and they publish a `KeepBaseline` model only under a protocol with `autoPublishKeepBaseline` (a person publishes it from the model detail). A scoring binding's `Status` changes only through Withdraw, and its view authorization only by a caller who holds the current one.
  - Breaking: the promotion API (`targetStatus`/`signOff` → `transition`/`signOffId`), the "Promote ML Model" Action's inputs and result codes, the binding's `MLModelID`/`MaterializedResultID`/`'Materialized'` mode, and 217 `@deprecated` aliases are removed with no compatibility shim (see the PR description's list).

### Patch Changes

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [061fa06]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [e6b15b9]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [17406fc]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [d6c032f]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [f3e942f]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [d74bfbb]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [447f7fa]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9fa004a]
  - @memberjunction/ai-agents@6.3.0-edge.2
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/scheduling-engine@6.3.0-edge.2
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/feature-pipelines@6.3.0-edge.2
  - @memberjunction/predictive-studio-core@6.3.0-edge.2
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.2
  - @memberjunction/record-set-processor@6.3.0-edge.2
  - @memberjunction/record-set-processor-base@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/storage@6.3.0-edge.2
  - @memberjunction/scheduling-base-types@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [1be3915]
- Updated dependencies [ae69eec]
- Updated dependencies [2b07be4]
- Updated dependencies [019fd49]
- Updated dependencies [8e41e43]
- Updated dependencies [1618217]
- Updated dependencies [a1d83dc]
- Updated dependencies [367a259]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [236ecf3]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [804537f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [31c2439]
- Updated dependencies [9d82caa]
- Updated dependencies [4262206]
- Updated dependencies [0aff9f9]
- Updated dependencies [f53f828]
- Updated dependencies [eb27e92]
- Updated dependencies [cd8e5e5]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [116cb9a]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
- Updated dependencies [442014c]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/feature-pipelines@6.3.0-edge.1
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/storage@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/ai-agents@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/record-set-processor-base@6.3.0-edge.1
  - @memberjunction/record-set-processor@6.3.0-edge.1
  - @memberjunction/predictive-studio-core@6.3.0-edge.1
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 31cc053: Add durable HITL feedback and agent tree budgets, `AgentContextAssembler`, `AgentStepDispatcher`, `DurableEntityA2ATaskStore`, `TaskSecurityEnvelope` least-privilege and taint enforcement, TaskGraph saga compensation with idempotent retries, `GraphEngine` and `CanonGraphEngine` semantic graph runtime with server entity validation, `GetGraphContextAction`, `GraphSearchProvider` RRF search lane, `graphExpand` pipeline stage, and Predictive Studio shadow scoring with PSI drift detection.
- 6fd9fb7: Predictive Studio training under a declared unit and protocol: Prediction Units (immutable versions with outcome window, censoring and task type),
  as-of feature assembly over dated history with typed columns, fingerprinted Training Snapshots, Evaluation Protocols
  saved before search, a trainer that reports proper scores, baselines and intervals, and a three-outcome gate
  (model, keep-simple-baseline, no-signal). Adds a Local File System storage driver.

  Predictive Studio decides what a training run ships with a three-outcome gate (the model, a simple baseline, or no
  signal), stores that decision with its reason on the run, and renders the trust verdict from it.

  The seeded-random holdout hashes the unit row's group key (lower-cased; the entity key when the unit declares no group),
  not its row id, so every row of one group lands on the same side of the holdout. No released version stored a
  seeded-random holdout, so nothing deployed re-carves.

  An incumbent-heuristic baseline is refused for multiclass units (the protocol rules and the sidecar both refuse it, and the default protocol leaves it out): it scores one number per row, which a multiclass log loss cannot judge.
  An incumbent rule with no value on a training-snapshot row (a column it reads is missing there) refuses the run before training (`incumbent-score-missing`, naming the count and the first row ids) instead of failing at the holdout stage.
  - `@memberjunction/predictive-studio-core`: `GateRules` (the gate decision table, proven equal to the reference
    pipeline's and to the sidecar's on seeded cases, plus two guards: a holdout minority class below
    `MinMinorityClassRows` and a binary AUC interval that contains 0.5 never ship) and `GateRecords` (the stored gate
    record, the `gate` member of the `ps-run-results/v2` envelope). `TrustVerdicts.DeriveTrustVerdict` takes
    `{ ValidationResults, Lineage }` and renders the stored gate decision; `TrustGrade`, `TrustModelInput`,
    `MajorityBaselineFinding`, `TrustVerdicts.TrustDots` and the free functions `DeriveTrustVerdict`,
    `deriveTrustVerdict`, `TrustEvidenceLine`, `trustEvidenceLine`, `TrustDots`, `trustDots` are removed.
  - `@memberjunction/predictive-studio`: a unit training run refuses a sidecar gate that differs from the TypeScript
    decision (`sidecar-gate-mismatch`), creates the model row from the shipped artifact only (none under `no-signal`),
    and `TrainModelResult.model` is nullable. `IRecordLoader.resolveAlgorithmIDForDriver` and
    `IArtifactStore.AssertWritable` are new required members (see the storage paragraph below for `save` / `delete`). `PredictiveStudioBuildOutcome.trustGrade` / `trustOneLiner` are
    renamed `trustTitle` / `headline`;
    `GenerateMarkdownReport` takes `trustTitle` / `headline`; `SingleModelLeaderboard` takes a `TrustComparison | null`.
    The free functions `ExtractNormalizedScore` / `extractNormalizedScore` are removed; use
    `ExperimentScores.ExtractNormalizedScore(holdoutMetricsJson, successMetric)` (holdout metrics only, null when unmeasured).
  - `@memberjunction/ng-dashboards`: the business catalog opens only predictions the gate shipped;
    `toBusinessPredictionCard` / `buildBusinessCatalog` (and the PascalCase free functions) → `BusinessPredictions.*`;
    `BusinessPredictionInput.modelId` / `name` are renamed `ModelID` / `Name`;
    `ImprovePromptInput.TrustGrade` is renamed `TrustTitle`;
    the deprecated lowercase helpers of the Predictive Studio agent context, models and studio resources and
    `buildImprovePrompt` are removed.
  - `@memberjunction/predictive-studio-sidecar`, `@memberjunction/predictive-studio-truth-suite`: the gate parity tests
    (`test:gate-parity`, `test:gate-parity-refpipe`).
  - `@memberjunction/integration-test-suite`: the Predictive Studio gate checks over the planted-truth datasets, for
    Prediction Units (unit rows and reference keys, censored rows excluded, label versions, task-type refusals, as-of
    values equal to history, training/scoring parity, value provenance, the snapshot manifest and reproducible retrains)
    and for training (date-carved, new-entity and rolling-origin holdouts, proper-score ranking per task family,
    baselines and intervals, calibration, slices, leakage flags, inner-fold selection and optimism, protocols created
    before their runs, determinism, and the gate decision: how often a planted null publishes, the AUC-interval and
    minority-class guards, the kept simple baseline, the incumbent heuristic as a named comparator).
  - `@memberjunction/ng-artifacts`: the ML Experiment Results leaderboard shows each candidate's inner-fold mean with its
    interval and tags the winner's score optimistic, from rows built by the new `LeaderboardRows`
    (`ml-leaderboard-rows.ts`, PascalCase `NormalizedLeaderboardRow` members); the deprecated `formatImportance` /
    `formatScore` aliases of `MLExperimentResultsViewerComponent` are removed.
  - `@memberjunction/core`: listed for the Predictive Studio prompt and agent metadata corrected on this branch.

  Prediction Units and Evaluation Protocols are authored and viewed in Explorer, every existing pipeline migrates to
  version 1 of each, and the training path without them is removed.
  - `@memberjunction/predictive-studio-core`: `ProtocolRows`, `ProtocolEdits`, `UnitEdits` (one owner of the unit and
    protocol row writes, the next-version rules and the label version bump) and `LegacyPipelines` (the migration's
    mapping from a pipeline's columns to a unit and a protocol, or the archive or hold reason). Stored rows whose date is
    not a calendar day fail parse (`UtcDay.IsIsoDay`). `TrainRequest` and the `/train` contract are removed. New refusal
    code `TIME_HOLDOUT_REQUIRED`.
  - `@memberjunction/predictive-studio`: the `Migrate Pipelines to Prediction Units and Evaluation Protocols` Action (dry run by default) binds
    each pipeline to a version-1 unit and protocol, archives one that cannot be expressed, or holds one with its reason
    (an undetermined adverse class, a declared time index, a date column with a value that is not a date). A pipeline without a unit is refused `UNIT_REQUIRED`; the
    legacy training path and `MLSidecar.Train` are deleted. A time-indexed pipeline under a holdout that does not respect
    time is refused (`time-index-needs-time-holdout`). An advancing fixed decision date mints the next unit version only
    after every pre-run refusal passes, and removes it if the run then fails to bind. A model is scored on the unit path
    only when its own Lineage names a unit. The as-of assembler reads a stored value for a row decided on or after the
    assembly day only when no change history covers that day. A parent record hard-deleted after the decision date
    is read from its Record Changes (its stored fields from its Delete row) and is uncovered from its Delete on; a
    missing record with no Delete still refuses `truncated-read`. `PredictiveStudio.TrainModel` refuses `asOf` (including
    `{ Mode: 'none' }`), `labelEventDates`, `maxRows` and `primaryKeyField` by presence; its output carries the stored
    gate decision, the snapshot and the protocol version, `modelId`/`version` are absent when no model ships (status
    `NoSignal` or `KeptExistingRule`), and an unreadable stored result fails. The Train ML Model Action loses its `MaxRows`
    input and gains `GateOutcome`, `GateReason`, `TrainingSnapshotID` and `EvaluationProtocolID` outputs.
  - `@memberjunction/core-entities`: the regenerated TrainModel remote-operation types and the `MJ: ML Prediction Units`,
    `MJ: ML Evaluation Protocols` and `MJ: ML Training Snapshots` entities.
  - `@memberjunction/core-entities-server`: server subclasses that keep a saved Prediction Unit, Evaluation Protocol or
    Training Snapshot row from ever being updated (`VersionedRowGuard`, shared by the three), check a new unit or
    protocol version against version n−1, and check that a pipeline agrees with the unit and protocol it binds.
  - `@memberjunction/storage`: `LocalFileSystemStorage` (`Local File System Storage` driver, root `STORAGE_LOCAL_ROOT`;
    its pre-authorised downloads are `file://` URLs, readable only on the same host). The `Local File System` provider
    row ships inactive; Predictive Studio names it through `PS_STORAGE_PROVIDER` (default `Local File System`), the one
    setting for Training Snapshot files and trained model files alike, and a cloud or multi-host install points that at
    a cloud provider.
  - `@memberjunction/predictive-studio`: trained model files are stored through the `PS_STORAGE_PROVIDER` storage
    provider (`StorageProviderArtifactStore`, keys `predictive-studio/model-artifacts/<uuid>/<name>`) and read through
    the provider their `MJ: Files` row names (`StorageProviderArtifactLoader`); `PredictiveStudioStorage` resolves the
    provider for snapshots and models. Model files trained before 6.3 (`MJ: Files.ProviderKey` empty) are still read
    from `PS_ARTIFACT_DIR`. `IArtifactStore.save` / `delete` are `save(bytes, name)` / `delete(fileId)` (no
    `contextUser`: the store writes as the user of the `PredictiveStudioStorage` it is built over), and
    `IArtifactLoader.load` is `load(fileId, contextUser, provider)` with a required `UserInfo` and `provider`.
    `IArtifactStore.AssertWritable` is a new required member the engine calls before a run is written: it puts and
    deletes a probe object under `predictive-studio/model-artifacts/`, so a provider that is unconfigured or cannot write
    (wrong credentials, an unwritable root) refuses the run before training. A run that fails after storing its
    artifacts deletes its model row and artifacts. `StorageProviderSnapshotFileStore` takes `(entityFactory, storage)`;
    `StorageProviderSnapshotFileStore.ForProviderName(entityFactory, provider, contextUser, providerName?)` builds one
    over its own storage. The local-disk model
    artifact store and loader, and their active-provider lookup, are removed.
  - `@memberjunction/server`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`,
    `@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/ng-core-entity-forms`: the
    generated GraphQL schema, class registrations and record forms for the three new entities.
  - `@memberjunction/ng-explorer-core`: the generated lazy-load keys of the Studio record panels on `MJ: ML Prediction Units` and
    `MJ: ML Evaluation Protocols` forms.
  - `@memberjunction/ng-dashboards`: the Studio's Prediction Units and Evaluation Protocols sections, the unit and
    protocol editors and version lists, the pipeline bindings panel and the model form's protocol results panel; the
    pipeline wizard binds a new pipeline to version 1 of its unit and the default protocol. The deprecated lowercase
    aliases of `PSPipelinesComponent`, `PSPipelineWizardComponent` and the Predictive Studio nav helpers are removed:
    bind `[CurrentUser]`, `[CloneFrom]`, `[InitialAlgorithmId]`, `(Saved)`, `(TrainRequested)`, `(Closed)` and the other
    PascalCase members. `PSPredictionsResourceComponent.applicationId` is `ApplicationID`, inherited with `CurrentUser` and
    `ChatEnvironmentId` from `PSResourceBase`.
  - `@memberjunction/predictive-studio-sidecar`: the `/train` route and its legacy helpers (`build_estimator`, `fit_transform`,
    `serialize_envelope`) are removed; `/predict` still loads legacy envelopes. The `ps-predictor/v2` envelope's payload
    key is `payloadB64`. A snapshot header's `capacityPerPeriod` must be a positive integer or null.
  - `@memberjunction/predictive-studio-truth-suite`, `@memberjunction/integration-test-suite`: the harness trains every
    pipeline through its unit; six containment checks are re-pinned to the unit path; the pipeline-migration rig.
    `RunRecords.PipelineIDs` / `ModelIDs` are `RecordIDSet`s (iteration yields IDs as recorded, not lower-cased).
    `HarnessFileStorage` (and the rigs' `RigStorage`) is removed: training stores files through the provider
    `PS_STORAGE_PROVIDER` names whatever its `IsActive` flag, so the harness and rigs no longer switch a File Storage
    Provider on.
  - `@memberjunction/core`: listed for the Migrate Pipelines Action and the Train ML Model parameter metadata.

  Holds no sign-off overrides: a binary or multiclass model whose holdout calibration slope is outside 0.8–1.2, or could
  not be measured, is held in Draft (Lineage `calibrationHold`, a `CALIBRATION HOLD` run note) and the Promote ML Model
  action refuses it with `CALIBRATION_HOLD`; a forecast's series forecaster, which `/predict` does not serve, is refused
  with `MODEL_NOT_SERVABLE` and never scored. A kept simple baseline carries its run's leakage audit
  (`trainingLeakageAudit`), so it needs the same leakage sign-off as the finalist. The Pipeline Builder agent publishes
  through the promotion gate. Binding a binary or multiclass unit to a protocol whose calibration is `not-applicable` is
  refused.
  - Round 3 (2026-11-07): a Delete in force reads as deleted whatever the record's history start, and a hard-deleted record's Delete row is continuity-checked (`@memberjunction/predictive-studio`); a grouped unit refuses `repeated-stratified-kfold` inner folds (`inner-validation-ungrouped`), a grouped non-forecast unit accepts only `cluster-bootstrap` intervals (`intervals-not-clustered`), and a migrated legacy pipeline bound to a grouped unit gets grouped folds (`@memberjunction/predictive-studio-core`, `@memberjunction/core-entities-server`); the sidecar refuses a snapshot whose reference score is missing on any row (`reference-score-missing`, `@memberjunction/predictive-studio-sidecar`); an undated scenario fixture keeps its group key (`@memberjunction/predictive-studio-truth-suite`); a throwing artifact cleanup no longer masks the `MJ: Files` save error (`@memberjunction/predictive-studio`).
  - Round 4 (2026-11-08): a grouped unit refuses any inner validation without its group key, `blocked-time` without a key included (`@memberjunction/predictive-studio-core`); the as-of history covers only the requested keys, a Delete in force wins on both readers before the created-after check, the not-updatable path included, an unreached history excludes under exclude-and-count on the stored-value reader as it already did on the replay reader, and a stored `__mj_CreatedAt` later than an earlier change row other than the history's opening Create dates a re-creation and is ignored (`@memberjunction/predictive-studio`); two standing matrix tests pin reader agreement on existence and which sidecar fold builders keep a group together (`@memberjunction/predictive-studio`, `@memberjunction/predictive-studio-sidecar`); a member × period unit naming no group key is grouped by its grain record, so it gets grouped folds and clustered intervals by default and refuses stratified folds (`@memberjunction/predictive-studio-core`), and a windowed aggregate counts a child hard-deleted after the decision day as its Delete row recorded it (`@memberjunction/predictive-studio`); change rows of one record at one instant are ordered by whether the record continues after that instant, which the next change row proves unless it is a Create and, at its last instant, a current row (a Delete ends the instant of a record that is gone, and precedes the Create of one that was re-created, so a record re-created at one instant and hard-deleted later reads its second incarnation between the two, and one created and deleted at one instant and re-created later reads deleted between the two), a windowed aggregate's child history is loaded once so coverage counts each child record once, and a child row or a join-key unit row deleted and re-created after the decision day is read from the Delete row that ended the incarnation standing then (`@memberjunction/predictive-studio`).

### Patch Changes

- 1ff0bd4: Stop asserting that the Predictive Studio Drift Evaluation job metadata has no `sync` block; the release Metadata_Sync push writes one back.
- d87bb40: Declare the repo-root data (metadata/, migrations/, metadata-optional/ and other repo-root files) that these packages' tests read as a turbo `test` input, so a change to that data re-runs them instead of replaying a cached pass. Adds a package `turbo.json` to each; no runtime change.
- Updated dependencies [2cc0cb9]
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [2bf6237]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [3c4de2b]
- Updated dependencies [0ebebfe]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [3f95ef5]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [0693b9b]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/ai-agents@6.3.0-edge.0
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/storage@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/feature-pipelines@6.3.0-edge.0
  - @memberjunction/predictive-studio-sidecar@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/predictive-studio-core@6.3.0-edge.0
  - @memberjunction/record-set-processor@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/record-set-processor-base@6.3.0-edge.0

## 6.2.0

### Minor Changes

- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

- ff73341: Add the Predictive Studio planted-truth test suite (`packages/AI/PredictiveStudio/TruthSuite`: the datasets and the harness that loads and scores them) and Phase-0 containment safeguards. The containment gates are MJ Tests run with `mj test suite "Predictive Studio Gates — Containment"`. Containment fixes: uncapped default row reads for training and filter-scoped scoring, lifecycle status gates and dry-run isolation for model scoring, typed refusal codes the gates assert on, a feature-importance kind that decides which model drivers may be shown, polarity-aware risk bands and non-causal driver copy across UI and prompt templates, seeded, reproducible training (a fixed random state; the truth-suite sidecar also pins one thread for its determinism gate) and honest out-of-sample validation metrics (`kfold`/`holdout`), refusal of no-effect `AsOfStrategy` configurations, withholding of non-origin-split time-series forecasts, majority-class baseline enforcement on imbalanced classifiers, disabling the Run Experiment Session action, and keeping the maintenance job disabled, since nothing runs either yet.

  Note: Pre-existing models trained with locked holdout explicitly disabled (`LockedHoldoutFraction = 0`) or graded on accuracy alone (without `AUC` or a recorded `BaselineAccuracy`) will display as unmeasured until retrained. Existing models' global driver lists stay hidden until retrained, because a model with no stored feature-importance kind has its drivers hidden.

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- 6e6e3f1: Surface explicit warnings when candidate feature sets contain unmapped llm-derived features during model training and pipeline generation.
- 21175fa: Predictive Studio: a model that has never been trained on this server now says "needs training" instead of looking deployed and failing every scoring run. Scoring processes can also opt in to train their model on first use, so an Open App's scoring works on a fresh install.
  - **Run-level `Preflight` seam.** `IRecordProcessor` has an optional `Preflight(context)`. `RecordSetProcessor.Process` calls it once before the first batch. When it throws, the run is recorded `Failed` with that message and no record is processed. `WriteBackProcessor` forwards it to the processor it wraps.
  - **The ML scorer refuses clearly.** `MLModelInferenceProcessor.Preflight` loads the model before any record is scored. A model that is missing, has no `ArtifactFileID`, or whose artifact can't be loaded on this server throws `ModelNeedsTrainingError` with a "needs training" message. Before, all 100 records of the first batch failed and the run ended "Circuit breaker: error rate 100.0% exceeded 20%". `ScoreRecordSet` runs the same check.
  - **No publishing an untrained model.** The promotion gate refuses `→ Published` for a model with no artifact (`needs-training`). The Promote Action returns `MODEL_NEEDS_TRAINING` and the Remote Op throws the message.
  - **Studio badge.** The Production panel shows such a model as **Needs training** (amber) instead of Bound / Scheduled, explains why, and disables **Operate**.
  - **Opt-in auto-train.** An `'ML Model'` Record Process may declare `Configuration.autoTrain = { pipelineId, binding? }`, and `modelId` may then be omitted. When the run's model needs training, the new `PipelineAutoTrainer` does the following, then the run goes on to score:
    - Reuses the newest Published model of that pipeline whose artifact loads here. If there is none, it trains the pipeline with `TrainingEngine` and publishes the result through the promotion gate. A leakage-flagged model is refused and stays Draft.
    - Writes the model id into the process `Configuration`.
    - Repoints the process's bindings, plus any binding still on the old model, and creates the declared binding if none exists.
    - Archives the old model if it was Published.

    Processes without `autoTrain` behave exactly as before. New exports: `ModelHasTrainedArtifact`, `ModelNeedsTrainingMessage`, `ModelArtifactMissingMessage`, `ModelNeedsTrainingError`, `PipelineAutoTrainer`, `MLAutoTrainConfig`, `IModelAutoTrainer`, `AutoTrainRequest`. `RegisterMLScoringProcessor(deps, autoTrainer?)` accepts the trainer.

  - **Fix: training was capped at 1000 rows.** Feature assembly passed no `MaxRows`, so RunView applied the entity's `UserViewMaxRows` (1000 by default). Training silently used only the first 1000 records. It now reads every matching row (`IgnoreMaxRows`) unless the caller sets a cap.
  - **Fix: write-back failed for every ML scoring run.** `WriteBackProcessor.ProcessBatch` assumed the inner processor returns a `Map`. The `IRecordProcessor` contract also allows an array aligned with the input records, which is what the ML scorer returns. Every ML Model process with an `OutputMapping` therefore failed every record with `innerResults.get is not a function`. Both shapes are now accepted.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [0cc6b08]
- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [ca853fc]
- Updated dependencies [f555162]
- Updated dependencies [54f6563]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [fd780a9]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [5da3ad2]
- Updated dependencies [8f370b3]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [142d524]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [ce1a5c3]
- Updated dependencies [d86bcbc]
- Updated dependencies [42d701e]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [aaf74ca]
- Updated dependencies [a65dfb8]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [b03a928]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [e3db74f]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [896334a]
- Updated dependencies [9096523]
- Updated dependencies [6fd16d2]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [bbca6b6]
- Updated dependencies [f3fa01e]
- Updated dependencies [f26084f]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [542795b]
- Updated dependencies [3276daa]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7110019]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [230cdad]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [d0cea53]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [e9ab27b]
- Updated dependencies [b545842]
- Updated dependencies [0cc6b08]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [21175fa]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [ff73341]
- Updated dependencies [89a5b59]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [24ddecc]
- Updated dependencies [45359c6]
- Updated dependencies [d7e95b9]
- Updated dependencies [373b180]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [8420f36]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [72dd65c]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [a66f4b0]
- Updated dependencies [196160a]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [1d29837]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [bb33c77]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [17a4137]
- Updated dependencies [bc0e36f]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [c8fb9d7]
- Updated dependencies [2854a2e]
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [c4993f3]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-agents@6.2.0
  - @memberjunction/ai@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/record-set-processor@6.2.0
  - @memberjunction/record-set-processor-base@6.2.0
  - @memberjunction/predictive-studio-core@6.2.0
  - @memberjunction/predictive-studio-sidecar@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-agents@6.2.0-edge.8
  - @memberjunction/record-set-processor-base@6.2.0-edge.8
  - @memberjunction/record-set-processor@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/predictive-studio-core@6.2.0-edge.8
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [896334a]
- Updated dependencies [4c0eaec]
- Updated dependencies [bbca6b6]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [d7e95b9]
- Updated dependencies [6b0de38]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [c8fb9d7]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-agents@6.2.0-edge.7
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/record-set-processor@6.2.0-edge.7
  - @memberjunction/record-set-processor-base@6.2.0-edge.7
  - @memberjunction/predictive-studio-core@6.2.0-edge.7
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- ff73341: Add the Predictive Studio planted-truth test suite (`packages/AI/PredictiveStudio/TruthSuite`: the datasets and the harness that loads and scores them) and Phase-0 containment safeguards. The containment gates are MJ Tests run with `mj test suite "Predictive Studio Gates — Containment"`. Containment fixes: uncapped default row reads for training and filter-scoped scoring, lifecycle status gates and dry-run isolation for model scoring, typed refusal codes the gates assert on, a feature-importance kind that decides which model drivers may be shown, polarity-aware risk bands and non-causal driver copy across UI and prompt templates, seeded, reproducible training (a fixed random state; the truth-suite sidecar also pins one thread for its determinism gate) and honest out-of-sample validation metrics (`kfold`/`holdout`), refusal of no-effect `AsOfStrategy` configurations, withholding of non-origin-split time-series forecasts, majority-class baseline enforcement on imbalanced classifiers, disabling the Run Experiment Session action, and keeping the maintenance job disabled, since nothing runs either yet.

  Note: Pre-existing models trained with locked holdout explicitly disabled (`LockedHoldoutFraction = 0`) or graded on accuracy alone (without `AUC` or a recorded `BaselineAccuracy`) will display as unmeasured until retrained. Existing models' global driver lists stay hidden until retrained, because a model with no stored feature-importance kind has its drivers hidden.

### Patch Changes

- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [142d524]
- Updated dependencies [0ff7523]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [ff73341]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ai-agents@6.2.0-edge.6
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/record-set-processor-base@6.2.0-edge.6
  - @memberjunction/record-set-processor@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.6
  - @memberjunction/predictive-studio-core@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

### Patch Changes

- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [fd780a9]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [d29b5c2]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [542795b]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [0cc6b08]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [1d29837]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-agents@6.2.0-edge.5
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/record-set-processor@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/record-set-processor-base@6.2.0-edge.5
  - @memberjunction/predictive-studio-core@6.2.0-edge.5
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 21175fa: Predictive Studio: a model that has never been trained on this server now says "needs training" instead of looking deployed and failing every scoring run. Scoring processes can also opt in to train their model on first use, so an Open App's scoring works on a fresh install.
  - **Run-level `Preflight` seam.** `IRecordProcessor` has an optional `Preflight(context)`. `RecordSetProcessor.Process` calls it once before the first batch. When it throws, the run is recorded `Failed` with that message and no record is processed. `WriteBackProcessor` forwards it to the processor it wraps.
  - **The ML scorer refuses clearly.** `MLModelInferenceProcessor.Preflight` loads the model before any record is scored. A model that is missing, has no `ArtifactFileID`, or whose artifact can't be loaded on this server throws `ModelNeedsTrainingError` with a "needs training" message. Before, all 100 records of the first batch failed and the run ended "Circuit breaker: error rate 100.0% exceeded 20%". `ScoreRecordSet` runs the same check.
  - **No publishing an untrained model.** The promotion gate refuses `→ Published` for a model with no artifact (`needs-training`). The Promote Action returns `MODEL_NEEDS_TRAINING` and the Remote Op throws the message.
  - **Studio badge.** The Production panel shows such a model as **Needs training** (amber) instead of Bound / Scheduled, explains why, and disables **Operate**.
  - **Opt-in auto-train.** An `'ML Model'` Record Process may declare `Configuration.autoTrain = { pipelineId, binding? }`, and `modelId` may then be omitted. When the run's model needs training, the new `PipelineAutoTrainer` does the following, then the run goes on to score:
    - Reuses the newest Published model of that pipeline whose artifact loads here. If there is none, it trains the pipeline with `TrainingEngine` and publishes the result through the promotion gate. A leakage-flagged model is refused and stays Draft.
    - Writes the model id into the process `Configuration`.
    - Repoints the process's bindings, plus any binding still on the old model, and creates the declared binding if none exists.
    - Archives the old model if it was Published.

    Processes without `autoTrain` behave exactly as before. New exports: `ModelHasTrainedArtifact`, `ModelNeedsTrainingMessage`, `ModelArtifactMissingMessage`, `ModelNeedsTrainingError`, `PipelineAutoTrainer`, `MLAutoTrainConfig`, `IModelAutoTrainer`, `AutoTrainRequest`. `RegisterMLScoringProcessor(deps, autoTrainer?)` accepts the trainer.

  - **Fix: training was capped at 1000 rows.** Feature assembly passed no `MaxRows`, so RunView applied the entity's `UserViewMaxRows` (1000 by default). Training silently used only the first 1000 records. It now reads every matching row (`IgnoreMaxRows`) unless the caller sets a cap.
  - **Fix: write-back failed for every ML scoring run.** `WriteBackProcessor.ProcessBatch` assumed the inner processor returns a `Map`. The `IRecordProcessor` contract also allows an array aligned with the input records, which is what the ML scorer returns. Every ML Model process with an `OutputMapping` therefore failed every record with `innerResults.get is not a function`. Both shapes are now accepted.

- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [aaf74ca]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [8bac4d6]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [dbc3462]
- Updated dependencies [21175fa]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [45359c6]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [25f7b82]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [a66f4b0]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [bc0e36f]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-agents@6.2.0-edge.4
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/record-set-processor@6.2.0-edge.4
  - @memberjunction/record-set-processor-base@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/predictive-studio-core@6.2.0-edge.4
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [b545842]
- Updated dependencies [24ddecc]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [49e0bd8]
  - @memberjunction/ai@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/ai-agents@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/record-set-processor@6.2.0-edge.3
  - @memberjunction/record-set-processor-base@6.2.0-edge.3
  - @memberjunction/predictive-studio-core@6.2.0-edge.3
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [ca853fc]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [2552b1e]
- Updated dependencies [21f9e15]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [5148534]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [0adaf76]
- Updated dependencies [ce1a5c3]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [b03a928]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [9096523]
- Updated dependencies [705ab4e]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [f3fa01e]
- Updated dependencies [3276daa]
- Updated dependencies [d0cea53]
- Updated dependencies [e9ab27b]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [bb33c77]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/ai-agents@6.2.0-edge.2
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/record-set-processor-base@6.2.0-edge.2
  - @memberjunction/record-set-processor@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/predictive-studio-core@6.2.0-edge.2
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [15a4333]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [5da3ad2]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [c261eb8]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [c4993f3]
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-agents@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/predictive-studio-core@6.2.0-edge.1
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.1
  - @memberjunction/record-set-processor@6.2.0-edge.1
  - @memberjunction/record-set-processor-base@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- 6e6e3f1: Surface explicit warnings when candidate feature sets contain unmapped llm-derived features during model training and pipeline generation.
- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [42d701e]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [e3db74f]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [6fd16d2]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [e962151]
- Updated dependencies [2c590b0]
- Updated dependencies [fc3da91]
  - @memberjunction/ai-agents@6.2.0-edge.0
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/ai@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/record-set-processor@6.2.0-edge.0
  - @memberjunction/predictive-studio-core@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/record-set-processor-base@6.2.0-edge.0
  - @memberjunction/predictive-studio-sidecar@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Patch Changes

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [394d276]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [79483bf]
- Updated dependencies [4586215]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [8206993]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [5ecfdb4]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [aba12ff]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [29c3dc8]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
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
- Updated dependencies [d8adda1]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ai@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/predictive-studio-sidecar@6.1.0
  - @memberjunction/record-set-processor@6.1.0
  - @memberjunction/record-set-processor-base@6.1.0
  - @memberjunction/predictive-studio-core@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/ai@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/record-set-processor@6.1.0-edge.7
  - @memberjunction/record-set-processor-base@6.1.0-edge.7
  - @memberjunction/predictive-studio-core@6.1.0-edge.7
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [a723521]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [aba12ff]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai-agents@6.1.0-edge.6
  - @memberjunction/ai@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.6
  - @memberjunction/record-set-processor@6.1.0-edge.6
  - @memberjunction/record-set-processor-base@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/predictive-studio-core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [79483bf]
- Updated dependencies [22ec804]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [5f33ca8]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [29c3dc8]
- Updated dependencies [905820a]
  - @memberjunction/ai@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-agents@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/record-set-processor@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/record-set-processor-base@6.1.0-edge.5
  - @memberjunction/predictive-studio-core@6.1.0-edge.5
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/ai@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/ai-agents@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/record-set-processor@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/record-set-processor-base@6.1.0-edge.4
  - @memberjunction/predictive-studio-core@6.1.0-edge.4
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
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
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai-agents@6.1.0-edge.3
  - @memberjunction/ai@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/record-set-processor-base@6.1.0-edge.3
  - @memberjunction/record-set-processor@6.1.0-edge.3
  - @memberjunction/predictive-studio-core@6.1.0-edge.3
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [11de1a3]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai@6.1.0-edge.2
  - @memberjunction/ai-agents@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/record-set-processor@6.1.0-edge.2
  - @memberjunction/record-set-processor-base@6.1.0-edge.2
  - @memberjunction/predictive-studio-core@6.1.0-edge.2
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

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
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ai-agents@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/record-set-processor@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/record-set-processor-base@6.1.0-edge.1
  - @memberjunction/ai@6.1.0-edge.1
  - @memberjunction/predictive-studio-core@6.1.0-edge.1
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ai-agents@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/record-set-processor@6.1.0-edge.0
  - @memberjunction/record-set-processor-base@6.1.0-edge.0
  - @memberjunction/ai@6.1.0-edge.0
  - @memberjunction/predictive-studio-core@6.1.0-edge.0
  - @memberjunction/predictive-studio-sidecar@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agents@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/record-set-processor-base@6.0.0
  - @memberjunction/record-set-processor@6.0.0
  - @memberjunction/ai@6.0.0
  - @memberjunction/predictive-studio-core@6.0.0
  - @memberjunction/predictive-studio-sidecar@6.0.0
  - @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/record-set-processor-base@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/predictive-studio-core@5.51.0
  - @memberjunction/predictive-studio-sidecar@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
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
  - @memberjunction/ai@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/predictive-studio-core@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/record-set-processor-base@5.50.0
  - @memberjunction/predictive-studio-sidecar@5.50.0
  - @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- b52ffa8: Fix four silent-failure bugs found while triaging the open issue backlog. Each one looked correct from the outside while doing nothing, or doing the wrong thing, at runtime. No schema changes.

  **`BaseLLM` silently truncated streamed responses (`@memberjunction/ai`).** The streaming chunk loop caught any mid-stream error, logged it, and then finalized the response as a **success**. A dropped connection, a provider fault, or an abort part-way through a stream produced truncated content that the caller was told was complete — under every provider, for every streaming consumer. Genuine failures now surface as failures; cancellation is still routed to the driver's `finalizeStreamingResponse`, since providers differ on whether an abort throws there or simply ends iteration.

  **No LLM driver honored `ChatParams.cancellationToken`** (13 provider packages). The field existed on `ChatParams` and zero drivers read it, so an aborted or timed-out request abandoned the promise while the socket kept streaming and pinning buffers. Now forwarded to the SDK across all 19 drivers — 13 fixed directly, the remaining 6 inheriting from `OpenAILLM` / `GeminiLLM` — on both the streaming and non-streaming paths. The mechanism differs per provider and was verified rather than assumed — Bedrock takes `abortSignal` (not `signal`); Ollama has no per-request hook at all, so the signal is threaded through a custom `fetch`; and `Inception` overrides both chat paths without calling `super`, so it does not inherit the fix from `OpenAILLM` despite appearing to. An abort is reported `Fatal` / `canFailover: false`, because `ErrorAnalyzer` otherwise classifies it as retriable — meaning a request the user just cancelled would have been retried.

  **Prompt execution could not be bounded (`@memberjunction/ai-prompts`, `@memberjunction/ai-core-plus`).** On the single-model path the model call was awaited with no bound unless the caller hand-supplied an `AbortSignal`, so a hung provider connection never resolved. Adds a per-request `AIPromptParams.timeoutMS` and a typed `AIPromptTimeoutError` that `ErrorAnalyzer` classifies as retriable, so a timeout now flows into the existing retry/failover machinery instead of hanging. The timeout and any caller-supplied token compose — neither is discarded. Enforcement lives in `executeModel`, the one method the parallel coordinator also inherits, so the single-model and parallel paths cannot diverge. (Issue #3064 was filed as "`AIPromptRunner` does not enforce `AIPrompt.TimeoutMS`", but that column does not exist — the bound could not be expressed at all. A prompt-level column is tracked separately in #3133.)

  **A malformed deny-list silently disarmed the Predictive Studio leakage guard** (`@memberjunction/predictive-studio*`, `@memberjunction/core-entities-server`, `@memberjunction/ng-dashboards`). Pasting a bracketed list into the pipeline editor produced `DenyFields: ["[CheckInTime", …, "Status]"]`; the deny-set then matched nothing, so the most dangerous leak columns trained completely unguarded and the save was accepted. The editor no longer manufactures the bad input, a new `MJMLTrainingPipelineEntityServer.ValidateAsync` rejects it at save, and the dominance threshold is clamped at enforcement time so rows written before this validation existed cannot disable the guard. Also unifies `DEFAULT_DOMINANCE_THRESHOLD`, which was defined twice with different values (`0.85` vs `0.6`) — agent-authored pipelines had been held to a materially laxer guard than hand-authored ones.

  **Dead CSS shipped to production (`@memberjunction/ng-dashboards`, `@memberjunction/ng-conversations`).** These packages build with bare `ngc` — no Sass step — so `styleUrls` content is embedded verbatim. Native CSS nesting makes `&:hover` accidentally work, but it cannot do string concatenation, so every `&__elem` / `&--modifier` rule was silently dropped. Three components were affected. **This resurrects styling that has never rendered**: the realtime media-surface tab bar had no active-tab indicator, and evidence playback had no active-turn highlight and no played-progress color on its waveform. A new `check:ui-ngc-scss` CI gate prevents the trap re-arming.

  Also fixes `@memberjunction/ai-azure`, whose unit tests had never actually run — the package had test files and a vitest config but no `test` script.

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [42a680a]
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
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/predictive-studio-core@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/record-set-processor-base@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/predictive-studio-sidecar@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/record-set-processor-base@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/predictive-studio-core@5.48.0
  - @memberjunction/predictive-studio-sidecar@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Minor Changes

- 46a06ac: Predictive Studio phase 2: per-record prediction contributions, as-of scoring fix, Studio UX overhaul.
  - **Per-record prediction contributions (P1-5)**: sidecar `/predict` returns the signed top feature drivers behind each row's prediction for linear models (`coef_ · transformed value` — exact and cheap; tree/ensemble models return none and callers fall back to global feature importance). Typed end-to-end via the new `PredictionContribution` in the shared sidecar contract.
  - **Fix — as-of column now covered by the anti-skew hydration guard**: `AsOfStrategy` `column` mode reads its cutoff date off each record, but the required-columns set only tracked feature columns + target, so a scoring scope's narrow projection that dropped the date column failed every record at `resolveAsOfDate` (live repro: 0/6747, circuit breaker). The as-of column is now hydrated and hard-asserted exactly like a feature column; two regression tests added.
  - **Studio UX**: purged all `//` comments from PS SCSS (this package embeds raw SCSS, so `//` comments reach the browser as invalid CSS and silently eat the next rule — root cause of the pipeline-pill layout breakage); Training Pipelines and Model Registry columns now scroll independently via fill-mode content hosts; Models door gains the missing `[Flex]` page body; hero card flattened to standard surface tokens; Predictions door gains business-predictions/at-risk view-models, agent context, and copilot view-models.
  - **Docs**: `plans/predictive-studio-guardrails.md` records 8 field-tested guardrail gaps (G1–G8) with proposed fixes; G8 (the as-of hydration gap) ships fixed here.

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [46a06ac]
  - @memberjunction/core@5.47.0
  - @memberjunction/predictive-studio-core@5.47.0
  - @memberjunction/predictive-studio-sidecar@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/record-set-processor-base@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/record-set-processor-base@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/predictive-studio-core@5.46.0
  - @memberjunction/predictive-studio-sidecar@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/predictive-studio-core@5.45.1
  - @memberjunction/predictive-studio-sidecar@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/record-set-processor-base@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/record-set-processor-base@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/predictive-studio-core@5.45.0
  - @memberjunction/predictive-studio-sidecar@5.45.0

## 5.44.0

### Minor Changes

- 18b5bf0: Predictive Studio — business-user experience + a deterministic prediction-builder agent

  **`@memberjunction/predictive-studio-core`** — adds the **trust translator** (`deriveTrustVerdict`): turns a model's raw metrics into a plain-language Poor/Fair/Good/Excellent verdict + a `canAct` action gate. Shared by the UI (catalog badges + workspace gate) and the agent's publish gate, so a coin-flip / unmeasured model is fail-safe blocked (never silently acted on or published).

  **`@memberjunction/predictive-studio`** — elevates the Model Development Agent into a domain-builder (Database-Designer pattern): a deterministic `PredictiveStudioPipelineBuilder` (pure code, no LLM) turns the agent's approved `ModelingPlanSpec` into a real `MJ: ML Training Pipeline`, trains it, and **publishes only if the trust verdict clears the bar**; a `PredictiveStudioPipelineBuilderAgent` code sub-agent wraps it and a `PredictiveStudioModelDevAgent` orchestrator forces approve→build deterministically. Covered by unit, in-process integration, and an AgentRunner-driven agent-loop test.

  **`@memberjunction/ng-dashboards`** — a new business-user **Predictions** surface (the default Predictive Studio nav item): a catalog of published models reframed as plain-language predictions with trust badges (Poor/unmeasured blocked as "Needs an analyst"); a trust-gated workspace with a ranked at-risk list, plain-language drivers, and four actions (review / save scores / send to a list / export); and a "+ New prediction" docked Model Dev Agent co-pilot. Zero ML jargon — the analyst surfaces remain as Advanced.

  Also **consolidates the Predictive Studio nav from eight flat top-level items into three doors** — `Predictions` (business), `Studio` (the build/run workbench: Overview · Pipelines · Algorithm Catalog · Experiments · Compare Runs), and `Models` (Model Registry · Models in Production). The two workbench doors are single resources hosting an internal left-nav that swaps the existing section panels, with the active section round-tripped through a `section` query param (deep links + back/forward). The seven old per-section resources and the legacy monolith dashboard are removed. Also **fixes the embedded "New prediction" / Model Dev Agent co-pilot** not sending the first message: the chat-area was missing its conversation lifecycle wiring (`isNewConversation` + `conversationCreated`), so the suppressed empty-state input had no conversation to write into and silently no-op'd.

  **`@memberjunction/ng-conversations`** — fixes the realtime session widget's surface/Details panel not opening for a new user (or the agent): the on-demand "Details peek" no longer also requires the cross-session disclosure ratchet, so it opens at any level.

### Patch Changes

- 04f7863: Predictive Studio — Operate flow hardening + score-time train/serve skew fix

  **`@memberjunction/predictive-studio`** — Fix a silent train/serve skew in the FeatureAssembly score path. On-demand / scheduled scoring receives its records from an upstream Record-Set-Processing scope that may load them with a narrow field projection, dropping virtual/denormalized feature columns (e.g. a value-list field joined into the entity view but absent from the base table). The model trained on those columns, so their absence at score time silently degraded every prediction toward a constant. `FeatureAssemblyExecutor.assemble()` now re-reads any _absent_ required feature column from the **same entity view the training path reads** (keyed by primary key; columns already present are untouched, so training / full-load paths incur no extra read), and **hard-fails** if a required column is still absent — converting a silent "Succeeded with degenerate output" into a clear `Failed` run that bubbles to the run history and UI. The guardrail also protects training (a pipeline declaring a column the view doesn't expose now fails loudly up front). Covered by new unit tests (hydration, hard-fail, train/serve parity) and an integration assertion that on-demand predictions vary across a multi-type scope.

  **`@memberjunction/ng-dashboards`** — Predictive Studio: (1) "Models in Production" tab now reloads the selected model's run history + scoring bindings after the Operate dialog runs / schedules / binds a model, so a just-created run appears immediately (the reactive model stream refreshes deploy state but not the on-demand run list); (2) the Home recent-activity feed no longer crashes when a scoring run or model event arrives with a missing/invalid timestamp (it falls back gracefully instead of throwing); (3) Operate dialog summary grammar + a stale idle-state caption.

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
- Updated dependencies [18b5bf0]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/predictive-studio-core@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/record-set-processor-base@5.44.0
  - @memberjunction/predictive-studio-sidecar@5.44.0
