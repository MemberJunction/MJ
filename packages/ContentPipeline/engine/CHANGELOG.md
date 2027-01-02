# @memberjunction/content-pipeline

## 6.3.0-edge.9

### Minor Changes

- d9f9681: Add MemberJunction core Record Digests primitive (`MJ: Record Digest Types`, `MJ: Record Digest Type Sources`, `MJ: Record Digest Epoches`, `MJ: Record Digest Documents`, `MJ: Record Digests`, `MJ: Record Digest Citations`, `MJ: Record Digest Requests`), distributed work-queue Record Processes (`MJ: Process Run Items`, `MJ: Process Schedule States`, RSP-1..RSP-4 fixes, hard run-level cost caps, deterministic evenly-spread & `LastDay` scheduling), dual-engine SQL Server & PostgreSQL migrations (`pg-migrate-v2`), `ArtifactGraphIndexer` managed-artifact no-index exclusion, `RecordDigest.*` Remote Operations, `Build Record Digest` Action, and L0/L1/L1R/L1A/L3A Record Digests UI surfaces across React Display Showcase and MJ Explorer.

### Patch Changes

- ef89166: Add RFC 9309 `RobotsTxtPolicy` enforcement (`Allow`/`Disallow` longest-match with UTF-8 octet normalization, ReDoS-safe wildcard `*`/`$` matching, `User-Agent` specificity, per-attempt capped `Crawl-delay`, fail-open 404 / RFC 9309 §2.3.1.4 fail-closed 5xx defaults with configurable overrides), bounded single-hop SSRF-hardened `ExternalDestinationPolicy` (private-IP/scheme/redirect-chain blocking, host allowlists, tenant path-prefix scoping, optional `<iframe>` discovery), and a resumable two-stage shallow-crawl + decision-guided `IPageSelectionStrategy` / `DecisionGuidedPageSelector` (`AIDecisionRunner`-ready with non-fatal optional Playwright screenshot capture) to `WebsiteCrawl` and `HeadlessPageRenderer`.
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
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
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
- Updated dependencies [ef89166]
- Updated dependencies [84c62db]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/notifications@6.3.0-edge.9
  - @memberjunction/content-autotagging@6.3.0-edge.9
  - @memberjunction/record-set-processor@6.3.0-edge.9
  - @memberjunction/storage@6.3.0-edge.9
  - @memberjunction/ai-prompts@6.3.0-edge.9
  - @memberjunction/record-set-processor-base@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/templates@6.3.0-edge.9
  - @memberjunction/credentials@6.3.0-edge.9
  - @memberjunction/content-pipeline-base@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/aiengine@6.3.0-edge.9
  - @memberjunction/tag-engine@6.3.0-edge.9
  - @memberjunction/ai-segmentation@6.3.0-edge.9
  - @memberjunction/ai-vectors@6.3.0-edge.9
  - @memberjunction/pii-protection-mj@6.3.0-edge.9
  - @memberjunction/ai-vectordb@6.3.0-edge.9
  - @memberjunction/document-parsing@6.3.0-edge.9
  - @memberjunction/network-utils@6.3.0-edge.9
  - @memberjunction/pii-protection@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 5c73090: MJ Core Workflows Dogfood Initiative:
  - **C1 (Unified Inbox Message Triage — Smart 3-Tier Intelligence Stack):** Migrate Unified Inbox message triage (`InboxService.runIngestionPipeline`, `TriageThread`, and `ReTriageThread`) into a first-class 6-step shipped MJ Flow workflow (`Inbox: Message Triage Workflow`) with org-pluggable workflow resolution (`ResolveConfiguredWorkflow` / `Inbox.TriageWorkflow` application setting protected against `Developer`/`Integration` writes via `inbox.%` RLS, enforcing `Type = 'Flow'` and deterministic `$0` convergence judge), 6 overrideable `@RegisterClass(BaseAction, ...)` step actions (`Load Context` -> `Evaluate Rules` -> `Fast Decision Triage` -> `AI Classify and Triage` -> `Apply Outcomes and Sync` -> conditional `Urgent / VIP Hook`), and narrow `#8324` Entity-Layer Agent Inbox Binding scope enforcement:
    - **Tier 1 (Explicit Hard Policies):** `MJ: Inbox Rules` handles explicit org/user hard policies; explicit `SkipAITriage: true` always takes precedence over smart overrides on ingestion.
    - **Tier 2 (Fast Smart Decision Model):** `Inbox: Fast Decision Triage` (`InboxFastDecisionTriageAction`) invokes MJ's native `AIDecisionRunner` (`Default Decision` prompt: Gemini Decision 2 -> Jev -> LLM Decision) over sanitized opaque-ID live org/user `MJ: Inbox Categories`, `priority`, `needsReply`, `disposition` (`Keep`/`Archive`/`Snooze`), and `isComplexOrAmbiguous` in milliseconds (governed monotonically via `EffectivePolicy.FastDecisionMode: 'Active' | 'Shadow' | 'Off'`, default `'Active'`), reading message content strictly from server-only `AsyncLocalStorage` `ScopeState` so zero message text leaks into `MJ: AI Agent Runs`, `Run Steps`, or `Action Execution Logs` (`MJ: AI Prompt Runs.Messages` retains sanitized inputs under standard MJ prompt auditing). _Upgrade Notice:_ Routine threads settled directly by Tier 2 persist category, priority, `NeedsReply`, and confident executable disposition without generating a prose `TriageSummary`, suggested tags, follow-up, or draft proposal; threads with an existing `TriageSummary` or a custom org `DefaultTriagePromptID` automatically escalate to Tier 3.
    - **Tier 3 (Smart General LLM Escalation):** Automatically routes to `Inbox: AI Classify Thread` on unrounded confidence `< 0.75` across `priority`/`category`/`disposition`, effective `Urgent`/`High` priority or `VIP` (including deterministic rule outcomes), `isComplexOrAmbiguous >= 0.5`, `Snooze` (`DispositionRequiresDetails`), personal user steering, rule/user smart overrides, custom `DefaultTriagePromptID`, existing thread summary refresh, `ManualReTriage` (skipping Tier 2), large category catalogs (`TooManyCategories` > 20), `Shadow`/`Off` mode, or Decision timeout/unavailable failover (preserving Tier 2 category/priority with `Disposition` stripped if Tier 3 subsequently fails or its prompt is unavailable on ingestion).
  - **C2 (Agent Learning Canon Cycle):** Ship the first-class 6-step `Agent Learning: Canon Cycle Workflow` MJ Flow workflow resolved via `AgentLearning.CycleWorkflow` (app-scoped -> global -> canonical fallback, enforcing `Type = 'Flow'` and deterministic `$0` convergence judge), `DefaultCanonLearningCycleWorkflowRunner`, `Run Agent Learning Cycle` orchestrator action, an **Active** daily scheduled job (`0 7 4 * * *` UTC with `MaxRuntimeMinutes: 60` and `ConcurrencyMode: 'Skip'`, staggered from the 15-minute Memory Manager cron), and 6 overrideable `@RegisterClass(BaseAction, ...)` stage actions (`Sync Agent Memory` with durable cross-worker SQL locking -> `Run Dreaming Stage` -> `Verify and Review Proposals` -> `Process Provisional Expiry` -> `Finalize Learning Cycle` -> extensible `Notify Steward Queue` hook). Preserves all compiled D33, D34, D41/A50 blind-sample redaction, A2 unknown-cost, A36 Canon-graph permission, A64 replay-only isolation, D61 chunked batched note-source pre-check, `DryRun` zero-mutation, and cooperative `AbortSignal` invariants, plus V4 durable creation and independent `__mj_UpdatedAt` mutation keyset watermarks (with sub-millisecond `SameMsIDs` safety, a 2,000-entry semantic note content-hash cache committed on window completion plus `MJ: Record Changes` fallback so metadata-only score decay avoids re-billing, and a 3-attempt cap on failing pairs), scope-aware non-graph `ClaimHash` with atomic DB serialization, two-step in-transaction falsifier verification, `Pending` `'Create Note'` and `'Supersede Notes'` settlement (`Active` on Approve / `Archived` on Reject or Withdrawal, exempt from Memory Manager's 7-day stale-Pending sweep), keyset-paged AI review with fenced claim leases, replay budget enforcement, provider-scoped catalog & graph isolation (with fail-closed cross-database refusal in `AgentRunner`/`BaseAgent` when a request provider targets a different database than `AIEngine.Instance`), and `canon.%`/`agentlearning.%`/`inbox.%` application-layer RLS protection.
  - **C3 (Knowledge Hub Ingestion, Autotag & Canon Promotion):** Ship the shared `ExecuteConfiguredFlowWorkflow` helper in `@memberjunction/ai-agents` and the 5-step `Knowledge Hub: Ingestion and Canon Promotion Workflow` Flow agent (`KnowledgeHub.IngestionWorkflow` setting, disabled-by-default nightly schedule, and 6 overrideable `@RegisterClass(BaseAction, ..., 1)` step actions coordinating content autotagging, entity & Canon vector sync, compiled Canon contradiction sweeping, conditional knowledge steward review routing, and cycle finalization while preserving per-graph `Use` permissions, verdict freshness guards, `DryRun`, and USD caps).
  - **C4 (User Onboarding and Provisioning):** Ship the 4-step `Users: Post-Creation Onboarding Workflow` Flow agent (`Users.OnboardingWorkflow` setting, 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`, and an asynchronous post-commit dispatch hook in `NewUserBase.createNewUser`) replacing bespoke `NewUserBase` TypeScript subclasses for profile linking and welcome notices while keeping AuthN token checks, invite-only domain gates, and atomic user/role creation strictly compiled.
  - **C5 (Duplicate Detection Review and Governed Merge):** Ship the 4-step `Data Governance: Duplicate Review and Governed Merge Workflow` Flow agent (`DataGovernance.DuplicateReviewWorkflow` setting and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) enforcing `MJ: Entity Documents` `AutomationLevel` & threshold floors, live survivor/loser existence checks, bare/prefixed `CompositeKey` survivor resolution, `LLMProposedFieldMap` preservation, Steward Review routing (including deferred overlaps and `AllowAutoMerge=false`), and compiled transactional `DatabaseProviderBase.MergeRecords`.
  - **C6 (Stored Query and Generated Action Code Approval):** Ship the 4-step `Governance: Query and Action Code Approval Workflow` Flow agent (`Governance.ArtifactApprovalWorkflow` setting and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) enforcing definition/code-relevant `MJ: Record Changes` authorship resolution, in-memory static/AI security & performance pre-review with zero SQL/code in payloads or logs, and fail-closed non-author approval routing alongside compiled `MJQueryEntityServer` and `MJActionEntityServer` guards.
  - **C7 (Sampled Agent Eval and Regression Triage):** Ship the 4-step `Testing: Sampled Agent Eval and Regression Triage Workflow` Flow agent (`Testing.SampledEvalTriageWorkflow` setting, 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/scheduling-engine`, and `EvaluateSampledAgentRunsDriver` workflow integration with unseeded fallback and lease heartbeats) orchestrating compiled `ProductionSamplingJob` and `DriftSeries`/`PeriodMeans`/`DriftDeltas` cross-version regression detection keyed by `CriterionKey`.
  - **C8 (Connected Account Expiry and Scope Remediation Nudge):** Ship the 4-step `Auth: Connected Account Expiry and Remediation Workflow` Flow agent (`Auth.ConnectedAccountHealthWorkflow` setting, disabled-by-default daily schedule, and 5 overrideable `@RegisterClass(BaseAction, ..., 1)` actions in `@memberjunction/core-actions`) coordinating non-secret expiry/binding scans, compiled `DefaultUserDelegatedOAuthTokenResolver` single-flight silent refresh (discarding tokens immediately with `RedactOAuthSecrets`), and owner reconnect remediation nudges.
  - **Documentation:** Add [`guides/MJ_CORE_WORKFLOWS_CATALOG_GUIDE.md`](guides/MJ_CORE_WORKFLOWS_CATALOG_GUIDE.md) (indexed in `guides/README.md`) documenting the complete `C1`–`C8` MJ Core Workflows Dogfood catalog, settings, compiled security boundaries, and extensibility patterns.
  - **Upgrade Notice (Smart-ON Learning Default):** `canon.learning.dreamingEnabled` now defaults to `"true"` (previously `"false"`) and the unified `Agent Learning: Canon Cycle Workflow` scheduled job ships `Active`, with stage-level `$0` no-op guards (zero eligible memory-enabled agents, all eligible samples already covered under V4 creation/mutation checkpoints, fewer than 2 distinct credentialed LLM models, zero active Canon graphs, or zero credentialed independent reviewer models) and a shared host `$1.00` USD pre-call budget cap (`canon.learning.maxDreamCycleCostUSD`) enforced across Dreaming, Counterfactual Replay, and AI Proposal Review (using a 75%/25% soft pre-call target between Dreaming and AI Review — an already-started Dreaming call may consume the remaining reserve, while Step 0 Memory Manager retains its own batch/cooldown controls). Deployments wishing to disable only Dreaming should set `canon.learning.dreamingEnabled = 'false'`; to disable the entire unified Agent Learning workflow (including Step 0 Memory Sync, AI Review, and Provisional Expiry), set `AgentLearning.CycleWorkflow = 'disabled'` (or pause the scheduled job).
  - **Upgrade Notice (Active-Only Action Execution Gate):** `ActionEngineServer.RunAction` now enforces `Action.Status === 'Active'` centrally before validation, filters, or executor dispatch (returning `ResultCode: 'ACTION_NOT_ACTIVE'` and logging a warning for `Pending`/`Disabled` actions). Entity-action bindings referencing a non-Active action are skipped with a warning log rather than failing entity saves. Deployments with custom actions left in default `'Pending'` status should update them to `'Active'` if they are intended to run.
- cd5a96a: Add the platform-wide `MJ: Redaction Modes` plugin architecture, `@memberjunction/pii-protection-mj` bridge package, four first-class PII Core Actions (`Detect PII`, `Redact Text`, `Rehydrate Redacted Text`, `Scrub Structured Data`) with declarative actions/skill/prompt metadata, automated Knowledge Hub Feature Pipeline PII scrubbing (spec, engine, and visual builder + config UI), `ContentPipeline` `ScrubPIIStage`, and `.mjdiag` Diagnostics Stage-2 PII scrubbing.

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

- eb9c69d: Fix pre-existing `next` CI unit-test flakes and hygiene gates: replace wall-clock 25ms `setTimeout` race in DesktopApp auto-updater test with deterministic `vi.waitFor`, relax brittle 250ms wall-clock linear-time ceiling in `ScrubStructuredPayload.test.ts` for loaded CI runners, update `ml-output-binding.test.ts` expected `TaskType` list to include `quantile`, preserve `@memberjunction/ai-prompts` exports (including `BasePIIEgressService`) via `importOriginal` in ContentPipeline mocks, document internal L1 consumer chain on `MJInboxAttachmentPreviewModalController`, and rename `agent-preview-popover.dom.test.ts` to `agent-preview-popover.component.dom.test.ts` so the Angular Generic DOM coverage ratchet discovers it.
- Updated dependencies [d0ba4d4]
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
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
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
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [cf585f9]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [4052286]
- Updated dependencies [5695bf3]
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
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/record-set-processor-base@6.3.0-edge.8
  - @memberjunction/record-set-processor@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/network-utils@6.3.0-edge.8
  - @memberjunction/pii-protection@6.3.0-edge.8
  - @memberjunction/pii-protection-mj@6.3.0-edge.8
  - @memberjunction/storage@6.3.0-edge.8
  - @memberjunction/tag-engine@6.3.0-edge.8
  - @memberjunction/ai-segmentation@6.3.0-edge.8
  - @memberjunction/ai-vectors@6.3.0-edge.8
  - @memberjunction/content-autotagging@6.3.0-edge.8
  - @memberjunction/templates@6.3.0-edge.8
  - @memberjunction/ai-vectordb@6.3.0-edge.8
  - @memberjunction/notifications@6.3.0-edge.8
  - @memberjunction/content-pipeline-base@6.3.0-edge.8
  - @memberjunction/credentials@6.3.0-edge.8
  - @memberjunction/document-parsing@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 7a6fce5: Extract 10 P1 runtime prompt/directive/judge sites (12 `MJ: AI Prompts` records and Nunjucks `.template.md` files, including `OutputExample` JSON for `Content Pipeline - Answer Eval Pairwise Judge`) into declarative `metadata/prompts/` with a shared synchronous `AIEngine` lookup/render helper (`RenderMetadataPromptTemplate` / `ResolveActivePromptTemplate`), minimal DB-less fallbacks, and byte-for-byte parity unit tests. Four architecturally constrained items (`ai-bridge-base`, `ai-bridge-server`, `ai-openai`, and Layer-1 `computer-use` default header) are documented as intentionally deferred.

### Patch Changes

- e6e8007: Add multi-tenant Canon extension seams:
  - Add `ReplacesAppLayerRoleFilter` on `ServerSecurityPredicateOptions` (`@memberjunction/core`) and support it in `GenericDatabaseProvider.shouldSkipAppLayerRoleRLS()` (`@memberjunction/generic-database-provider`) so trusted `PreRunView` security hooks enforcing a non-trivial SQL predicate can replace allow-listed stock app-layer `ReadRLSFilter`s when native DB RLS is off on the entity (failing closed on trivial predicates, non-allowlisted custom role filters, active native DB RLS, materialized targets, and always keeping API-key row filters).
  - Export `GRAPH_PERMISSION_PROVIDER_KEY`, `GetGraphPermissionProvider()` (with runtime `instanceof GraphPermissionProvider` guard), and `HasCustomGraphPermissionProvider()` in `@memberjunction/core-entities`, route all 16 `GraphPermissionProvider` instantiations across `MJCoreEntities`, `MJCoreEntitiesServer`, `CoreActions`, and `ContentPipeline` through `ClassFactory`, and bypass the 3 stock RLS-equivalence fast-paths in `GraphEngine` and `CanonGraphEngine` whenever a custom `GraphPermissionProvider` is registered so host `PreRunView` security hooks always run.
  - Export all 5 stock Graph Read-RLS filter ID constants (`UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID`, `UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID`) and frozen `GRAPH_SUBSUMED_READ_RLS_FILTER_IDS` in `@memberjunction/core-entities`.
  - Support opt-in dynamic multi-tenant graph narrowing on non-global scopes (`ScopeConfig.graphIdDimension` requiring `trust: 'ServerDerived'` / `restricts: true` in `SearchContextConfig`, `ScopeConfig.tenantScopedGraphs` / `includeGlobalGraphs`, and `ScopeConfig.graphEntityNames`) in `SearchEngine` and `GraphSearchProvider` with fail-closed defaults, `ExplainScope` diagnostics, and strict intersection against governed `MJ: Search Scope Graphs` rows.
  - Pass graph IDs (instead of non-unique graph names) from `CanonContextResolver` to `ResolveConceptsSemantic`, support optional `ExplicitCitedConceptIDs` in `RecordCitedCanonConcepts` (strictly intersected with `InjectedConcepts`), and scope `RunCanonRetrospectiveProposals` (with `SkippedContextItemBatchCount`) and `CanonScorecard` (`LoadGraphContextItemMetrics`) context-item queries in SQL using deduplicated 200-ID batched `[GraphConceptID] IN (...)` `RunViews` calls.

- bc3a0b8: Adopt synchronous `defuddle` (`^0.19.13`) backed by `linkedom` (`^0.18.15`) for selector-free HTML main-content extraction (#7825, #7826):
  - **`@memberjunction/core-actions`**: Update `TransformHtml` to run synchronous `new Defuddle(document, { url, useAsync: false }).parse()` on `linkedom` when `ExtractMainContent: true`, falling back to the legacy selector cascade when output is empty or under 100 trimmed characters on a non-trivial body; preserve all raw `<title>`/`<meta>`/`canonical` metadata keys and layer normalized `author`, `published`, `siteName`, and `description` (preferring structured `<meta>`/OpenGraph/JSON-LD) while keeping `ExtractMainContent: false` output unchanged; pass `Url` from `WebPageContentAction.processHtml()`; opt `SummarizeContentAction` into `ExtractMainContent: true`.
  - **`@memberjunction/ai-segmentation`**: Add optional `URL?: string` to `ContentCleaningParams` (keeping `BaseContentCleaner.CleanCore()` 100% synchronous) and register opt-in `AutoHtmlContentCleaner` (`'AutoHtml'`) using synchronous `defuddle` + `linkedom` with fallback to `HtmlContentCleaner`.
  - **`@memberjunction/content-pipeline`**: Forward the item's HTTP(S) `record.Identity.EphemeralID` into `ContentCleaningParams.URL` in `SegmentStage.clean()`.
  - **`@memberjunction/server-bootstrap`**: Regenerate `mj-class-registrations.ts` so `AutoHtmlContentCleaner` is registered for `ClassFactory` resolution.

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
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [bc3a0b8]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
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
- Updated dependencies [8c84f53]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [e2c3f43]
- Updated dependencies [40f3897]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/aiengine@6.3.0-edge.7
  - @memberjunction/ai-prompts@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/notifications@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/credentials@6.3.0-edge.7
  - @memberjunction/ai-segmentation@6.3.0-edge.7
  - @memberjunction/templates@6.3.0-edge.7
  - @memberjunction/record-set-processor@6.3.0-edge.7
  - @memberjunction/tag-engine@6.3.0-edge.7
  - @memberjunction/ai-vectors@6.3.0-edge.7
  - @memberjunction/ai-vectordb@6.3.0-edge.7
  - @memberjunction/content-autotagging@6.3.0-edge.7
  - @memberjunction/content-pipeline-base@6.3.0-edge.7
  - @memberjunction/storage@6.3.0-edge.7
  - @memberjunction/record-set-processor-base@6.3.0-edge.7
  - @memberjunction/document-parsing@6.3.0-edge.7
  - @memberjunction/network-utils@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- b93aba7: Canon extraction now grounds every concept and edge in a verbatim quote from the section it came from. The `Graph Concept Extraction` prompt asks for an `evidenceQuote`, and the validator locates it in the section text without an LLM (exact, normalized, then an in-order fuzzy word match, after Google LangExtract's resolver). The result is stored as `{ "Evidence": { Status, Quote, SourceText, StartOffset, EndOffset, Coverage } }` on the `SourcedFrom` edge's `Attributes`, and the citation excerpt is now the matching source passage instead of the start of the model's own description. A quote that cannot be found caps the item's confidence at 0.5; set `GraphRejectUngroundedEvidence: true` on the content source to reject such items instead.
- 0c8f1ac: The `Graph Concept Extraction` prompt now carries two worked examples: one section with a policy, a term, a process and a metric with verbatim evidence quotes, and one section with nothing to extract. They use a fictional cheese-making domain, so a copied example is easy to spot and cannot match a gold-set concept. A new test lints the examples against the production validator: every quote is verbatim, items are in order of appearance, nothing is rejected, and no name or text overlaps the gold set.
- e028032: Canon extraction can now read each text section more than once to raise recall. Set `GraphExtractionPasses` (1–3, default 1) on a content source: later passes are shown what earlier passes found and asked only for what they missed, and the passes are merged with earlier items winning. Passes stop as soon as one adds nothing, a failed later pass keeps what earlier passes found, and media sections are extracted once. Each pass is a full model call, so spend grows with the pass count; changing the count re-extracts affected sections.
- 1f4ce82: A document retrieval benchmark and integration coverage for document structure and extraction evidence.
  - `RunDocumentRetrievalBenchmark` (`@memberjunction/content-pipeline`) scores retrievers on whether they find the section and pages that answer a question, with two offline baselines (`PassageSearchRetriever`, `OutlineRetriever`) and an `IDocumentRetriever` interface for model-driven ones.
  - `BuildFixturePdf` (`@memberjunction/unit-testing`) writes small deterministic PDFs, with a bookmark outline, for tests.
  - New integration bundle `document-structure` (IT240, DS1–DS6) runs the CWRS Volunteer and Facility Handbook, a new 11-page PDF in the Canon demonstration world, through the real pipeline, both actions, the Document Structure graph and the Section Summary process, and checks the world's 12 retrieval questions against what was extracted. `canon-wave1b-extraction.W1B_24` checks extraction evidence end to end on a real database.

- 1f4ce82: Documents keep their structure through the content pipeline, and agents can navigate it.
  - **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
  - **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
  - **Outlines, section reading, and automatic search hints.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on hits from long/multi-section documents (handling IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) while leaving the call decision to the agent.
  - **Section summaries (opt-in, status-driven stage).** Added `SummaryStatus` and `LastSummarizedAt` columns (SQL Server + PostgreSQL) on `MJ: Content Item Chunks`, pluggable `BaseSectionSummarizer` contract and layered `ResolveSectionSummaryConfig` in `@memberjunction/content-pipeline-base`, and `@RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')` `ManagedPromptSectionSummarizer`. `SegmentStage` leaves `SummaryStatus` `NULL` unless `SectionSummaries.Enabled` is `true`, in which case headed chunks start `'Pending'`; `SectionSummaryStage` (`StatusField = 'SummaryStatus'`) writes `Description` + `LastSummarizedAt` on each section's first chunk and settles continuation/short/empty chunks to `'Skipped'`; `Content Pipeline — Section Summary` polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
  - **Per-content-source Document Structure graphs.** A new derived `Contains` edge type and `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) provision per-content-source (or multi-source) `Knowledge` graphs walking item → sections → subsections from `ContentItemID` and `ParentChunkID` so graph permissions follow source ownership. `ForeignKeyEdgeProvider` gains `ExtraFilter` and cross-dialect parent-entity `ScopeFilter` (`ForeignKeyScopeFilter`).
  - Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [b93aba7]
- Updated dependencies [e028032]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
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
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-prompts@6.3.0-edge.6
  - @memberjunction/aiengine@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/content-pipeline-base@6.3.0-edge.6
  - @memberjunction/document-parsing@6.3.0-edge.6
  - @memberjunction/ai-segmentation@6.3.0-edge.6
  - @memberjunction/credentials@6.3.0-edge.6
  - @memberjunction/notifications@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/tag-engine@6.3.0-edge.6
  - @memberjunction/ai-vectors@6.3.0-edge.6
  - @memberjunction/ai-vectordb@6.3.0-edge.6
  - @memberjunction/content-autotagging@6.3.0-edge.6
  - @memberjunction/storage@6.3.0-edge.6
  - @memberjunction/record-set-processor-base@6.3.0-edge.6
  - @memberjunction/record-set-processor@6.3.0-edge.6
  - @memberjunction/templates@6.3.0-edge.6
  - @memberjunction/network-utils@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 7bb2acf: Implement MemberJunction framework-side Content Pipeline and Work Queue substrate fixes:
  - **RecordSetProcessor & Work Queue bridge (`S0`–`S2`, `S4`–`S6`, `N4`):** Enforce `MaxRecords` before calling `IRecordSetSource.NextBatch`, forward per-record `Signal`/`Attempt`/`MaxAttempts`/`DeliveryID`/`ReportProgress` and `IRecordSetSource.Close()`, refuse `DryRun` on queue-backed runs, settle per-record lease aborts immediately without tripping the run circuit breaker, add an open scope registry seam on `RecordProcessorRegistry` and `RecordProcessExecutor` (with `MaxRecords` on `RunRecordProcessOptions`), and implement `QueueRecordSetSource`, `QueueAwareProcessRunTracker`, and module-load `RegisterQueueScope()` in `@memberjunction/work-queue-engine`.
  - **Multimodal duration caps, streaming clip slicing, and model-aware fallback (`W1`):** Add `MaxVideoDurationSeconds` / `MaxAudioDurationSeconds` to `FileCapabilities` and optional `modelName` support on `BaseEmbeddings.GetFileCapabilities(modelName?)` (`GeminiEmbedding`: 120s / 80s for `gemini-embedding-2*`, text-only `null` for `gemini-embedding-001` / `text-embedding-004`); add bounded `ContentMediaLoader.DownloadFileToTempFile()` and pluggable `BaseMediaClipProcessor` / `FfmpegMediaClipProcessor` (with container/MIME transcode fallback and duration overshoot verification); probe and window textless audio/video via `FixedWindowSegmenter` (and clamp `TranscriptSegmenter` `MaxChapterMs`) in `SegmentStage`; slice `[StartMs, EndMs]` clips from a single per-`Finalize` temp file with inline byte clamping and capability-gated text fallback in `EmbedStage`.
  - **Item title in embedded text (`W3`):** Include the owning item's title in `protected EmbedStage.FormatEmbedText()`, deduplicated on whole-phrase boundaries against `Decorator` and `SegmentTitle`.
  - **Additional extractors & content file type metadata (`N5`):** Add OOXML `.pptx` (with `<p:sldIdLst>` slide ordering, `.rels` notes mapping, and pre-inflate entry filtering) and hardened legacy OLE2 `.doc` / `.ppt` support in `@memberjunction/document-parsing`; extend `WordExtractor` (`docx`, `doc`), register `PresentationExtractor` (`pptx`, `ppt`) and `XmlExtractor` (`xml` — namespace-aware JATS, NISO BITS, and generic XML fallback with `protected` extension points); wire `XML` (`Xml`), `DOC` (`Word`), `PPT` (`Presentation`), and `PPTX` (`Presentation`) in `metadata/content-file-types/.content-file-types.json`; and update `@memberjunction/server-bootstrap`'s class registration manifest.
  - **Pipeline stage & committer fixes (`#9`, `#10`, `#11`):** Promote `DiscoverStage.ResolveWalkSource` to `protected`, guard all persistence calls against aborted per-record leases, persist children and sweep orphans in `PipelineProcessor.finalizeBatch()`, thread per-record queue context through unique-`RecordID` batch waves in `ProcessBatch` and `finalizeBatch`, propagate `FailureKind` and final-attempt `Failed` commits in `PipelineProcessor`, preserve `DeliveryID` in `PipelineProcessRunTracker`, and set downstream statuses to `Pending` on first extraction in `WorkingRecordCommitter` only when all downstream statuses are null or `'Pending'`.

### Patch Changes

- 0d6674c: Skip unused row totals when paging through integration maps, archives, vector inputs and graph data. Group list members in a single pass, preserve the caller's selection order and keep distinct record keys separate in the membership cache.

  Build Top-N charts once per refresh while preserving totals and drill-downs when a real category shares the overflow label.

  Avoid allocating regular expressions for SQL string values that contain neither quotes nor null bytes.

- 30e7f45: Fix AI Prompt Run saves failing for UI, Developer and Integration users (MJ#7634). Row-level security hides standalone prompt runs from these roles while letting them insert one, so a prompt run saved as the user was inserted, could not be read back ("no rows returned from SQL"), and every retry hit the primary key. Prompt-run log rows are now written as the system user through the new `GetPromptRunLogEntityObject` (`@memberjunction/ai-core-plus`); `UserID` still records who ran the prompt, and what each user may read is unchanged. A new source guard (`PromptRunWriterCompliance`, part of `check:guards` and CI's Source guards job) fails any server code that builds a prompt run to write with a bare `GetEntityObject`. Loads of an existing prompt run by a caller-supplied ID (the realtime usage, message and finalize updates) stay on the caller's identity, so permissions and RLS still refuse a run the caller does not own, and a `Metadata` wrapper passed as the provider is unwrapped so parallel-child and judge runs also resolve the system user.
- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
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
- Updated dependencies [ed2e38b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/ai-vectors@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/document-parsing@6.3.0-edge.5
  - @memberjunction/record-set-processor-base@6.3.0-edge.5
  - @memberjunction/record-set-processor@6.3.0-edge.5
  - @memberjunction/storage@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ai-prompts@6.3.0-edge.5
  - @memberjunction/content-autotagging@6.3.0-edge.5
  - @memberjunction/templates@6.3.0-edge.5
  - @memberjunction/notifications@6.3.0-edge.5
  - @memberjunction/tag-engine@6.3.0-edge.5
  - @memberjunction/aiengine@6.3.0-edge.5
  - @memberjunction/ai-segmentation@6.3.0-edge.5
  - @memberjunction/ai-vectordb@6.3.0-edge.5
  - @memberjunction/content-pipeline-base@6.3.0-edge.5
  - @memberjunction/credentials@6.3.0-edge.5
  - @memberjunction/network-utils@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 44c3aa4: Canon Follow-Up Slice 2 (Wave 6 learning — reachable, costed, and through the prompt runner):
  - Added first-class MJ Actions (`Build Canon Concept Profiles`, `Propose Canon Usage Measures`, `Run Canon Dreaming Cycle`, `Run Canon Harness Refiner`) with active action metadata and four disabled scheduled jobs.
  - Migrated `CanonConceptProfileBuilder`, `CanonDreamingCycleService`, and `CanonHarnessRefinerService` off caller-supplied model callbacks onto managed prompts executed via `AIPromptRunner`, deriving cost and model IDs from `MJ: AI Prompt Runs` and recording `PromptRunIDs` on ledger proposals (`GeneratorMetadata` / `ProposedPayload`).
  - Added `canon.learning.maxHarnessRefinerCostUSD` setting and pre-call cost-cap enforcement (with Q6 one-call overshoot semantics and stop reporting) plus D33 same-model refusal when falsifier/judge equals proposer.
  - Enforced per-graph `Use` (`Execute`) permission on `CanonConceptProfileBuilder` and `CanonUsageMeasuresProposer` writes, replaced whole-graph `IgnoreMaxRows: true` scans with keyset-paged reads (`AfterKey`), checked `.Success` on every read across all four Wave 6 services and `MemoryToolManager`, and updated `IT225` + added `IT232` live-model verification.
  - Fixed `ExecuteActionWithMiddlewareHooks` to construct a real `RunActionParams` on block and inject governing-policy messages once per action per run.

- 2ae81c7: Canon follow-ups Slice 3 (Wave 7 evidence): persist real extraction evaluation runs from `RealPipelineExtractionRunner` with non-null prompt/config/effort/hash metadata and authoritative `MJ: AI Prompt Runs` totals (removing the fallback hash), give Canon Scorecard measures real DB sources (`MJ: Test Runs` `IT211` for visibility leaks, graph-scoped `MJ: AI Agent Context Items`) or explicit non-ownership markers, load stored concept embeddings for D67 near-duplicate grouping and report post-filtering `EvaluatedConceptCount`, clear `GraphScorecardRun.ExtractionEvaluationRunID` before deleting evaluation runs (S20), align Wave 7 evidence entity metadata (`TrackRecordChanges: false` + descriptions), remove the test-only `_concepts` fallback from `GraphEngine`, and strengthen A62/S20/A68 integration checks.
- 432accc: Canon Post-Merge Follow-Ups Slice 6 (#7254): add `MJ: Graph Contradiction Sweep Verdicts` (`GraphContradictionSweepVerdict`) keyed by graph, pair, and both judge-visible SHA-256 fingerprints with unchanged-pair zero-call skipping, `$2.00` default Strong-tier spend cap + coverage reporting, and disabled scheduled job; record `StoppingDiagnostic` across early sweep exits and document unkeyed-failover fail-closed cost policy; add extracted-vs-persisted drop reconciliation, check-before-call disclosure, and readable `PreSweepContradictsEdges` labels; preserve A69 caller-copy redaction during proposal settlement; extend C15 `MJ: Record Changes` graph-scoped visibility, allow-list redaction, and `RunQuery`/SQL oracle hardening across proposals, proposal sources, and contradiction verdicts; and commit a fresh Strong-tier Gemini live measurement report.
- 1b0908b: Canon Wave 5 (Promotion & Evidence — Slices 5.1–5.6, Frozen Tests #9–#12) and Wave 4 carry-over closures:
  - **Promotion & Evidence (Slices 5.1–5.6, Frozen Tests #9–#12):** deterministic Impact & Confidence scoring (D29); independent AI Reviewer with strict model separation, structured Review Briefs with D41 blind-recommendation sampling & overrule calibration (D33/D41); promotion routing with `Provisional` status, D32 hard auto-approval floor, D30/D41 human-only `MJ: Graph Decision Classes` governance (`MJGraphDecisionClassEntityServer`), D31/D42 approval stamps, D54 canonical note promotion, D61 source-kind defaults; Stewards' Review Queue with D67 `ClusteringEngine` grouping, D41 counts-only Fleet View & D43 sole-source pre-delete warning in Graph Explorer; D34 counterfactual AB/BA replay verification & random holdout; and D37/D63 vector-neighbour contradiction sweep.
  - **Wave 4 carry-over closures & compatibility notes:**
    - `CanonicalizeUndirectedEdgeEndpoints` and `CanonicalGraphEdgeEndpoints` moved from `@memberjunction/core-entities-server` to `@memberjunction/core-entities` (shared by `MJGraphEdgeEntityServer` and `EntityGraphOverlayStore` with no re-exports); hosts importing those symbols from `@memberjunction/core-entities-server` should import them directly from `@memberjunction/core-entities`.
    - Brand-new graph proposals now derive their target graph strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID` columns (the `ProposedPayload.graphId` fallback is removed). Legacy proposals recorded before this change with only `ProposedPayload.graphId` and no `MJ: Graphs` scope can no longer be settled or withdrawn by a graph `Approve` holder (no shipped metadata or migration seeds any `AIAgentLearningCycleProposal` rows).
    - `CanonContextResolver.Resolve` now resolves its default provider via `params.Provider ?? GraphEngine.Instance.ProviderToUse`, logs once and fails closed when absent, and records `'entity_match_question_truncated'` in `BudgetStats.CapsHit` when the host-configured `canon.contextResolver.maxEntityMatchQuestionLength` cap (default `2000`) is hit.
    - `SettleProposalFromAgentRequest` now verifies the narrow `GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION` scope and computes the settlement decision strictly from the row-locked stored `MJ: AI Agent Requests` row in the active transaction.
    - Pre-A42 `Canon Judged Precision Audit` requests lacking `serverCreated: true` resolve their creator from `MJ: Record Changes` (`Type = 'Create'`) so original raisers can withdraw them.
    - Documented Owner-only access under A39 in descriptions of `Predictive Studio Schema Fingerprint` and `Server Installed Version History`.

- 8a333a1: Bind fast classification models (`Gemini 4 Hydrogen`) onto `Graph Concept Resolution`, add configurable bounded concurrency (`GraphMaxSectionConcurrency` bounded by `MAX_GRAPH_SECTION_CONCURRENCY`, **breaking change for invalid callers**: non-integer, non-finite, or out-of-range values outside `1..16` now throw an explicit error rather than silently falling back to `1`; `RunRealPipelineExtraction` with direct-handoff semaphore `CreateAsyncSemaphore`, `RunCanonContradictionSweep`, `MatchSectionConcepts`, and the CWRS live contradiction driver via `canon.contradictionSweep.concurrency`, `canon.graph.conceptMatchConcurrency`, and `canon.graph.docConcurrency`), enforce in-flight spend reservations across `CanonContradictionSweep`, `CanonConceptMatcher`, and `GraphStageSectionExecutor` via `ConcurrentSpendBudget` with `CostCapOvershootUSD` and `DiscardedInFlightModelCallCount` reporting, defer pre-skip accounting to ordered commits, add cross-process `UQ_GraphConcept_GraphID_Name` unique-violation recovery with D68 readability/rejection checks in `GraphStageConceptWriter`, eliminate `IT223.W5CL1` invalid `'concepts-only'` grounding fallback in favor of explicit Slice 4.4/5.6 `'none'`, reuse `STRONG_GOLD_SET_LIVE` extractions in `DRAFT_REPORTING_LIVE` and `JUDGE_LIVE`, add `canon.eval.draftTargetConceptRecall` (`0.40`) / `canon.eval.draftTargetEdgeRecall` (`0.28`) settings and `IT202` tier recall-floor enforcement plus explicit `Tier` and `[W5CL1]` tier/config summary reporting, give `IT202` and `IT223` `MaxExecutionTimeMS: 600000` with `DRAFT` defaults under the 7 Dec ruling (retaining `STRONG` opt-in), add `--exclude-test` to `mj test suite` and run `IT202`/`IT223` concurrently with explicit console summary logging and fail-on-skip checks in `.github/workflows/integration.yml`, serialize per-graph in-process commits in `GraphStageSectionPersister`, extract JSON objects cleanly past thinking preambles in `ParseModelJSONObject`, and harden `cleanupSlice44LiveArtifacts` FK teardown.

### Patch Changes

- 568b9e2: Canon: fixes from the post-merge audit.
  - Metric triggers: a breach that outlasts its cooldown stays one open event (`StillBreached`) instead of failing on the open-breach unique index and reporting an Error on every sweep. A failed read of triggers or prior events, and invalid `QueryParameters` JSON, are reported as errors instead of being treated as "none".
  - Scorecards: a run is never Green while a measure that holds the merge is unmeasured, and the summary lists those measures. When a run is computed as the system user for another caller, concept names and synonyms are withheld from the returned near-duplicate report.
  - Workflow health: a check whose read failed is reported as a warning with the reason, not as a pass with a count of zero, and the readable-graph count no longer falls back to the count of all graphs.
  - Usage `Measures` proposer: audited query runs are matched by audit log type, so real runs are counted.

- 8600c9c: Enforce Canon taxonomy import D61/Q3/Q4 rules, ClaimHash duplicate suppression, and system-level hidden-concept zero-leak checks with dual-DB integration coverage.
- 24fdcd5: Canon Wave 4 (scope, ledger, retrieval, and instance precedence) plus Wave 3 access-control release notes:
  - **Wave 3 access-control behavior note (Finding 399)**: After Wave 3, a Developer who is not an Owner cannot rename, edit, or delete an existing `MJ: Graphs` record until granted `Approve` on that graph. Shipped graphs keep `Read` for the `UI` role and `Use` for `Developer` and `Integration`; newly created graphs grant `Approve` to their creator and nothing to other users or roles until granted.
  - **Slice 4.1 (U4 / D8) — Behavior Change & Migration Note (Finding 410)**: `GraphSearchProvider` now declares `ConsumesLaneKinds = ['Graph']` (previously it consumed `Entity` and `ExternalIndex` lanes and fell back to `defaultGraphNames`). An existing non-global search scope that listed `GraphSearchProvider` with no `MJ: Search Scope Graphs` rows and no `ScopeConfig.graphNames` now reaches **no graph** until rows are added. **How to migrate**: add one `MJ: Search Scope Graphs` row per target graph (setting `Priority` and optional per-graph `MaxResults`); creating the first governed row automatically removes any legacy `ScopeConfig.graphNames` entry in the same transaction so deleting the last governed row later never resurrects legacy names.
  - **Slice 4.1 security & enforcement tightenings (Findings 400–411)**:
    - Removed the `Graph: Approve Edges` shortcut in `GraphRecordChangesReadSecurityHook`, added live-edge endpoint lookup (failing closed if missing), and stripped `ParentID` alongside `Parent` on hidden-parent concept change rows.
    - Refused `RunQuery` execution (for non-Owner, non-system callers) on any saved query whose declared entities or rendered SQL reference a `PostRunView`-protected entity (`MJ: Graph Concepts`, `MJ: Record Changes`, `MJ: Search Scope Graphs`, etc.).
    - Switched `CoreVisibilityRules` paging to keyset `AfterKey` on `ID` and propagated the 100k row-limit reason onto `VisibilityDecision` (`D38`).
    - Added `MJSearchScopeGraphEntityServer` read security (visible only to readers of the bound graph or `Manage` administrators of the scope) and transactional legacy `ScopeConfig.graphNames` cleanup; filtered `ExplainScope` / `ScopeDecisionJSON` Graph lanes by `CanUserReadGraph`; passed graph IDs (not names) to expansion; loaded `MJ: Search Scope Graphs` cache as the system user with fail-closed `SearchResult.Notices` diagnostics; and enforced per-graph `MaxResults` with cap notices.
  - **Slice 4.2 (Proposal Ledger, Materializer, D43 Source-Retraction Review, Frozen Test #8)**: Unified `CanonProposalLedger` and `LearningCycleProposalMaterializer`, non-waking `MJ: AI Agent Requests` settlement in `MJAIAgentRequestEntityServer`, ledger-backed `EntityGraphOverlayStore` & `DomainProposalWriter` (refusing direct `Approved`/`Provisional` proposer writes), transactional D43 source-retraction review requests in `GraphEvidenceRetractor`, and entity-layer Frozen Test #8 enforcement (`MJAIAgentLearningCycleProposalEntityServer`).
  - **Slice 4.2 Behavior Note — Content Pipeline Graph Stage Permission Requirement (Finding 420 / A36)**: Content Pipeline runs writing to a target graph now require `Use` permission on that target graph for the pipeline run user with no bypass (a user lacking `Use` receives a plain refusal message). `Developer` and `Integration` roles already hold `Use` on shipped graphs (A27); custom pipeline service principals targeting non-shipped graphs must be granted `Use` in `MJ: Graph Permissions`.
  - **Findings 427 & 439–441 (`RunView` Server Security Predicate Channel)**: Added unforgeable server-only `AttachServerSecurityPredicate` / `GetServerSecurityPredicates` Symbol channel in `@memberjunction/core`, disabled `runViewCacheEligible` / `shouldAutoCache` when server security predicates are attached, quoted bare column names in `BuildUuidInScopeClause` per platform, and removed `docs-slides-sheets-library-client.DSLC14` from `.github/integration-known-failures/postgresql.json`.
  - **Wave 3 carry-over hardenings**: Closed findings 382, 385–388, 395–398, and Wave 3 Review 3 non-blocking items (allow-list edge record-change endpoint visibility, dropping redacted concept hits from vector/external-index lanes, audience `IsRedacted` propagation, keyset-paged visibility provenance reads past 5,000 rows, batched admin graph permission checks, hidden parent `ParentID` scrubbing, and fail-closed system-user and write-check handling).
  - **Canon Governance Request Creation & Withdrawal Behavior Note (Findings 541 & 561)**: All Canon governance request types (`Canon Proposal Review`, `Canon Source Retraction Review`, `Canon Judged Precision Audit`, `Canon Instance Constraint Conflict`, `Canon Constraint Dispute Review`) and requests targeting `Canon Reviewer` now require server-authorized workflow creation, which stamps authoritative `serverCreated: true` and `raisedByUserId` metadata into `ResponseSchema`. Pre-existing `D69` `Canon Judged Precision Audit` requests created before this release lack that stamp, so their original raiser can no longer withdraw them directly; graph `Approve` holders, Owners, and the system user can still withdraw them.

- f1087c9: Add multimodal decision-model classification (`DecisionTaxonomyClassifier`, `ClassifierKey: 'DecisionTaxonomy'`) to the Content Pipeline `TagStage`, enabling single-pass classification of raw video, audio, images, PDFs, and text into governed `MJ: Tags`, closed-set `MJ: Content Item Attributes`, and ingestion triage flags via `AIDecisionRunner` / `GeminiDecision` (`gemini-decision-1`), plus optional `ShadowDecisionClassifier` evaluation via `StartShadowDecision`.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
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
- Updated dependencies [9ccfb50]
- Updated dependencies [bed927d]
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
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [32469cb]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [a116cdc]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [f5cef60]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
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
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [0107be8]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/aiengine@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ai-prompts@6.3.0-edge.4
  - @memberjunction/content-pipeline-base@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/tag-engine@6.3.0-edge.4
  - @memberjunction/storage@6.3.0-edge.4
  - @memberjunction/notifications@6.3.0-edge.4
  - @memberjunction/ai-segmentation@6.3.0-edge.4
  - @memberjunction/ai-vectors@6.3.0-edge.4
  - @memberjunction/ai-vectordb@6.3.0-edge.4
  - @memberjunction/content-autotagging@6.3.0-edge.4
  - @memberjunction/credentials@6.3.0-edge.4
  - @memberjunction/record-set-processor-base@6.3.0-edge.4
  - @memberjunction/record-set-processor@6.3.0-edge.4
  - @memberjunction/templates@6.3.0-edge.4
  - @memberjunction/document-parsing@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/network-utils@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- e7a45da: Wave 0.1 Canon Full-Run Schema: adds `GraphPermission`, `SearchScopeGraph`, `AIAgentNoteSource`, `AIAgentLearningCycleProposal`, `AIAgentLearningCycleProposalSource`, `AIAgentContextItem`, additive Canon/learning/graph columns (`Provisional` status, concept effective dates, edge authority tier override, graph stale/non-human publish policies, `AIAgent.AllowInFlightMemorySearch`), SQL Server and PostgreSQL migrations, `spDeleteEntityWithCoreDependencies` updates, CodeGen entity/GraphQL/Angular artifacts, `IAgentContextItemDetails` JSONType, and polymorphic FK metadata bindings.
- 082de8a: Replace rule-based concept synthesis in ContentPipeline `GraphStage` with model extraction via the `Graph Concept Extraction` managed prompt (D56): opaque section/item provenance aliases, every extracted concept and edge written `Proposed`, strict output validation that rejects over-length or malformed entries instead of truncating them, and a prompt whose untrusted data (section text, title, heading path, tags, URL, file type, existing concepts) sits in data blocks it cannot close. No model configured means `Outcome.Skipped` with no writes (D58); a provider failure is a failure that carries its spend (`GraphModelExtractionError`); an unparseable or fully rejected response is flagged `ExtractionFailed`; an unknown call cost is reported as `null`, never 0. The AI configuration decides sampling parameters. Removes the unused rule-based clustering (`ConceptSeedClustering`, `SynthesizeCluster`), updates the `IContentSourceGraphOverlayConfig` JSON type (`MaxCostPerRunUSD`, `AIConfigurationID`, `ExtractionPromptName`), adds per-section content-hash caching and per-source cost caps, dual-DBMS deterministic (`IT201`) and live-model (`IT202`) wave 1b checks, and an SG5 replay recorded through the product extractor with its recorder committed.
- c0a0ef2: Canon Wave 1b (Findings 116–183, Slice 6.1, Slice 1b.2, Slice 1b.3, Slice 1b.4, D68, D69):
  - Isolated `GraphStage` done/retry/fatal/skipped state (`GraphOverlay:State`, `GraphOverlay:RetryCount`, `GraphOverlay:RetryNotBefore`, `GraphOverlay:RetryDelaySeconds`, `GraphOverlay:FatalReason`, `GraphOverlay:SkipReason`, `GraphFatal:<section>`, `GraphSkipped:<section>` keyed on content hash + full prompt/model/driver-capability fingerprint) with failure-only bounded retries (`canon.graph.maxRetries`, never charging retries on cancellation before section 1 or external batch cap stops while still bounding item-own unknown embedding cost), unified `IsGraphBuildingEnabled` + dirty-only server-side `MJContentSourceEntityServer`/`MJContentSourceTypeEntityServer` validation, non-persisted run-level overrides, PostgreSQL < 16 clear refusal in `GraphStage`, and `ISJSON`-guarded `Content Pipeline — Graph` `ScopeFilter` without touching `ContentItem.RetryAfter`/`RetryCount`.
  - `@memberjunction/postgresql-dataprovider`: **behavior change for all callers** — `TransformExternalSQLClause` now translates `ISJSON(...)` (using PostgreSQL 16+ `pg_input_is_valid(..., 'jsonb')` with object/array guard, matching SQL Server `ISJSON`), `JSON_VALUE(...)` (using `jsonb_typeof(... #> ARRAY[...])` + `#>> ARRAY[...]` so JSON scalars return text, JSON objects, arrays, and `null` return SQL `NULL`, and malformed text returns `NULL` on PostgreSQL for all callers whereas SQL Server raises without an `ISJSON` guard; note that on SQL Server the `CASE WHEN ISJSON(...) = 1 THEN JSON_VALUE(...)` guarded form requires a column operand and still raises at compile time on a malformed string literal), and ISO-8601 `CONVERT(..., 126|127)` in every `ExtraFilter` and `OrderBy` clause on PostgreSQL (linear-time single-pass quote scanning, zero `TRY_CAST`, zero regex JSON parsing, no version branch in SQL translation); also adds pool- and connection-target-memoized `SHOW server_version_num` detection (`ServerMajorVersion: number | null`, logging at most once per pool/connection target on failure without defaulting unknown to 14). Note also that rejected-concept name trimming in `CanonEmbeddingConfig.LookupRejectedConceptsByNameOrSynonym` uses SQL Server `TRIM(chars FROM [Name])`, which requires SQL Server compatibility level 140+ (SQL Server 2017+).
  - `@memberjunction/ai-gemini`: expanded `GeminiLLM.GetFileCapabilities()` to declare support for `audio/mpeg`, `audio/flac`, `video/mpeg`, and `video/quicktime` for all callers.
  - `@memberjunction/ai-core-plus` & `@memberjunction/ai-prompts`: report `StrippedMediaAttachments` on `AIPromptRunResult` when `AIPromptRunner` strips unsupported media blocks, and add opt-in media payload omission in persisted `AIPromptRun.Messages` via `AIPromptParams.OmitMediaPayloadsInRunLog` (opt-in and enabled by Canon only; default `AIPromptRunner` behavior unchanged).
  - Slice 6.1 (D14, D15, D37, D44, D63–D65): mandatory Canon embedding configuration (`Canon Embedding` prompt + Knowledge Hub settings + fail-closed admin notification via `NotificationEngine`), shared chunk+concept vector space with stored chunk vector reuse, in-run concept vector visibility, single-embed concept sync with full embedding spend tracking, post-extraction `Graph Concept Resolution` model verdicts (`same`/`broader`/`narrower`/`distinct`/`conflicts`, rejected suppression, `proposedSynonym` edge attribute), delete vector cleanup, zero whole-graph loads, and D44 `CoverageScore`.
  - Slice 1b.2 (D49, D57, D59): configuration-driven `Canon Extraction Strong`, `Canon Extraction Draft`, and cross-vendor `Canon Extraction Judge` tiers, corrected `REAL_DOCS_GOLD_CORPUS` v1.2.0 (29 edits + 15 approved additions), committed baseline/6.1/1b.4 producer rigs, live STRONG/DRAFT baselines, 5-run DRAFT variance, D49 judged precision, and deterministic Finding 20 exact replay verification (`IT202`/`IT203`).
  - Slice 1b.3 (D60): multi-graph per-source routing with single-extraction fan-out, strict cross-graph reader isolation, Explorer `GraphOverlayConfigurationPanel` admin UI, and dual-DBMS `IT204`.
  - Slice 1b.4 (D66): multimodal non-text extraction (images, PDFs, audio, video) with metadata-first size gating, single-call-per-media-file grouping, driver capability enforcement, untrusted media boundaries, and dual-DBMS `IT205`.
  - D68: added `'Rejected'` lifecycle status to `MJ: Graph Concepts` (`GraphConcept.Status`) with end-to-end enforcement across candidate selection, concept matching, vector sync, and reader queries so rejected concepts are never offered for reuse or surfaced as active canon.
  - D69: added the `Canon Reviewer` agent and blind human spot-audit workflow via `MJ: AI Agent Requests`, wired through `@memberjunction/server`, `@memberjunction/server-bootstrap`, and `@memberjunction/server-bootstrap-lite`.
- ee1eeae: Canon Wave 2 ("reach"):
  - **U2 Derived Edge Providers & Derived Tags (Slice 2.1):** Added derived edge providers across MJ metadata (`EntityMetadataEdgeProvider`, `UserViewMetadataEdgeProvider`, `QueryMetadataEdgeProvider`, `ActionMetadataEdgeProvider`, `AgentMetadataEdgeProvider`, `SkillMetadataEdgeProvider`, `TagMetadataEdgeProvider`, `ProvenanceAccessPolicies`) and `DerivedTagProvider`.
  - **Authority per Concept (Slice 2.2):** Added `AuthoritativeFor` source-to-concept authority resolution (`CanonAuthorityResolver`) and per-concept authority ranking (`CanonGraphEngine.RankSourcesForConcepts`, `Rank Sources for Concepts` action).
  - **Effective Dates in the Engine (Slice 2.3):** Added point-in-time `EffectiveAsOf` filtering across `GraphEngine`, `CanonGraphEngine`, `Find Graph Path`, `Get Concept Context`, and search/content ranking with supersession awareness.
  - **Database Index Metadata & Weighted Path Ranking (Slice 2.4):** Added `MJ: Entity Indices` and `MJ: Entity Index Fields` schema + apply-time catalog seeds on SQL Server and PostgreSQL, lazy `ProviderBase.EnsureEntityIndexesLoaded()` hydration (zero eager boot overhead), `IndexProposalPersister` for DBAutoDoc, `WeightedPathFinder` exact A\* path ranking, D45 active-only entity guard, and the non-Canon `"MJ Schema"` graph.
  - **Graph Links (Slice 2.5):** Added `MJ: Graph Links` polymorphic record-to-graph linking (`EntityIDFieldName: "EntityID"`), D70 read-isolation RLS filter (`UI: Accessible Graph Links`), server-side write gate and target-record readability validation (`MJGraphLinkEntityServer`), and `MJGraphPermissionEntityServer` + `MJUserRoleEntityServer` RLS cache invalidation.

  ### Must-Ship Release Metadata Migration Note

  The release's `Metadata_Sync` migration **must** ship the graph RLS filter rows from `metadata/row-level-security-filters/.graph-rls-filters.json` and the `MJ: Graph Links` permission bindings from `metadata/entity-permissions/.canon-graph-permissions.json`:
  - `UI: Accessible Graph Links` RLS filter AND its three `MJ: Graph Links` `UI` role permission bindings (`ReadRLSFilterID`, `UpdateRLSFilterID`, `DeleteRLSFilterID`) — required for D70 read isolation on fresh installs and upgrades.
  - `UI: Accessible Graphs` RLS filter — seeded in the metadata migration and intentionally kept unbound until Wave 3 binds graph, concept, and edge reads together.

  ### Upgrade Note for Open App Authors

  Running `mj codegen` against a database migrated to this release now captures `EntityIndex` and `EntityIndexField` metadata in CodeGen run logs (`WHERE NOT EXISTS` guarded and host-catalog-resolved for system-named constraints). Open Apps that include CodeGen-generated `EntityIndex` / `EntityIndexField` statements in their migrations **must** raise their `mjVersionRange` to require this release or newer so those tables exist on target installations.

- c638ac5: An IS-A extension of Content Items gets its file type and content type at hydration, and a producer adopts the rows it lists that have no parent yet.

  **Lookups on an extension's items.** A `Lookup` field (`FileType`, `ContentType`) hydrates from the view's joined name column. An extension's base view carries the inherited `ContentFileTypeID` / `ContentTypeID` but not those names, so its items reached every stage with no file type or content type: Segment's `Cleaners` map could never match and Extract lost the stored file type. `WorkingRecordHydrator.Hydrate` now fills such a field from its foreign key. The name ↔ ID resolution the committer did privately is `LookupNames` (exported), shared by both: it reads `KnowledgeHubMetadataEngine`'s cached rows, matches a name before any alias (a file type's extension), refreshes the cache on a miss at most once per instance (the hydrator and the committer each hold one), and a new lookup entity is one entry in its table.

  **Adopting an existing child.** A produced child that matches a row already in the database by `(ContentSourceID, URL)` reuses that row. When the row has no `ParentID` yet (it was first written top-level, for example by an import or an older manifest expansion), the committer now links it to the producer, so re-expanding a manifest or archive makes its old rows its children: Sync then leaves them alone and deleting the producer cascades to them. A row that already has a parent is never moved, and a link that would close a loop is never written: not to the row itself, nor to one of its descendants (the would-be parent's `ParentID` chain is walked, up to `WorkingRecordCommitter.AdoptionAncestryDepth`, a protected property defaulting to the hierarchy view's depth of 100 that a subclass may override, and the adoption is skipped when the chain reaches the row, cannot be read, already loops, or is deeper than that). The adoption is a structural write, like an extension-row attachment: it is saved (and listed in `ColumnsWritten`) even when nothing else changed, but it resets no stage and refreshes no vector.

- 09041a8: Two login Access drivers open a cookie session for a members-only site, with the user name and password from MJ: Credentials (mapped by `Configuration.AccessCredentials`, as for `Credential`) and the rest from the source's settings.

  `FormLogin` posts the login form through `network-utils`' `HttpRequest` with the SSRF guard on every hop (`HttpResponse.SetCookies` keeps each `Set-Cookie` header on its own; `SafeFetch` / `HttpRequest` gain an `OnRedirect` hook that sees each redirect and may change the next request), keeping cookies in a `tough-cookie` jar (RFC 6265 matching, public suffixes refused) (optionally after a GET of the login page for its cookies and hidden fields, as a form or JSON, with `LoginUsernameField` / `LoginPasswordField` / `LoginExtraFields`, and `LoginSuccessMarker` / `LoginFailureMarker`), following redirects through the SSRF guard and keeping their cookies. `BrowserLogin` drives the login page in the Headless renderer's browser (pre-click, user name, continue, password, submit, confirm, success selector, cookie marker). Both return the session for `SessionOrigins` (default the source's origin) as one `Cookie` header per origin in the new `AccessArtifact.OriginHeaders` (read with `AccessHeadersFor` in content-pipeline-base; every consumer of a session uses it), so a host-only or `Secure` cookie never reaches another origin and same-named cookies of different origins both survive; it expires with the first cookie or `SessionTtlMinutes`. A FormLogin seed GET that answers an error fails the login before anything is posted; a relative `LoginActionURL` resolves against the seed's final URL; a login that runs out of time reports a timeout. `BrowserLogin` checks every redirect hop against the SSRF guard (a redirected navigation becomes a checked navigation; no request that still carries its body, navigation or script fetch, is followed by a 307/308 to another origin, so credentials are never re-posted to another site; a hop to another origin drops the browser's cookie and authorization headers; other requests' redirects are followed hop by hop) and refuses WebSockets, which request routing does not see. `LoginCookieMarker` is checked against the cookies that go to the session's origins; a login whose session lives only in `localStorage` is accepted; an already-cancelled request starts no browser. It also puts the browser's storage state, cut to the session's origins (their cookies and `localStorage`; an identity provider's own cookies stay behind), in `AccessArtifact.Extensions.StorageState` (`SessionStorageState` in content-pipeline-base), and the `Headless` renderer restores it, cookies and localStorage, into each page on the session's origins: the cookies host-only, for the access hosts only. The renderer also forwards no cookie or authorization header on a subresource redirect to another origin, keeps settling (`WaitSelector`, `ScrollToBottom`) within `TimeoutMs` and the cancel signal (a `WaitSelectorTimeoutMs` of 0 or less means the default), and reads a page with no `<body>`. `SafeFetch` releases a redirect's body before calling `OnRedirect` (no socket is held when the hook refuses), and headers `OnRedirect` returns are kept under `StripHeadersOnCrossOriginRedirect`. The server-bootstrap class manifest registers both drivers.

  The `Headless` renderer loads a frame whose navigation redirects to another origin in that origin (the frame is sent on, never served the other origin's page under its own address). Restored session cookies are matched to hosts without regard to case and kept to the schemes the access origins allow (a host reached only over https gets them `Secure`; a `Secure` cookie is not restored for an http-only host), and the session's `Cookie` header is left to the browser only for the origins (scheme and host) those cookies go to. `SafeFetch` strips headers on a hop away from the origin they were chosen for, so an `OnRedirect` hook's headers for B never return to A on A → B → A.

- 09041a8: A source with a page renderer renders only what is HTML, optionally only when a plain fetch finds the page empty, and can tune how the renderer loads a page.

  When a page is rendered is a `BasePageRenderPolicy`, selected by `PageRenderMode` (`Always` or `WhenEmpty`; anything else is `Always`). Extract and the website crawl ask the same policy, and read every setting from a source's layers in one order (a blank string counts as unset, so a lower layer still decides), implemented once in `ConfigurationLayers.ts` (`ConfiguredValue`, `ConfiguredPath`, `MergedWebsiteConfiguration`, `TuningFor`): run, then source, then its `SourceSpecificConfiguration`, then the source type. Extract's own settings, `AccessResolver`'s driver key and credential mapping, and `Tuning` now use it; **`Tuning` changes order**: a source's own `Configuration.Tuning` now outranks its `SourceSpecificConfiguration.Tuning` (before, the reverse), as every other setting does. Every registered class in content-pipeline-base resolves through one `ResolveRegistered` helper. `DiscoverRequest` gains `RunConfiguration` and `TypeConfiguration` for it. The empty-page threshold is `Tuning.EmptyPageTextChars` (default 200).

  Extract and the website crawl no longer hand every http(s) address to `PageRenderer`: a HEAD (or the plain response) says what the address is, and a document file (`IsDocumentContentType`, in network-utils: PDF, Word, Excel, PowerPoint, OpenDocument, an image...) is fetched plainly; any other answer, `application/octet-stream` included, is rendered as before. `Configuration.PageRenderMode: 'WhenEmpty'` fetches each page plainly first and renders only an empty, script-only page (`LooksLikeEmptyPage`, a scan linear in the page's length; only `<svg/>` is taken as self-closing, so a `<script/>`'s or `<style/>`'s text is never counted) or one the site refused to the plain fetch (`RendersAfterRefusal`: a 401, 403 or 5xx, not a 404, 410 or 429); the default `Always` keeps today's behaviour for HTML. A rendered page reaches the Html extractor labelled UTF-8, so the site's own `<meta charset>` does not mis-decode it. `Configuration.PageRendererOptions` (`WaitUntil`, `WaitSelector`, `WaitSelectorTimeoutMs`, `ScrollToBottom`, `UserAgent`) reaches the renderer as `PageRenderRequest.Options`; the `Headless` renderer honours them, and takes Chromium launch arguments from `HeadlessPageRenderer.LaunchArgs` or `MJ_HEADLESS_CHROMIUM_ARGS` (e.g. `--no-sandbox` in a container). Extract's plain fetch sends `Website.UserAgent` and refuses a body past `Website.MaxResponseBytes` as a lasting error.

- 09041a8: An extractor reading a single document can now set its `Date`, `Decorator` and other well-known fields. Extract proposes a single block's `Fields` on the item itself, each at its own confidence and skipping null values, as the stage's own findings (`Extract.Block`): a re-extraction replaces them and another stage's value competes on confidence. Before, only a container's children received `Fields`, and `Date` and `Decorator` cannot travel through `Columns`. A block's `Title` works as before; a `Title` in `Fields` replaces it only when more confident.
- 09041a8: The Html extractor decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`, new), else its own `<meta>` declaration (a declared UTF-16 means UTF-8, per the HTML standard; a declaration in a comment or inside another attribute's text does not count), else UTF-8, so a windows-1252 page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element instead of `<title>` when the site's `<title>` is the same on every page; a selector that is not valid CSS is reported. `network-utils` gains `KnownCharset` and `CharsetOfContentType`, the one charset reader the HTTP client, the Html extractor and the website crawl share.

  The content-type helpers (`IsImageContentType`, `IsTextContentType`, `IsPdfContentType`, `IsSpreadsheetContentType`, `IsWordContentType`) move from `@memberjunction/document-parsing`, which never used them itself, to `@memberjunction/network-utils` (no dependencies), with a new `IsDocumentContentType` built from them. **document-parsing no longer exports them: code that imported them from `@memberjunction/document-parsing` must import them from `@memberjunction/network-utils`** (Get File Content now does).

  The `<meta>` prescan reads a tag to its first `>` outside a quoted value, drops a self-closing slash from an unquoted value (`charset=iso-8859-1/`), lets a blank `charset=""` defer to the tag's `http-equiv`, and, like `CharsetOfContentType`, takes `charset` only as a parameter of its own (not `x-charset=`).

- 09041a8: The Manifest extractor can now tell manifests from datasets and give rows stable identities. With `ExtractorOptions.Manifest.DetectByHeader`, a CSV whose header names none of the `DetectionColumns` (default: the link, text and fallback link columns) is read as one ordinary document instead of failing, so one source can receive both. `FallbackLinkColumns` give a row without text further columns to fetch from; `KeyColumns` identify a row without a link by the first column, or composite of columns joined by `KeySeparator`, that has a value, instead of its position; and `KeyAsURL` makes that key the child item's URL rather than `<manifest URL>#<key>`. With none of these set, behaviour is unchanged.

### Patch Changes

- f7ed930: Add the D35 per-graph Answer Evaluation Harness (`DeterministicFixtureAnswerDriver`, `LiveModelWeeklyAnswerDriver`, `LiveModelPairwiseJudge`, `AddUserCorrectionCase`, shared deterministic rubric scorer) in `@memberjunction/content-pipeline` with deterministic synthetic unit tests of the harness and the live-model `IT197` evaluation check (`plans/canon-wave0-answer-eval-baseline.json`).
- b135829: Add deterministic gold-set extraction scorer (`EquivalenceResolver`, `GoldSetScorer`) with gold-first anti-collapse equivalence resolution and undirected edge support, a real 3-stage (`Segment` -> `Tag` -> `Graph`) extraction runner (`RunRealPipelineExtraction`) with Wave 0 baseline (`wave0-real-pipeline-baseline.json`) over 10 real repository guides, a 15-document unit-test suite measuring the rule-based synthesizer on synthetic fixtures (`wave0-baseline.json`), and recorded Wave 0 metrics in `plans/canon-factory-run-log.md`.
- 7a2f253: Invert MJ: Graph Concepts field governance in MJGraphConceptEntityServer so every dirty updatable non-Status, non-\_\_mj column on Approved, Deprecated, and Provisional concepts is governed by default, and enable pre-validated transactional deletion of pipeline-inferred concepts inside GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION in GraphEvidenceRetractor.
- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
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
- Updated dependencies [09041a8]
- Updated dependencies [09041a8]
- Updated dependencies [09041a8]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [45773bc]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/aiengine@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/content-pipeline-base@6.3.0-edge.3
  - @memberjunction/ai-prompts@6.3.0-edge.3
  - @memberjunction/ai-vectordb@6.3.0-edge.3
  - @memberjunction/content-autotagging@6.3.0-edge.3
  - @memberjunction/templates@6.3.0-edge.3
  - @memberjunction/network-utils@6.3.0-edge.3
  - @memberjunction/document-parsing@6.3.0-edge.3
  - @memberjunction/tag-engine@6.3.0-edge.3
  - @memberjunction/ai-segmentation@6.3.0-edge.3
  - @memberjunction/ai-vectors@6.3.0-edge.3
  - @memberjunction/notifications@6.3.0-edge.3
  - @memberjunction/credentials@6.3.0-edge.3
  - @memberjunction/storage@6.3.0-edge.3
  - @memberjunction/record-set-processor@6.3.0-edge.3
  - @memberjunction/record-set-processor-base@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 30460b0: Canon unification phase U0 (findings F3, F4, F11) and three integration-check repairs.
  - **Edge type registry (F3).** Seeds the edge types the derived providers emit (`Subsets`, `Is A`, `References`, `Reads`, `Composes`, `Field Of`) as provider-only rows, plus `Same As` and `Preferred Over`. Retires `NarrowerThan` as a stored type (it is BroaderThan's inverse label; `AllowStored = 0`). Seeds `MJ: Graph Edge Type Endpoints` rows for `Defines`, `Describes`, `Measures` and `Implements`. A unit test fails when a provider or the synthesizer emits an edge type name with no seeded row.
  - **One direction for the concept edges (F4).** `Defines`, `Describes`, `Measures` and `Implements` run artifact to concept. The Content Pipeline synthesizer now writes them that way, so a pipeline-trained metric concept appears in `ExplainEntity`'s `MeasuringQueries`. Two on-demand FieldRules Record Processes (dry run first) flip edges stored the old way and retype `NarrowerThan` edges.
  - **Proposers check the contract before writing.** `EntityGraphOverlayStore` refuses, logs and counts (`RejectedEdgeCount`) an edge whose type has no row or whose endpoints break the type's endpoint rows. `GraphEdgeEndpointAllows` is the shared rule.
  - **Delete stages (F11).** `GraphEvidenceRetractor` already removes the `Inferred` edges both delete stages leave behind; `DeleteStage` now also keeps a chunk as a tombstone while a `Declared` graph edge still names it, so that edge never points at nothing.
  - **Integration checks.** `fls-closeout-client` probes REST readiness on a scoped route, so CW7/CW8 no longer run before MJAPI's scope cache has the minted key's `full_access` rule (REST enforces key scopes since MJ 6817). `work-bus-core` gives the context user an active Chief of Staff policy for WBC10 (wakes need one since MJ 6825) and restores it in teardown.

- d7a630c: MJ Docs feed the semantic graph as they are saved, and what the graph shows from a document follows the document's own permissions (minor: adds `MJ: Graph Concepts.Origin` and seeds a content source, graph and edge types).
  - **Artifact indexing.** `ArtifactGraphIndexer` (started by `ContentPipelineStartup`) pushes the latest version of each artifact into every push-only Content Source whose `Configuration.Artifacts.ArtifactTypes` names its type: one Content Item per artifact, debounced per artifact, linked to the `MJ: Artifacts` record. A deleted or emptied artifact is taken out of the index. Seeded: content source "MJ Docs" (Markdown Document artifacts, deterministic concept synthesis, so no LLM key is required) feeding a new Knowledge graph, "Library Knowledge".
  - **Text ingest.** `ContentUploadIngestor.IngestText` / `RemoveText` index text that belongs to an entity record without an `MJ: Files` row, at a `record://<entity>/<id>` URL; unchanged text keeps the item (updating its name and description if the record was renamed) and changed text replaces it. `Remove` accepts these items as well as `upload://` ones.
  - **Links and relatedness.** `[[Name]]` in a document becomes a `LinksTo` `MJ: Record Links` row to the artifact of that name (reconciled on every save), projected by the graph's Record Link edge provider. Names are matched case-insensitively and resolved as the document's owner, so a link only points at an artifact its author can open. Deleting an artifact deletes the links to and from it. New `SharedConceptEdgeProvider` relates two records that were sources of the same concept (`SharesConceptWith`), derived on read as the viewer, from `Approved` evidence in the requested graph (plus `Proposed` when the request asks for it, through the new `GraphEdgeRequest.IncludeProposed`). New edge types `LinksTo` and `SharesConceptWith`.
  - **Retraction.** Deleting a content item or chunk now retracts the `Inferred` edges the Graph stage wrote for it (inside a new pipeline retraction scope that `MJGraphEdgeEntityServer` honours for `Inferred` edges only), and deletes a synthesized concept left with no source unless it is `Approved` in a Canon graph, has children or carries a `Declared` edge.
  - **Provenance.** `MJ: Graph Concepts` gains `Origin` (`Declared` | `Inferred`; existing concepts with `SourcedFrom` edges are backfilled `Inferred`). The Graph stage marks what it creates `Inferred`, and the provenance policy hides an `Inferred` concept with no source left instead of treating it as authored. A concept whose sources the viewer can read only in part is redacted.
  - New deterministic integration test IT185 (`docs-semantic-graph`) proves the path against a live database, including that a document's items and chunks are visible exactly when `ArtifactPermissionEngine` lets the viewer read the document.

- d7a630c: Semantic graph authority tiers are now fully metadata-driven, and the graph engine accepts pluggable access policies (minor: adds three `MJ: Graph Types` columns).
  - `MJ: Graph Types` gains `DefaultAuthorityTierID`, `DefaultConceptTaxonomyMode` and `DefaultGroundingMode`. The Graph stage reads the target graph's real type and fills in what a content source leaves unset from it; `IsCanon` comes from the graph type, never from a configured type name. Seeded types keep their previous behaviour, and Network graphs now default to `Constrained` as documented.
  - Authority tier precedence comes only from `MJ: Graph Authority Tiers` rows: `AuthorityTierPrecedence` is removed and `GetAuthorityTierRank` requires the tier rows. A source may name its tier by ID (`AuthorityTierID`) or name; a name that matches no active tier fails the stage. A source with no tier is unranked instead of silently `Reference`. The `IContentSourceGraphOverlayConfig` keys `Enabled`, `DefaultAuthorityTier` and `DefaultAuthorityTierID` are honoured.
  - `GraphEngine` runs `BaseGraphNodeAccessPolicy` (per entity, `Extend` or `Replace`) and `BaseGraphEdgeAccessPolicy` (per edge type) registrations. Policies only narrow, run once per entity per viewer, and fail closed when they throw or cannot be created.
  - Built-in provenance policies: a content item, its chunks and the concepts synthesized from them are visible only to someone who can read the source record. An `Approved` concept in a Canon graph stays visible to anyone who can read concepts.
  - Edge type names are compared ignoring case and whitespace when filtering edges and when finding an edge access policy, matching how the content pipeline resolves them on write, so an edge cannot skip its policy because its name is spaced differently. Providers that name no edge type fall back to `RelatedTo`, the seeded type. `IsCanonGraph` decides from the graph type's `IsCanon` flag only, no longer from a graph named "MJ Canon".
  - The seeded edge type `Broader Than` (inverse `Narrower Than`) is renamed `BroaderThan` (inverse `NarrowerThan`), so every seeded edge type name is CamelCase. The row keeps its ID, and the content pipeline now writes the CamelCase name.

- 3d5adab: Add WebVTT/SubRip caption cue parsing (`ParseCaptionCues`, `LooksLikeCaptionText`) and raw caption text fallback to `TranscriptSegmenter`, register `VTT` and `SRT` in `MJ: Content File Types` metadata, persist multimodal chunk fields (`StartMs`, `EndMs`, `StartOffset`, `EndOffset`, `PageNumber`, `SegmentTitle`, `Transcript`, `SegmenterKey`, `ParentChunkID`) through `SegmentStage`, `PipelineProcessor`, `WorkingRecordHydrator`, and `EmbedStage`, export `UploadTokenManager` from `@memberjunction/server`, and add `EnableInlineMedia` support to `@memberjunction/ng-markdown` to upgrade `/media/:fileId` video tags into HTML5 `<video>` players with WebVTT caption tracks and a lazy click-to-seek transcript drawer.

### Patch Changes

- 4fe5106: Gate `MJ: Graph Concepts` approval, deprecation, governed-field edits, and protected deletes behind the `Graph: Approve Edges` authorization, matching `MJ: Graph Edges`:
  - `MJGraphConceptEntityServer` requires `Graph: Approve Edges` when creating an `Approved` or `Deprecated` concept, transitioning into or out of `Approved` or `Deprecated`, modifying governed fields on an `Approved` or `Deprecated` concept, or deleting a concept that is not `Draft` or `Proposed`. Brand-new policy-approved concept creates from the Content Pipeline `Graph` stage are allowed inside `GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`, while edits to existing governed concepts remain refused.
  - `ResolverBase` forces `MustLoadTruthFromDatabase` on `mj: graph concepts` so stored `Status` and `Dirty` governed columns always evaluate against the database row.
  - `EntityGraphOverlayStore.UpsertConcept` preserves existing `Approved` and `Deprecated` concepts without overwriting them and scopes saves to `MJ: Graph Concepts` under `GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`.
  - `GraphViewComponent` (`CanApproveNodes`, default `false`) and `SemanticGraphExplorerComponent` hide and block the "Approve into Canon" action unless the caller holds `Graph: Approve Edges` (tested via `CanUserApproveGraph`).
  - Integration test bundle `graph-runtime` (`IT167`) extends `GR3` and adds `GR7` (mutation tier) to verify concept approval, edit, deprecation, delete, and Content Pipeline preservation end to end.

- 3c2a521: Replace name-resolved `[[Name]]` doc links with durable record-mention tokens (`ConversationUtility.CreateRecordLink`), `[[` autocomplete in the MJ Docs editor (searching readable artifacts as the current user), batched permission-aware link chip rendering (`ArtifactPermissionEngine.ResolvePermissionsBatch` + batched PK-only entity `RunViews`), and plain-label export.
- 18a02db: Add native multimodal content embedding support (`Contents?: ChatMessageContent[]`) to `AIEmbeddingRunner` via `BaseEmbeddings.EmbedContent` (with bounded concurrency, per-attempt abort propagation, output dimensions, catalog prefix handling, and prompt-run tracking), and add `HasMediaInput` / `ResolveEmbedContent` hooks to `EmbedStage` so video, image, and audio chunks can embed natively alongside text chunks in the same routed vector index.

  Note: `EmbeddingRunParams.Texts` is now optional (`Texts?: string[]`) to allow mutually exclusive `Texts` or `Contents` inputs; downstream TypeScript code reading `params.Texts` under strict null checks should guard with `params.Texts ?? []`.

- f7d0f48: Content pipeline: Segment chooses the cleaner by the item's detected file type. A `Cleaners` map in the configuration JSON, keyed by file type (`{ "html": "Html", "pdf": "MyPdfCleaner" }`), can sit on the run, the Content Source and the Content Type (or its source type's configuration). Until now one cleaner served every item of a source, so a source holding pages, PDFs and text files (an SFTP drop, a document library) cleaned them all the same way.

  Segment takes the first of: the run's entry for the file type, then the run's `CleanerKey`; the Content Source's entry for the file type; the Content Type's entry for the file type, then the Content Source Type's (the standard cleaner for that kind of file); the source's `CleanerKey`, now its default for a file type nothing maps or an item whose type was not detected; the content type's `CleanerKey` (now also read from its `Configuration`), then the source type's; and finally `Html` for markup, `PlainText` otherwise. A source overrides the standard cleaner for one file type by naming it in its own map. A cleaner key that is not registered is skipped with one warning and the next choice applies; when none applies, markup is cleaned as HTML (it used to fall to `PlainText`).

  File types match case-insensitively and with or without a leading dot, and an item loaded from the database (whose file type is its Content File Type's name, `HTML`, or for a custom type perhaps `Word Document`) is matched by the same key as one Extract just detected (`html`, `docx`). Nothing changes for a configuration without a `Cleaners` map: the plain keys keep their order (run, source, content type).

  Integration coverage: `content-pipeline.CP23` runs one source's HTML, text and Markdown items through the real Discover, Extract and Segment stages and checks each is cleaned by the cleaner the order above chooses, with the file type read back from the database.

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [18a02db]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/aiengine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/content-pipeline-base@6.3.0-edge.2
  - @memberjunction/ai-prompts@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ai-segmentation@6.3.0-edge.2
  - @memberjunction/record-set-processor@6.3.0-edge.2
  - @memberjunction/record-set-processor-base@6.3.0-edge.2
  - @memberjunction/tag-engine@6.3.0-edge.2
  - @memberjunction/ai-vectors@6.3.0-edge.2
  - @memberjunction/content-autotagging@6.3.0-edge.2
  - @memberjunction/credentials@6.3.0-edge.2
  - @memberjunction/storage@6.3.0-edge.2
  - @memberjunction/ai-vectordb@6.3.0-edge.2
  - @memberjunction/document-parsing@6.3.0-edge.2
  - @memberjunction/network-utils@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 8c2b0d0: Content pipeline: a driver can fetch a page of its own locators in one session. A driver may implement `FetchBatch({ URLs, ... })`, returning one result per locator (its bytes, or the error its fetch ended in). Stages gain an optional bulk step, `Prepare(records, context)`, that the processor runs over a page before any record runs (only for the run's first stage); Extract uses it to call `FetchBatch` once per source in the page, and each item then reads what came back for it. An item the batch did not return is fetched alone; one whose batch fetch failed fails (a permanent 4xx) or retries (anything else) alone, as a single fetch would; a `Prepare` that fails is logged and every record runs as before. The processor now pages a run whose first stage has a `Prepare` even when its last stage has no `Finalize`, finishing each record exactly as a single-record run does.
- 8c2b0d0: Content pipeline: the website crawler's Discover gains sitemap seeding, walks in parts and page rendering, and Extract can read pages through a renderer.

  `AutotagWebsite.Discover` now runs `WebsiteCrawl`: breadth-first over in-scope links (same root URL, pattern, `MaxDepth` and sibling-path rules as before), with its frontier and the URLs it has seen kept in a compact resume token, so a crawl past its deadline carries on in its next walk (each part reads at least one page, so a walk always moves on). New `Configuration.Website` settings: `UseSitemaps` (seed from the sitemaps robots.txt names, else /sitemap.xml, following sitemap indexes; a page whose `lastmod` is older than the walk's `Since` is not reported but its links are followed), `SitemapURLs`, `CrawlDelayMs` (default 1000), `MaxPages` and `RenderTimeoutMs`. The legacy `Autotag` crawl is unchanged.

  Page rendering: `BasePageRenderer` (content-pipeline-base) is a registered way of loading a page as a browser builds it, chosen per source with `Configuration.PageRenderer`. The pipeline ships `Headless` (`HeadlessPageRenderer`), which loads pages in a headless Chromium through Playwright, an optional peer dependency imported only when a page is rendered; one browser is shared and closed after a minute idle. Every request a rendered page makes is refused when it resolves to a private or reserved address (MJ's SSRF guard), checked at every redirect hop (Playwright's route sees only a redirect's first request, so the renderer fetches each request without following redirects: the page's own redirects are checked and followed one navigation at a time, and those of what it loads are followed hop by hop in the route). The page may open no WebSocket. The source's session headers go only to the session's own origins, hop by hop. The crawler reads pages through the source's renderer, and Extract fetches a web page through it when the source names one and its driver has no `Fetch` of its own; a page the renderer reports as an error status fails as an HTTP fetch would. Login works as before, through the Access layer.

- 7ffe806: Content pipeline: a changed decorator re-segments the item. Segment copies an item's `Decorator` onto every chunk and Embed embeds it in front of the chunk's text, but the committer treated a new decorator like any other metadata and only promoted the item to `MetadataOnly`, which refreshes vector metadata and leaves the old decorator in every chunk and vector. A commit that changes an item's `Decorator` (Extract, or Discover finding an existing item again) now sets `SegmentationStatus` and `EmbeddingStatus` back to `Pending`: Segment cuts new chunks that carry the new decorator, the old ones are retired for the Delete stage, and Embed embeds the new ones. Extraction, tagging and the content `Checksum` are untouched, and other metadata changes still refresh only the vector metadata. A chunk whose own decorator changes is embedded again in full.
- 4ffdf7c: Content pipeline: a Content Item's `EmbeddingStatus` now follows its chunks. Embed runs over chunks, so until now an item stayed at the `Pending` that Extract set, even after every chunk was embedded, and anything that read the item to ask "is this document embedded?" got the wrong answer. After each Embed page the pipeline reads the live chunks of the items that page touched and, once none has embedding work left, sets the item: `Failed` if any chunk failed, `Skipped` if every chunk was skipped, `Complete` (with `LastEmbeddedAt`) otherwise. An item Segment is due to cut again, or one being deleted, is left alone. When Segment ends an item without chunks (it failed, or there was nothing to cut) the item's `EmbeddingStatus` takes the same value in that commit. A new `SettleItemEmbedding` stage and the `Content Pipeline — Settle Item Embedding` Record Process settle an item an Embed page missed (a process stopped between committing the chunks and settling the item). `RollUpItemEmbedding` and `ItemEmbeddingRollup` are exported. Because items now reach `Complete`, a metadata change marks the item `MetadataOnly` along with its chunks, and the rollup returns it to `Complete` once they are refreshed.
- 7b84db6: Content pipeline: Content Items can be a product's IS-A extension of `MJ: Content Items`. The pipeline always created, loaded and saved items as `MJ: Content Items`, so an item it created had no extension row, stages could not read the extension's fields, a driver's `Columns` naming one was refused, and vectors could not carry one. A source's items are now the entity named by its `Configuration.ItemEntity`, else its Content Source Type's, else its Content Type's, else `ContentPipeline.ItemEntity` on the default AI Configuration (beside `ContentPipeline.DefaultVectorIndexID`), else plain `MJ: Content Items` (`ItemEntityResolver`). The hydrator reads items as that entity (using the extension row MJ's IS-A discovery already links when it loads the core row); the committer creates new items as it, so their save writes the extension row too, and gives an existing item that lacks one its row (`AttachToParent`) before committing to it; `Columns` are checked against the extension's fields, with the framework-owned columns still refused; Embed loads items as their entity, so `VectorMetadata` can name extension fields (a `FieldStrategy` of `all` or `exclude` now includes them). A name that is not an entity, or not an extension of `MJ: Content Items`, fails the item rather than creating it without its extension row. `ItemEntity` is added to the typed Configuration of Content Sources, Content Source Types and Content Types. No schema change.
- 8c2b0d0: Content pipeline: a `Manifest` extractor expands a CSV or TSV that lists documents into child items, the way an archive expands into its members. Each row becomes a Content Item with `ParentID` set to the manifest, so a Sync leaves the rows alone unless the manifest is removed and a re-extraction retires rows no longer listed. A row with text is complete as listed; a row with only a link becomes an item at that link (relative links resolve against the manifest's address), which its own Extract fetches through the source's fetch and Access path. Which columns hold the link, text, title, date, decorator and a stable row key is configuration (`ExtractorOptions.Manifest`), and further columns map to item columns through `Columns`, including an IS-A extension's fields. A CSV is never a manifest by default: the extractor runs only when the extractor order selects it, and it refuses a manifest with no link or text column, a configured column the header lacks, an unreadable date, or more rows than `MaxArchiveMembers` (and, like an archive, reading with no limit configured). Supporting changes in the extractor contract: `ExtractRequest.Options` carries an extractor's `ExtractorOptions[<key>]`, layered from the source type's Configuration, the source's settings and Configuration, and the run's Options; a `ContentBlock` can carry its own `URL` and well-known `Fields` (a field's `Date` replaces the inherited one); `ExtractResult.IsContainer` keeps a one-block result a container; and the confidence scale gains `DiscoveredDecorator`.
- 8c2b0d0: Content pipeline: a Discover walk can run in parts, and a driver can report removals.

  Walks in parts. A source too large to walk in one run had to finish in one go or start over every time. A driver's `Discover` may now end early by returning `{ ResumeToken }` (an `async *` generator's `return`), typically when the walk passes `DiscoverRequest.Deadline` (set from the new `Options.Tuning.DiscoverWalkBudgetMs`). The Discover stage keeps the token on the source in the new `ContentSource.DiscoverState` column (JSON, typed `IContentSourceDiscoverState`: `ResumeToken`, `WalkStartedAt`, `Mode`, `ItemsFound`) and hands it back as `DiscoverRequest.ResumeToken` on the next walk, which keeps the first part's `Since`. Until the walk finishes the source stays due (`ForceDiscovery` stays set, `LastDiscoveredAt` / `LastSyncedAt` do not move); the part that finishes stamps the first part's start and clears the state. The token is saved only when every item the part found commits: a part whose items could not be saved keeps the old token, so the next run walks that part again (and reports its removals again) instead of resuming past items that were never saved. A walk resumes only in the mode it started in. A Sync that runs in parts marks nothing for deletion by absence, since no single run saw the whole source.

  Removals. A driver can yield `{ URL, Removed: true }` for a locator it knows is gone; once the walk's items have committed, the source's top-level item at that URL is marked `DeleteStatus = 'Pending'` for the Delete stage, without waiting for a Sync. Child items go with their parent, as with Sync.

  Migration `V202611170732__v6.3.x__ContentPipeline_Discover_State` adds the column with its regenerated view, procedures, GraphQL type and form field.

- c5a5197: Content pipeline: a Retry outcome now waits and tries again instead of failing. Until now every outcome but Complete and Skipped was committed as the stage's `Failed` status, which no stage selects again, so a record a stage asked to retry (a rate limit, a timeout, a stage out of its time budget) stayed failed for good. A Retry now leaves the status ready and sets a wait on the record: Content Items and Content Item Chunks gain `RetryCount` and `RetryAfter`, the wait doubles with each Retry in a row (`Options.Tuning.RetryBackoffBaseMs`, default one minute; `RetryBackoffMaxMs`, default one hour), and every pipeline Record Process's `ScopeFilter` skips the record until `RetryAfter` has passed. A Delete that cannot finish, which already stayed `Pending`, now waits the same way instead of being selected by every run.

  Record Set Processing: a run can be stopped from the calling code. `RecordProcessExecutor.Run`/`RunByID` and `RecordSetProcessor.Process` take an optional `Signal` (an `AbortSignal`): the run starts no record after it fires and ends `Paused` without moving its resume cursor past the page it was on. Processors receive it as `RecordProcessorContext.Signal`, and the content pipeline hands it to each stage's `context.Signal` (with the stage budget), so a stage in flight can stop too; a record the run was stopped on is not committed, and stays ready.

- 041b645: Content pipeline: Segment cleans an item's text before splitting it, and Extract stores HTML as it was served. The content cleaners in `@memberjunction/ai-segmentation` (`Html`, `PlainText`, and any registered `BaseContentCleaner`) and the `CleanerKey` columns on Content Sources and Content Types existed, but no stage used them, and the Html extractor stripped every tag before storing the page, so navigation, footers and banners reached the chunks and no selector could remove them. The Html extractor now stores the page's markup as the item's `Text` (a page with no readable text still yields nothing), and Segment resolves a cleaner (the run's `CleanerKey`, then the Content Source's `CleanerKey` or Configuration, then the Content Type's, then `Html` for an item the Html extractor read and `PlainText` otherwise), cleans with the layered `CleaningOptions` (content type, then source, then run), and splits the result. A wrong cleaner or selector is fixed by running Segment again, without fetching the page again. A page that cleaning leaves empty is Skipped. The item's `Text` keeps what Extract stored; the cleaner that ran is recorded on the run's detail (`Segment.cleanerKey`).

  Upgrade note: an HTML item extracted again after this change stores markup instead of text, so its content checksum changes once and the item is re-segmented and re-embedded. Readers of an HTML item's `Text` outside Segment (Tag, and any application that shows or searches the item's full text) now see the page's markup.

### Patch Changes

- 45d6c34: Require `ExtractionStatus === 'Complete'` in `ContentUploadIngestor` before advancing items to `Segment` and `Tag` during `RunNow` uploads so deferred archive members stay `Pending`, and log load or save failures instead of throwing in `markItemsFailed`.
- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [b076358]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [8c2b0d0]
- Updated dependencies [8c2b0d0]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [c75494d]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [0fcfce3]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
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
- Updated dependencies [31c2439]
- Updated dependencies [687393c]
  - @memberjunction/storage@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/ai-prompts@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/tag-engine@6.3.0-edge.1
  - @memberjunction/content-pipeline-base@6.3.0-edge.1
  - @memberjunction/content-autotagging@6.3.0-edge.1
  - @memberjunction/record-set-processor-base@6.3.0-edge.1
  - @memberjunction/record-set-processor@6.3.0-edge.1
  - @memberjunction/credentials@6.3.0-edge.1
  - @memberjunction/aiengine@6.3.0-edge.1
  - @memberjunction/document-parsing@6.3.0-edge.1
  - @memberjunction/ai-segmentation@6.3.0-edge.1
  - @memberjunction/ai-vectors@6.3.0-edge.1
  - @memberjunction/ai-vectordb@6.3.0-edge.1
  - @memberjunction/network-utils@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 63636e0: Semantic graph runtime review fixes: every graph node is checked as the caller and every audience reader at the hop it is reached (row-level security applies; no Owner bypass), query permission uses `UserCanRun().canRun`, edge approval requires `Graph: Approve Edges` and fails closed, unknown or inactive graphs return nothing, `GraphEngine` loads lazily and caches stored edges for Preload graphs only, per-step reads are bounded and ordered, and the graph search lane ranks by hop-attenuated RRF. Ships the "MJ Canon" graph and its metadata providers, the `Graph: Approve Edges` authorization, the `Semantic Graph` search provider and the `Get Graph Context` action metadata, and registers the graph expansion service at MJAPI startup. The Content Pipeline Graph stage keeps auto-approving the Inferred edges its content source's GraphOverlay policy approves, through a server operation scope API callers cannot enter; every other edge that starts Approved, of any origin, requires `Graph: Approve Edges`. Graph seeds pass the same caller-and-audience check as expanded nodes; only Approved concepts seed or appear unless proposed content is asked for; node labels, edge text and concept matches use only fields every principal may read; editing, demoting or deleting an Approved edge needs the authorization and the review stamp is server-written; Preload graph edges load lazily and reload per graph.

### Patch Changes

- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [3c4de2b]
- Updated dependencies [5850233]
- Updated dependencies [0ebebfe]
- Updated dependencies [16ac431]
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
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/storage@6.3.0-edge.0
  - @memberjunction/ai-vectors@6.3.0-edge.0
  - @memberjunction/aiengine@6.3.0-edge.0
  - @memberjunction/credentials@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/record-set-processor@6.3.0-edge.0
  - @memberjunction/tag-engine@6.3.0-edge.0
  - @memberjunction/ai-prompts@6.3.0-edge.0
  - @memberjunction/ai-segmentation@6.3.0-edge.0
  - @memberjunction/ai-vectordb@6.3.0-edge.0
  - @memberjunction/content-autotagging@6.3.0-edge.0
  - @memberjunction/content-pipeline-base@6.3.0-edge.0
  - @memberjunction/record-set-processor-base@6.3.0-edge.0
  - @memberjunction/document-parsing@6.3.0-edge.0
  - @memberjunction/network-utils@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

- c8c48e1: Add an `Upload` content source type for content an application pushes instead of the pipeline discovering it. `ContentUploadIngestor.Ingest` takes a stored `MJ: Files` row (plus an optional origin record, linked through `MJ: Entity Record Documents` using `CompositeKey.ToCompactURLSegment()` so search's origin check applies) and creates the Content Item with `URL = upload://<FileID>` and `CallerTitle` confidence on `Name`, then can run Extract, Segment, Tag, and Embed in order for that item; `Remove` detaches `FileID` on the root `upload://<FileID>` row and marks the item, its descendants, and their chunks for deletion. Discover and Sync skip push-only sources instead of failing, so uploaded items are never treated as orphans. Delete treats a stored file as the caller's if and only if the item's locator is `upload://<FileID>` (push-only sources get no special case and there is no "keep when unsure" path; items moved onto an Upload source must be re-ingested through `ContentUploadIngestor` so they receive the `upload://` locator, otherwise their file is treated as a pipeline copy). Embed skips a read-only vector index instead of retrying.
- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

### Patch Changes

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [0d81c53]
- Updated dependencies [ddcd666]
- Updated dependencies [622f166]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [eaa9455]
- Updated dependencies [ff00d60]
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
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [52b9fd5]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [92ecdf9]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [8fd1c46]
- Updated dependencies [5da3ad2]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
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
- Updated dependencies [953086f]
- Updated dependencies [e8e6cd6]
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
- Updated dependencies [f3c6161]
- Updated dependencies [01fafc6]
- Updated dependencies [9b8a84e]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [64b6fa5]
- Updated dependencies [d86bcbc]
- Updated dependencies [42d701e]
- Updated dependencies [1419678]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [a65dfb8]
- Updated dependencies [7110019]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [1d38a22]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [432fe69]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [9d4a28a]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [cd39c95]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [861cbf0]
- Updated dependencies [9096523]
- Updated dependencies [6fd16d2]
- Updated dependencies [63e6af4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [dd34a5c]
- Updated dependencies [5fed75a]
- Updated dependencies [e51ce8a]
- Updated dependencies [4c0eaec]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [0a75bb2]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [6d5c6ad]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [7e72c86]
- Updated dependencies [e9ab27b]
- Updated dependencies [a17a228]
- Updated dependencies [21175fa]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [373b180]
- Updated dependencies [aee2d53]
- Updated dependencies [8420f36]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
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
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [1d29837]
- Updated dependencies [14e2a3a]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [57096ab]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [0cc6b08]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [fd7479e]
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
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-prompts@6.2.0
  - @memberjunction/aiengine@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/tag-engine@6.2.0
  - @memberjunction/content-autotagging@6.2.0
  - @memberjunction/storage@6.2.0
  - @memberjunction/credentials@6.2.0
  - @memberjunction/record-set-processor@6.2.0
  - @memberjunction/content-pipeline-base@6.2.0
  - @memberjunction/document-parsing@6.2.0
  - @memberjunction/record-set-processor-base@6.2.0
  - @memberjunction/ai-vectordb@6.2.0
  - @memberjunction/network-utils@6.2.0
  - @memberjunction/ai-vectors@6.2.0
  - @memberjunction/ai-segmentation@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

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
- Updated dependencies [63e6af4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/aiengine@6.2.0-edge.8
  - @memberjunction/tag-engine@6.2.0-edge.8
  - @memberjunction/storage@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/document-parsing@6.2.0-edge.8
  - @memberjunction/content-autotagging@6.2.0-edge.8
  - @memberjunction/ai-prompts@6.2.0-edge.8
  - @memberjunction/content-pipeline-base@6.2.0-edge.8
  - @memberjunction/ai-segmentation@6.2.0-edge.8
  - @memberjunction/ai-vectors@6.2.0-edge.8
  - @memberjunction/ai-vectordb@6.2.0-edge.8
  - @memberjunction/credentials@6.2.0-edge.8
  - @memberjunction/record-set-processor-base@6.2.0-edge.8
  - @memberjunction/record-set-processor@6.2.0-edge.8
  - @memberjunction/network-utils@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- c8c48e1: Add an `Upload` content source type for content an application pushes instead of the pipeline discovering it. `ContentUploadIngestor.Ingest` takes a stored `MJ: Files` row (plus an optional origin record, linked through `MJ: Entity Record Documents` using `CompositeKey.ToCompactURLSegment()` so search's origin check applies) and creates the Content Item with `URL = upload://<FileID>` and `CallerTitle` confidence on `Name`, then can run Extract, Segment, Tag, and Embed in order for that item; `Remove` detaches `FileID` on the root `upload://<FileID>` row and marks the item, its descendants, and their chunks for deletion. Discover and Sync skip push-only sources instead of failing, so uploaded items are never treated as orphans. Delete treats a stored file as the caller's if and only if the item's locator is `upload://<FileID>` (push-only sources get no special case and there is no "keep when unsure" path; items moved onto an Upload source must be re-ingested through `ContentUploadIngestor` so they receive the `upload://` locator, otherwise their file is treated as a pipeline copy). Embed skips a read-only vector index instead of retrying.

### Patch Changes

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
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
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/aiengine@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/content-pipeline-base@6.2.0-edge.7
  - @memberjunction/content-autotagging@6.2.0-edge.7
  - @memberjunction/ai-prompts@6.2.0-edge.7
  - @memberjunction/tag-engine@6.2.0-edge.7
  - @memberjunction/record-set-processor@6.2.0-edge.7
  - @memberjunction/record-set-processor-base@6.2.0-edge.7
  - @memberjunction/ai-segmentation@6.2.0-edge.7
  - @memberjunction/ai-vectors@6.2.0-edge.7
  - @memberjunction/ai-vectordb@6.2.0-edge.7
  - @memberjunction/credentials@6.2.0-edge.7
  - @memberjunction/storage@6.2.0-edge.7
  - @memberjunction/document-parsing@6.2.0-edge.7
  - @memberjunction/network-utils@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

### Patch Changes

- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [cc41d33]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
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
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/aiengine@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/credentials@6.2.0-edge.6
  - @memberjunction/content-pipeline-base@6.2.0-edge.6
  - @memberjunction/document-parsing@6.2.0-edge.6
  - @memberjunction/record-set-processor-base@6.2.0-edge.6
  - @memberjunction/record-set-processor@6.2.0-edge.6
  - @memberjunction/content-autotagging@6.2.0-edge.6
  - @memberjunction/ai-vectordb@6.2.0-edge.6
  - @memberjunction/network-utils@6.2.0-edge.6
  - @memberjunction/tag-engine@6.2.0-edge.6
  - @memberjunction/ai-prompts@6.2.0-edge.6
  - @memberjunction/storage@6.2.0-edge.6
  - @memberjunction/ai-segmentation@6.2.0-edge.6
  - @memberjunction/ai-vectors@6.2.0-edge.6
