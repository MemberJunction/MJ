# @memberjunction/scheduling-engine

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
  - @memberjunction/actions@5.51.12
  - @memberjunction/actions-base@5.51.12
  - @memberjunction/ai-agents@5.51.12
  - @memberjunction/ai-prompts@5.51.12
  - @memberjunction/global@5.51.12
  - @memberjunction/record-set-processor@5.51.12
  - @memberjunction/templates@5.51.12
  - @memberjunction/ai-core-plus@5.51.12
  - @memberjunction/notifications@5.51.12
  - @memberjunction/integration-engine@5.51.12
  - @memberjunction/core-entities@5.51.12
  - @memberjunction/sqlserver-dataprovider@5.51.12
  - @memberjunction/scheduling-engine-base@5.51.12
  - @memberjunction/scheduling-base-types@5.51.12

## 5.51.11

### Patch Changes

- 524a3c1: Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
- Updated dependencies [4a42eb2]
- Updated dependencies [c583525]
- Updated dependencies [a7208b4]
- Updated dependencies [ed2d04d]
- Updated dependencies [93bd443]
- Updated dependencies [9a0b558]
- Updated dependencies [01e6865]
- Updated dependencies [816dc6b]
- Updated dependencies [bad64c0]
- Updated dependencies [524a3c1]
  - @memberjunction/core@5.51.11
  - @memberjunction/actions-base@5.51.11
  - @memberjunction/actions@5.51.11
  - @memberjunction/sqlserver-dataprovider@5.51.11
  - @memberjunction/ai-agents@5.51.11
  - @memberjunction/core-entities@5.51.11
  - @memberjunction/templates@5.51.11
  - @memberjunction/global@5.51.11
  - @memberjunction/ai-prompts@5.51.11
  - @memberjunction/ai-core-plus@5.51.11
  - @memberjunction/notifications@5.51.11
  - @memberjunction/integration-engine@5.51.11
  - @memberjunction/record-set-processor@5.51.11
  - @memberjunction/scheduling-engine-base@5.51.11
  - @memberjunction/scheduling-base-types@5.51.11

## 5.51.10

### Patch Changes

- Updated dependencies [1b04a9d]
- Updated dependencies [0eb8b26]
- Updated dependencies [2a5b6f5]
- Updated dependencies [ef19353]
- Updated dependencies [c6d31f1]
- Updated dependencies [00d8e94]
- Updated dependencies [b49986a]
- Updated dependencies [9fdb8f0]
- Updated dependencies [1361a93]
- Updated dependencies [e1f383d]
  - @memberjunction/core@5.51.10
  - @memberjunction/sqlserver-dataprovider@5.51.10
  - @memberjunction/ai-agents@5.51.10
  - @memberjunction/core-entities@5.51.10
  - @memberjunction/actions-base@5.51.10
  - @memberjunction/ai-core-plus@5.51.10
  - @memberjunction/ai-prompts@5.51.10
  - @memberjunction/actions@5.51.10
  - @memberjunction/notifications@5.51.10
  - @memberjunction/integration-engine@5.51.10
  - @memberjunction/record-set-processor@5.51.10
  - @memberjunction/scheduling-engine-base@5.51.10
  - @memberjunction/templates@5.51.10
  - @memberjunction/global@5.51.10
  - @memberjunction/scheduling-base-types@5.51.10

## 5.51.9

### Patch Changes

- Updated dependencies [64eabbf]
- Updated dependencies [0f70265]
  - @memberjunction/core@5.51.9
  - @memberjunction/sqlserver-dataprovider@5.51.9
  - @memberjunction/ai-agents@5.51.9
  - @memberjunction/ai-core-plus@5.51.9
  - @memberjunction/ai-prompts@5.51.9
  - @memberjunction/actions-base@5.51.9
  - @memberjunction/actions@5.51.9
  - @memberjunction/notifications@5.51.9
  - @memberjunction/integration-engine@5.51.9
  - @memberjunction/core-entities@5.51.9
  - @memberjunction/record-set-processor@5.51.9
  - @memberjunction/scheduling-engine-base@5.51.9
  - @memberjunction/templates@5.51.9
  - @memberjunction/global@5.51.9
  - @memberjunction/scheduling-base-types@5.51.9

## 5.51.8

### Patch Changes

- Updated dependencies [f125894]
  - @memberjunction/core@5.51.8
  - @memberjunction/ai-agents@5.51.8
  - @memberjunction/ai-core-plus@5.51.8
  - @memberjunction/ai-prompts@5.51.8
  - @memberjunction/actions-base@5.51.8
  - @memberjunction/actions@5.51.8
  - @memberjunction/notifications@5.51.8
  - @memberjunction/integration-engine@5.51.8
  - @memberjunction/core-entities@5.51.8
  - @memberjunction/record-set-processor@5.51.8
  - @memberjunction/sqlserver-dataprovider@5.51.8
  - @memberjunction/scheduling-engine-base@5.51.8
  - @memberjunction/templates@5.51.8
  - @memberjunction/global@5.51.8
  - @memberjunction/scheduling-base-types@5.51.8

## 5.51.7

### Patch Changes

- Updated dependencies [1065e96]
  - @memberjunction/core@5.51.7
  - @memberjunction/core-entities@5.51.7
  - @memberjunction/sqlserver-dataprovider@5.51.7
  - @memberjunction/ai-agents@5.51.7
  - @memberjunction/ai-core-plus@5.51.7
  - @memberjunction/ai-prompts@5.51.7
  - @memberjunction/actions-base@5.51.7
  - @memberjunction/actions@5.51.7
  - @memberjunction/notifications@5.51.7
  - @memberjunction/integration-engine@5.51.7
  - @memberjunction/record-set-processor@5.51.7
  - @memberjunction/scheduling-engine-base@5.51.7
  - @memberjunction/templates@5.51.7
  - @memberjunction/global@5.51.7
  - @memberjunction/scheduling-base-types@5.51.7

## 5.51.6

### Patch Changes

- Updated dependencies [8dcd058]
- Updated dependencies [594c8b1]
- Updated dependencies [cae3fed]
- Updated dependencies [59125f5]
- Updated dependencies [c892e54]
- Updated dependencies [dc33c7f]
  - @memberjunction/global@5.51.6
  - @memberjunction/ai-agents@5.51.6
  - @memberjunction/integration-engine@5.51.6
  - @memberjunction/core@5.51.6
  - @memberjunction/sqlserver-dataprovider@5.51.6
  - @memberjunction/ai-core-plus@5.51.6
  - @memberjunction/ai-prompts@5.51.6
  - @memberjunction/actions-base@5.51.6
  - @memberjunction/actions@5.51.6
  - @memberjunction/notifications@5.51.6
  - @memberjunction/core-entities@5.51.6
  - @memberjunction/record-set-processor@5.51.6
  - @memberjunction/scheduling-engine-base@5.51.6
  - @memberjunction/scheduling-base-types@5.51.6
  - @memberjunction/templates@5.51.6

## 5.51.5

### Patch Changes

- Updated dependencies [a1af21d]
- Updated dependencies [5115043]
  - @memberjunction/core@5.51.5
  - @memberjunction/ai-agents@5.51.5
  - @memberjunction/ai-core-plus@5.51.5
  - @memberjunction/ai-prompts@5.51.5
  - @memberjunction/actions-base@5.51.5
  - @memberjunction/actions@5.51.5
  - @memberjunction/notifications@5.51.5
  - @memberjunction/integration-engine@5.51.5
  - @memberjunction/core-entities@5.51.5
  - @memberjunction/record-set-processor@5.51.5
  - @memberjunction/sqlserver-dataprovider@5.51.5
  - @memberjunction/scheduling-engine-base@5.51.5
  - @memberjunction/templates@5.51.5
  - @memberjunction/global@5.51.5
  - @memberjunction/scheduling-base-types@5.51.5

## 5.51.4

### Patch Changes

- Updated dependencies [9d60dfc]
- Updated dependencies [4349a70]
- Updated dependencies [4fe6b23]
- Updated dependencies [ecb32fd]
- Updated dependencies [59e42d5]
- Updated dependencies [3e25fab]
- Updated dependencies [a907eae]
- Updated dependencies [6901aaa]
- Updated dependencies [c3ab75e]
- Updated dependencies [75e94d7]
- Updated dependencies [612f08e]
- Updated dependencies [e26ad53]
- Updated dependencies [d120f2e]
- Updated dependencies [05a3b17]
- Updated dependencies [d4b1edf]
- Updated dependencies [f761180]
- Updated dependencies [bd01671]
- Updated dependencies [e9a5530]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
  - @memberjunction/ai-agents@5.51.4
  - @memberjunction/core@5.51.4
  - @memberjunction/core-entities@5.51.4
  - @memberjunction/sqlserver-dataprovider@5.51.4
  - @memberjunction/ai-prompts@5.51.4
  - @memberjunction/global@5.51.4
  - @memberjunction/templates@5.51.4
  - @memberjunction/actions@5.51.4
  - @memberjunction/record-set-processor@5.51.4
  - @memberjunction/ai-core-plus@5.51.4
  - @memberjunction/actions-base@5.51.4
  - @memberjunction/notifications@5.51.4
  - @memberjunction/integration-engine@5.51.4
  - @memberjunction/scheduling-engine-base@5.51.4
  - @memberjunction/scheduling-base-types@5.51.4

## 5.51.3

### Patch Changes

- Updated dependencies [391fa16]
- Updated dependencies [ca2021c]
- Updated dependencies [3231af9]
- Updated dependencies [ebe2f88]
- Updated dependencies [849fea1]
  - @memberjunction/core@5.51.3
  - @memberjunction/global@5.51.3
  - @memberjunction/ai-prompts@5.51.3
  - @memberjunction/ai-core-plus@5.51.3
  - @memberjunction/sqlserver-dataprovider@5.51.3
  - @memberjunction/ai-agents@5.51.3
  - @memberjunction/actions-base@5.51.3
  - @memberjunction/actions@5.51.3
  - @memberjunction/notifications@5.51.3
  - @memberjunction/integration-engine@5.51.3
  - @memberjunction/core-entities@5.51.3
  - @memberjunction/record-set-processor@5.51.3
  - @memberjunction/scheduling-engine-base@5.51.3
  - @memberjunction/templates@5.51.3
  - @memberjunction/scheduling-base-types@5.51.3

## 5.51.2

### Patch Changes

- f560edc: Fix a `TypeError` that could kill an agent mid-run during context assembly, and take down scheduled-job dispatch entirely (`__mj_CreatedAt?.getTime is not a function`, `job.NextRunAt.getTime is not a function`).

  Two defects, one crash:
  - **`BaseEngine.OnExternalCacheChange` poisoned `entity_object` caches (the root cause).** When a cross-server cache-change event carried a payload, its rows — plain JSON objects, since cache payloads are serialized — were assigned straight into the engine property. For a config whose effective `ResultType` is `entity_object` (the default), that silently replaced the array's `BaseEntity` instances with plain objects, so `BaseEntity`'s coercing accessors were bypassed and a date field declared `Date` held a raw ISO string. Rows are now materialized via `TransformSimpleObjectToEntityObject` — the same conversion RunView's own cache-hit path uses — before assignment, with `'simple'` configs still passing through untouched and any failure degrading to the pre-existing full reload. Because materialization is async, the payload branch now claims a refresh generation (`beginConfigRefresh`/`isLatestConfigRefresh`, as `LoadSingleConfig` already does) so overlapping cache events cannot commit out of order. This affects **every** engine with `CacheLocal: true`.
  - **Unguarded `Date` method calls on those fields (the crash sites).** Optional chaining does not protect them — `"…"?.getTime` is `undefined`, and calling it throws. A new `ToEpochMs(value)` helper is exported from `@memberjunction/global` (a pure date utility — it needs no entity or metadata concepts) and now backs every affected read across four engines: `AgentContextInjector.sortExamples`/`sortNotes`, `AIEngine.fallbackGetNotesFromCache`/`fallbackGetExamplesFromCache`, `ConversationEngine.sortConversations`, and the scheduling engine's `isJobDue` plus its `NextRunAt`/`EndAt` diagnostics. It also closes a latent issue in the previous form: an Invalid `Date`'s `getTime()` returns `NaN`, which `?? 0` did not catch, yielding an incoherent comparator.

  Two exposures worth calling out. `AIEngine.fallbackGetNotesFromCache` is reached whenever the note vector service is uninitialized or a query embedding fails, so semantic retrieval with real input text could crash too — not just the empty-input path. And `SchedulingEngine.isJobDue` throws on the _first_ job in the dispatch loop, so a poisoned cache stopped **all** scheduled jobs from running, on every poll, until the cache reloaded.

  `isJobDue` also had a silent variant of the same bug: `evalTime < job.StartAt` does not throw on a string — relational operators coerce toward numbers, an ISO string yields `NaN`, and every comparison is false — so `StartAt`/`EndAt` activation windows silently stopped being enforced and a job could fire outside its range with nothing in the logs. Those comparisons now go through `ToEpochMs` as well.

  Making the cache-event path work also exposed a filtering gap (caught in review): `SchedulingEngineBase` loads `MJ: Scheduled Jobs` unfiltered and applies its Active-only invariant in memory, but only re-applied it on entity events — not after a cross-server cache event, whose payload carries every row. In a multi-instance deployment, one server's engine load could therefore hand another server's dispatch loop Disabled/Paused/Pending jobs. The engine now re-applies the filter (and notifies `JobsChanged$`) after `OnExternalCacheChange`, and `isJobDue` independently refuses non-Active jobs so dispatch can never depend on the array staying pre-filtered.

- Updated dependencies [f560edc]
- Updated dependencies [0130b53]
  - @memberjunction/global@5.51.2
  - @memberjunction/core@5.51.2
  - @memberjunction/core-entities@5.51.2
  - @memberjunction/ai-agents@5.51.2
  - @memberjunction/scheduling-engine-base@5.51.2
  - @memberjunction/ai-core-plus@5.51.2
  - @memberjunction/ai-prompts@5.51.2
  - @memberjunction/actions-base@5.51.2
  - @memberjunction/actions@5.51.2
  - @memberjunction/notifications@5.51.2
  - @memberjunction/integration-engine@5.51.2
  - @memberjunction/record-set-processor@5.51.2
  - @memberjunction/sqlserver-dataprovider@5.51.2
  - @memberjunction/scheduling-base-types@5.51.2
  - @memberjunction/templates@5.51.2

## 5.51.1

### Patch Changes

- Updated dependencies [c0c3a0d]
- Updated dependencies [cc6f321]
- Updated dependencies [e10a71f]
  - @memberjunction/actions@5.51.1
  - @memberjunction/global@5.51.1
  - @memberjunction/core@5.51.1
  - @memberjunction/ai-agents@5.51.1
  - @memberjunction/record-set-processor@5.51.1
  - @memberjunction/sqlserver-dataprovider@5.51.1
  - @memberjunction/ai-core-plus@5.51.1
  - @memberjunction/ai-prompts@5.51.1
  - @memberjunction/actions-base@5.51.1
  - @memberjunction/notifications@5.51.1
  - @memberjunction/integration-engine@5.51.1
  - @memberjunction/core-entities@5.51.1
  - @memberjunction/scheduling-engine-base@5.51.1
  - @memberjunction/scheduling-base-types@5.51.1
  - @memberjunction/templates@5.51.1

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/notifications@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/scheduling-engine-base@5.51.0
  - @memberjunction/templates@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/scheduling-base-types@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/notifications@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/scheduling-engine-base@5.50.0
  - @memberjunction/templates@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/scheduling-base-types@5.50.0

## 5.49.0

### Patch Changes

- 88d707b: Communication **DryRun** send mode + a real HTML-body fallback fix.
  - **DryRun seam (new capability)** — `Message.DryRun` and `MessageResult.DryRun` on the base contract (`communication-types`), threaded through the engine and honored by all five shipping providers (SendGrid, Gmail, Twilio, MS Graph, Expo Push). When `DryRun` is true a provider runs its **full** preflight + payload construction and reports success **without** contacting its external service, stamping `MessageResult.DryRun = true`. Lets scheduled jobs and tests exercise the entire send pipeline with zero real messages sent. `scheduling-engine` passes the flag through on scheduled communication sends.
  - **B64 fix (`communication-engine`)** — `ProcessedMessageServer.Process` derives the HTML body from the BodyTemplate (its HTML content render, or the documented rendered-text fallback), then the trailing `else` branch unconditionally overwrote it with `HTMLBody || ''` — so any message without an explicit HTMLBody/HTMLBodyTemplate shipped an **empty** HTML body, making the fallback dead code. The derived value is now preserved (`HTMLBody || ProcessedHTMLBody || ''`).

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

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [5473e9a]
- Updated dependencies [bc388e3]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [70c658c]
- Updated dependencies [9d6e3d9]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0
  - @memberjunction/templates@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/notifications@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/scheduling-engine-base@5.49.0
  - @memberjunction/scheduling-base-types@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/notifications@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/scheduling-engine-base@5.48.0
  - @memberjunction/templates@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/scheduling-base-types@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/notifications@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/scheduling-engine-base@5.47.0
  - @memberjunction/templates@5.47.0
  - @memberjunction/global@5.47.0
  - @memberjunction/scheduling-base-types@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/notifications@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/scheduling-engine-base@5.46.0
  - @memberjunction/templates@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/scheduling-base-types@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/templates@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/notifications@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/global@5.45.1
  - @memberjunction/scheduling-engine-base@5.45.1
  - @memberjunction/scheduling-base-types@5.45.1

## 5.45.0

### Minor Changes

- c1f2d3d: User Routines (P1.5): user-owned scheduled/monitoring routines that run an Agent, Action, or Prompt on a cron schedule. New UserRoutine/UserRoutineRecipient/UserRoutineRun schema; UserRoutineDispatcherDriver scheduled-job driver (1-minute sweep, claim-before-run, bounded concurrency, per-routine isolation, runs as the owner, Template-driven notifications with OnChange result-hash detection, RequestedSkillIDs pre-arming for Agent targets); pure UserRoutineProcessor schedule/notify primitives shared with MJUserRoutineEntityServer (NextRunAt on save, cron validation) and MJUserRoutineRecipientEntityServer (User-xor-Email); lazy non-startup UserRoutineEngine; new @memberjunction/ng-user-routines widget set (list/editor/history + command-center composite + slide-in, cancelable Before/After events, Agent-only creation with categorical ng-trees picker); conversations bottom-sidebar Routines section gated by ShowRoutines input AND entity-Read permission (hosted in both the generic workspace sidebar and Explorer's Chat wrapper); Routines Explorer app; pure cron preset/describe helpers now in @memberjunction/global (CronUtils); mj-tree gains a DefaultExpansion input ('first-level' | 'all' | 'none'); BaseScheduledJob gains IsHighFrequencyByDesign so by-design pollers (the routine dispatcher) opt out of the high-frequency cron warning; Agent-target routines run inside a dedicated per-routine Conversation (Application-scoped via the Routines app so it stays out of the default chat list; RunAgentInConversation writes proper user/assistant turns; standalone fallback when the app is absent); UserRoutine.ConversationID schema + open-conversation and open-execution-record event chains through the conversations hosts; server-side cascade delete (recipients + run bookkeeping) so routines that have run delete cleanly; agent picker is a compact mj-tree-dropdown (DefaultExpansion pass-through added); mj-slide-panel settles to transform:none when open so position:fixed descendants (dropdown panels) keep true viewport coordinates; time-relative sidebar/card/history text is snapshot-based (NG0100 fix); 16-test live integration suite + live Playwright E2E; Explorer notifications page rebuilt (day-grouped cards, sanitized HTML + Markdown message rendering with expand/collapse previews, snapshot relative times, removal of a test harness that created junk Conversations on Mark-All-Read) and the seeded routine notification template gains a compact Markdown Text body that the dispatcher now prefers for in-app delivery (the HTML document stays for email); new @memberjunction/ng-composer package extracts the conversations message composer (mention editor + dropdown + message input box) so the routine editor's InitialMessage field uses the mention editor without an ng-conversations dependency cycle — and the composer's mention/command triggers are PLUGGABLE: a generic ComposerTriggerProvider contract (TriggerChar/Key/Priority/GetSuggestions, generic MentionSuggestion with provider-supplied presets) with two supply modes (explicit [TriggerProviders] list, or ClassFactory discovery via @RegisterClass(ComposerTriggerProvider,'<key>') filtered by [ExcludedTriggerKeys]), leaving ng-composer with ZERO AI knowledge; the AI plugins moved to ng-conversations (composer-plugins: 'agent-mentions' '@' agents+users w/ configuration presets, 'record-mentions' '#' entities+queries, 'skill-commands' '/' skills — tree-shake-guarded by LoadComposerPlugins(); MentionAutocompleteService moved back to ng-conversations as a BaseSingleton engine shared by plugins and components) plus a new mj-ai-composer wrapped component that proxies the full mj-message-input-box surface with the AI triggers built in and familiar EnableAgentMentions/EnableEntityMentions/EnableSkillCommands convenience flags (the chat composer now uses it); the routine editor uses discovery mode with agent-mentions excluded.

### Patch Changes

- d461df0: Auto-restart scheduled-job polling when a job is activated after MJAPI boot. Adds a JobsChanged$ notification on the base engine (covering local and cross-server changes) that wakes a suspended poll timer, and re-applies the Active-only filter on event-driven refreshes.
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
- Updated dependencies [d461df0]
  - @memberjunction/core@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/scheduling-engine-base@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/notifications@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/templates@5.45.0
  - @memberjunction/scheduling-base-types@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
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
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/scheduling-engine-base@5.44.0
  - @memberjunction/scheduling-base-types@5.44.0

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
  - @memberjunction/record-set-processor@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/scheduling-engine-base@5.43.0
  - @memberjunction/scheduling-base-types@5.43.0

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

- 6d970cd: Runtime SQL dialect correctness on PostgreSQL:
  - **scheduling-engine**: PostgreSQL-correct heartbeat lease extension — affected-rowcount handling +
    mixed-case column quoting in `spExtendScheduledJobLease`, with a PG-only migration. _(migration → minor)_
  - **postgresql-dataprovider** + call-sites (archiving-engine, core-entities, ng-dashboards,
    ng-entity-communications): translate T-SQL date functions (`GETDATE()`, `DATEADD`, etc.) in
    runtime SQL clauses to PostgreSQL equivalents. _(code → patch)_

- 0fa3cbc: Record Set Processing & Record Processes, plus the Remote Operations primitive.

  **Remote Operations** (`@memberjunction/core`, `@memberjunction/global`, `@memberjunction/graphql-dataprovider`, `@memberjunction/server`) — a typed, provider-routed capability the browser and server both invoke through one call site, the peer of `BaseEntity` (CRUD) and `RunView` (set reads):
  - `BaseRemotableOperation<TInput,TOutput>` with `OperationKey` / `RequiredScope` / `RequiresSystemUser` / `ExecutionMode`; `Execute()` routes per-provider, `ExecuteServer()` runs in-process and never throws on logical failure.
  - `IRemoteOperationProvider.RouteOperation` on `ProviderBase` (the documented power tool), in-process dispatch in `DatabaseProviderBase`, GraphQL marshalling in `GraphQLDataProvider`, and the single generic `ExecuteRemoteOperation` resolver that composes the existing API-key-scope + user-permission auth chain.
  - Genericized value-mapping resolver in `@memberjunction/global` (`getValueAtPath` / `resolveMappingRef` / `resolveValueMapping`) — one canonical mapping engine over pluggable named sources.

  **Record Set Processing substrate** (`@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`) — a hardened iterate-a-record-set-and-do-work engine with three pluggable seams (source / processor / run-tracker): batching, bounded concurrency, rate limiting, circuit breaker, checkpoint/resume, and pause/cancel. Ships Array/View/List/Filter/Keyset sources; Action / Agent / Infer record processors; a uniform `WriteBackProcessor` that applies an `OutputMapping` (fields / child record) to any work type; the `RecordProcessExecutor` facade (Scope→source, Work→processor); and the `RecordProcess.RunNow` / `GetRunStatus` / `Pause` / `Resume` / `Cancel` control operations.

  **Record Processes facade** (`@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/scheduling-engine`, `@memberjunction/actions`) — the `MJ: Record Processes` definition (Work × Scope × Trigger) plus generic `MJ: Process Runs` / `Process Run Details` tracking and the `MJ: Remote Operations` registry. `MJRecordProcessEntityServer` reconciles the owned recurrence Scheduled Job on save; `RecordProcessScheduledJobDriver` runs a process on its cron schedule and links each `ProcessRun` back to its `ScheduledJobRun`; the Entity Action `GetRecordList` View/List fan-out backs scoped iteration.

### Patch Changes

- Updated dependencies [256ab06]
- Updated dependencies [9b9b484]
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
  - @memberjunction/core@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/record-set-processor@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/scheduling-engine-base@5.42.0
  - @memberjunction/scheduling-base-types@5.42.0

## 5.41.0

### Minor Changes

- 2e48d1a: Add heartbeat-based lease renewal to the scheduled job engine (#2749): running jobs can opt in via context.heartbeat() to keep their concurrency slot alive (atomic, token-checked spExtendScheduledJobLease), with a new ScheduledJob.MaxRuntimeMinutes override for single-long-call jobs that can't beat mid-flight.

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [6f227ab]
- Updated dependencies [2e48d1a]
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
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/scheduling-engine-base@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/scheduling-base-types@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ai-agents@5.40.2
- @memberjunction/sqlserver-dataprovider@5.40.2
- @memberjunction/ai-core-plus@5.40.2
- @memberjunction/actions-base@5.40.2
- @memberjunction/actions@5.40.2
- @memberjunction/integration-engine@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/global@5.40.2
- @memberjunction/scheduling-engine-base@5.40.2
- @memberjunction/scheduling-base-types@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/scheduling-engine-base@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/scheduling-base-types@5.40.1

## 5.40.0

### Minor Changes

- 54c9526: Make the scheduling engine's lock/stats sproc calls dialect-aware so scheduled jobs fire on PostgreSQL. The three atomic lock sprocs (acquire → stats-update → release) previously emitted hardcoded T-SQL `EXEC`, which PostgreSQL rejects with a syntax error on the first dispatch tick — meaning no scheduled job ever fired on PG. Calls now route through `provider.Dialect.ProcedureCallSyntax` (`EXEC` on SQL Server, `SELECT * FROM fn(...)` on PostgreSQL) via a new `buildLockSprocCall` helper, the lock-sproc permission probe skips cleanly on non-SQL-Server platforms, and a PG-only migration ports the three routines to plpgsql functions. SQL Server output is byte-identical to before — no behavioral change on the default platform.

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [6ea4de7]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/scheduling-engine-base@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/scheduling-base-types@5.40.0

## 5.39.0

### Minor Changes

- 3d4510c: Add an agent-run watchdog that prevents `AIAgentRun` records from being left in `Status='Running'` after a process restart, crash/OOM, or a failed terminal-state write. While a run is in flight the owning process stamps a new `LastHeartbeatAt` column; a staleness-based sweep (once on boot and on a timer) force-fails any `Running` run whose heartbeat has gone stale, and a graceful-shutdown handler cancels the in-flight runs the process owns. All timing is anchored to the database clock and the sweep only ever touches `Status='Running'` rows, so it is safe across multiple MJAPI instances behind a load balancer. Also adds an optional, opt-in `Agent Run Sweep` scheduled-job type (`AgentRunSweepScheduledJobDriver`) that runs the same idempotent sweep through MJ's scheduler for audit/observability.
- 0bef51b: decouple poll loop from job execution to prevent single hung job from stalling the scheduler

### Patch Changes

- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [a1e2776]
- Updated dependencies [eaee99f]
- Updated dependencies [3c53858]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [a2aecc7]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/scheduling-engine-base@5.39.0
  - @memberjunction/scheduling-base-types@5.39.0

## 5.38.0

### Patch Changes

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
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/scheduling-engine-base@5.38.0
  - @memberjunction/scheduling-base-types@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/scheduling-engine-base@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/scheduling-base-types@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/scheduling-engine-base@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/scheduling-base-types@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/scheduling-engine-base@5.35.0
  - @memberjunction/scheduling-base-types@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/scheduling-engine-base@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/scheduling-base-types@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/scheduling-engine-base@5.34.0
  - @memberjunction/scheduling-base-types@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/scheduling-engine-base@5.33.0
  - @memberjunction/scheduling-base-types@5.33.0

## 5.32.0

### Patch Changes

- 26ee07c: fix vectorization crash from using non-provider Metadata() fallback, and harden ScheduledJobEngine lock lifecycle with save verification and DB reload after stale lock cleanup
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/scheduling-engine-base@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/scheduling-base-types@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0
  - @memberjunction/scheduling-engine-base@5.31.0
  - @memberjunction/scheduling-base-types@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1
- @memberjunction/scheduling-engine-base@5.30.1
- @memberjunction/scheduling-base-types@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/scheduling-engine-base@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/scheduling-base-types@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/scheduling-engine-base@5.29.0
  - @memberjunction/global@5.29.0
  - @memberjunction/scheduling-base-types@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [1d62875]
- Updated dependencies [115e4da]
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/scheduling-engine-base@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/scheduling-base-types@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/sqlserver-dataprovider@5.27.1
  - @memberjunction/scheduling-engine-base@5.27.1
  - @memberjunction/scheduling-base-types@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/sqlserver-dataprovider@5.27.0
- @memberjunction/ai-agents@5.27.0
- @memberjunction/ai-core-plus@5.27.0
- @memberjunction/actions-base@5.27.0
- @memberjunction/actions@5.27.0
- @memberjunction/integration-engine@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/global@5.27.0
- @memberjunction/scheduling-engine-base@5.27.0
- @memberjunction/scheduling-base-types@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/scheduling-engine-base@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/scheduling-base-types@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/scheduling-engine-base@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/scheduling-base-types@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/scheduling-engine-base@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/scheduling-base-types@5.24.0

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
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/scheduling-engine-base@5.23.0
  - @memberjunction/scheduling-base-types@5.23.0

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
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/scheduling-engine-base@5.22.0
  - @memberjunction/scheduling-base-types@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
  - @memberjunction/core@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/scheduling-engine-base@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/scheduling-base-types@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/scheduling-engine-base@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/scheduling-base-types@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/global@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0
  - @memberjunction/scheduling-engine-base@5.19.0
  - @memberjunction/scheduling-base-types@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [5f91957]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0
  - @memberjunction/scheduling-engine-base@5.18.0
  - @memberjunction/scheduling-base-types@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [bbfbf5e]
- Updated dependencies [9881045]
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/scheduling-engine-base@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/scheduling-base-types@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/scheduling-engine-base@5.16.0
  - @memberjunction/global@5.16.0
  - @memberjunction/scheduling-base-types@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0
  - @memberjunction/scheduling-engine-base@5.15.0
  - @memberjunction/global@5.15.0
  - @memberjunction/scheduling-base-types@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/scheduling-engine-base@5.14.0
  - @memberjunction/global@5.14.0
  - @memberjunction/scheduling-base-types@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/integration-engine@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/scheduling-engine-base@5.13.0
  - @memberjunction/scheduling-base-types@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [6f9350c]
- Updated dependencies [05f19ff]
- Updated dependencies [257512b]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/integration-engine@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/scheduling-engine-base@5.12.0
  - @memberjunction/global@5.12.0
  - @memberjunction/scheduling-base-types@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/scheduling-engine-base@5.11.0
  - @memberjunction/global@5.11.0
  - @memberjunction/scheduling-base-types@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1
- @memberjunction/scheduling-engine-base@5.10.1
- @memberjunction/scheduling-base-types@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/scheduling-engine-base@5.10.0
  - @memberjunction/global@5.10.0
  - @memberjunction/scheduling-base-types@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/scheduling-engine-base@5.9.0
  - @memberjunction/scheduling-base-types@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/scheduling-engine-base@5.8.0
  - @memberjunction/global@5.8.0
  - @memberjunction/scheduling-base-types@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/scheduling-engine-base@5.7.0
  - @memberjunction/global@5.7.0
  - @memberjunction/scheduling-base-types@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/scheduling-engine-base@5.6.0
  - @memberjunction/global@5.6.0
  - @memberjunction/scheduling-base-types@5.6.0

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
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/scheduling-engine-base@5.5.0
  - @memberjunction/scheduling-base-types@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/global@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1
- @memberjunction/scheduling-engine-base@5.4.1
- @memberjunction/scheduling-base-types@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/scheduling-engine-base@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0
  - @memberjunction/scheduling-base-types@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/global@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1
- @memberjunction/scheduling-engine-base@5.3.1
- @memberjunction/scheduling-base-types@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/scheduling-engine-base@5.3.0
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
  - @memberjunction/core@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/scheduling-engine-base@5.2.0
  - @memberjunction/scheduling-base-types@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/sqlserver-dataprovider@5.1.0
  - @memberjunction/scheduling-engine-base@5.1.0
  - @memberjunction/scheduling-base-types@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/global@5.0.0
  - @memberjunction/scheduling-engine-base@5.0.0
  - @memberjunction/scheduling-base-types@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/scheduling-engine-base@4.4.0
  - @memberjunction/global@4.4.0
  - @memberjunction/scheduling-base-types@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/global@4.3.1
- @memberjunction/sqlserver-dataprovider@4.3.1
- @memberjunction/scheduling-engine-base@4.3.1
- @memberjunction/scheduling-base-types@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/scheduling-engine-base@4.3.0
  - @memberjunction/global@4.3.0
  - @memberjunction/scheduling-base-types@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-agents@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/actions-base@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/global@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0
- @memberjunction/scheduling-engine-base@4.2.0
- @memberjunction/scheduling-base-types@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/scheduling-engine-base@4.1.0
  - @memberjunction/global@4.1.0
  - @memberjunction/scheduling-base-types@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/global@4.0.0
  - @memberjunction/scheduling-engine-base@4.0.0
  - @memberjunction/scheduling-base-types@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/actions-base@3.4.0
  - @memberjunction/scheduling-engine-base@3.4.0
  - @memberjunction/global@3.4.0
  - @memberjunction/scheduling-base-types@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/actions-base@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/scheduling-engine-base@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/global@3.3.0
  - @memberjunction/scheduling-base-types@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/actions-base@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/scheduling-engine-base@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/global@3.2.0
  - @memberjunction/scheduling-base-types@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-agents@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/actions-base@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/global@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1
- @memberjunction/scheduling-engine-base@3.1.1
- @memberjunction/scheduling-base-types@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-agents@3.0.0
- @memberjunction/ai-core-plus@3.0.0
- @memberjunction/actions-base@3.0.0
- @memberjunction/actions@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/global@3.0.0
- @memberjunction/sqlserver-dataprovider@3.0.0
- @memberjunction/scheduling-engine-base@3.0.0
- @memberjunction/scheduling-base-types@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/actions-base@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/scheduling-engine-base@2.133.0
  - @memberjunction/global@2.133.0
  - @memberjunction/scheduling-base-types@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/actions-base@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/scheduling-engine-base@2.132.0
  - @memberjunction/global@2.132.0
  - @memberjunction/scheduling-base-types@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/actions-base@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/scheduling-engine-base@2.131.0
  - @memberjunction/global@2.131.0
  - @memberjunction/scheduling-base-types@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/actions-base@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/global@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1
- @memberjunction/scheduling-engine-base@2.130.1
- @memberjunction/scheduling-base-types@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/actions-base@2.130.0
  - @memberjunction/scheduling-engine-base@2.130.0
  - @memberjunction/global@2.130.0
  - @memberjunction/scheduling-base-types@2.130.0

## 2.129.0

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
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/actions-base@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/scheduling-engine-base@2.129.0
  - @memberjunction/scheduling-base-types@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/actions-base@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/scheduling-engine-base@2.128.0
  - @memberjunction/global@2.128.0
  - @memberjunction/scheduling-base-types@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/actions-base@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/scheduling-engine-base@2.127.0
  - @memberjunction/scheduling-base-types@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-agents@2.126.1
- @memberjunction/actions-base@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/global@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1
- @memberjunction/scheduling-engine-base@2.126.1
- @memberjunction/scheduling-base-types@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/actions-base@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/scheduling-engine-base@2.126.0
  - @memberjunction/global@2.126.0
  - @memberjunction/scheduling-base-types@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/actions-base@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/scheduling-engine-base@2.125.0
  - @memberjunction/global@2.125.0
  - @memberjunction/scheduling-base-types@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/actions-base@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/scheduling-engine-base@2.124.0
  - @memberjunction/global@2.124.0
  - @memberjunction/scheduling-base-types@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agents@2.123.1
- @memberjunction/actions-base@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/global@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1
- @memberjunction/scheduling-engine-base@2.123.1
- @memberjunction/scheduling-base-types@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/actions-base@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0
  - @memberjunction/scheduling-engine-base@2.123.0
  - @memberjunction/scheduling-base-types@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/actions-base@2.122.2
  - @memberjunction/scheduling-engine-base@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2
  - @memberjunction/scheduling-base-types@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agents@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/global@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1
- @memberjunction/scheduling-engine-base@2.122.1
- @memberjunction/scheduling-base-types@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/scheduling-engine-base@2.122.0
  - @memberjunction/global@2.122.0
  - @memberjunction/scheduling-base-types@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/scheduling-engine-base@2.121.0
  - @memberjunction/global@2.121.0
  - @memberjunction/scheduling-base-types@2.121.0

## 2.120.0

### Patch Changes

- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/scheduling-engine-base@2.120.0
  - @memberjunction/global@2.120.0
  - @memberjunction/scheduling-base-types@2.120.0

## 2.119.0

### Patch Changes

- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/scheduling-engine-base@2.119.0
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
  - @memberjunction/ai-agents@2.118.0
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/scheduling-engine-base@2.118.0
  - @memberjunction/global@2.118.0
  - @memberjunction/scheduling-base-types@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/scheduling-engine-base@2.117.0
  - @memberjunction/global@2.117.0
  - @memberjunction/scheduling-base-types@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
- Updated dependencies [a8d5592]
  - @memberjunction/core@2.116.0
  - @memberjunction/global@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/scheduling-engine-base@2.116.0
  - @memberjunction/scheduling-base-types@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0
  - @memberjunction/global@2.115.0
  - @memberjunction/scheduling-engine-base@2.115.0
  - @memberjunction/scheduling-base-types@2.115.0

## 2.114.0

### Patch Changes

- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/global@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0
  - @memberjunction/scheduling-engine-base@2.114.0
  - @memberjunction/scheduling-base-types@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/scheduling-engine-base@2.113.2
  - @memberjunction/global@2.113.2
  - @memberjunction/scheduling-base-types@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [c126b59]
- Updated dependencies [ed74bb8]
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/global@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0
  - @memberjunction/scheduling-engine-base@2.112.0
  - @memberjunction/scheduling-base-types@2.112.0

## 2.110.1

### Patch Changes

- @memberjunction/ai-agents@2.110.1
- @memberjunction/actions@2.110.1
- @memberjunction/core@2.110.1
- @memberjunction/core-entities@2.110.1
- @memberjunction/global@2.110.1
- @memberjunction/sqlserver-dataprovider@2.110.1
- @memberjunction/scheduling-engine-base@2.110.1
- @memberjunction/scheduling-base-types@2.110.1

## 2.110.0

### Patch Changes

- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [8f1384a]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/scheduling-engine-base@2.110.0
  - @memberjunction/core@2.110.0
  - @memberjunction/global@2.110.0
  - @memberjunction/scheduling-base-types@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e2a6338]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/scheduling-engine-base@2.109.0
  - @memberjunction/core@2.109.0
  - @memberjunction/global@2.109.0
  - @memberjunction/scheduling-base-types@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [d205a6c]
- Updated dependencies [656d86c]
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/scheduling-engine-base@2.108.0
  - @memberjunction/core@2.108.0
  - @memberjunction/global@2.108.0
  - @memberjunction/scheduling-base-types@2.108.0

## 2.107.0

### Minor Changes

- e05a672: migration
- 0dd1d04: migration
- 0be127f: migration

### Patch Changes

- Updated dependencies [e05a672]
- Updated dependencies [0dd1d04]
- Updated dependencies [0be127f]
  - @memberjunction/scheduling-engine-base@2.107.0
  - @memberjunction/scheduling-base-types@2.107.0
  - @memberjunction/ai-agents@2.107.0
  - @memberjunction/actions@2.107.0
  - @memberjunction/core@2.107.0
  - @memberjunction/core-entities@2.107.0
  - @memberjunction/global@2.107.0
  - @memberjunction/sqlserver-dataprovider@2.107.0
