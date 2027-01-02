# @memberjunction/predictive-studio-sidecar

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/predictive-studio-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- fa1e499: Add pure-TypeScript `@memberjunction/financial-math` (exact `Decimal.js` money/amortization primitives, Excel-compatible TVM & statistical functions, DCF valuation, and deterministic Cholesky-correlated Monte Carlo + tornado sensitivity), wire all 36 financial & statistical functions (plus 12 legacy Excel aliases) into `SpreadsheetEngine`, and expose SciPy-backed `POST /quant/optimize` (LP/MILP via HiGHS) and `POST /quant/sobol` (Sobol QMC) endpoints and typed client methods in `@memberjunction/predictive-studio-sidecar` with zero added Python dependencies.
- 06ac398: Predictive Studio adds `quantile_lgbm`, `quantile_linear`, `damped_holt_winters_ets`, and `fourier_ridge_ar1` as sidecar/core/engine-level drivers, matching the existing series drivers `ar1_const`, `trend_season_ols`, and `trend_season_ar1`. This patch leaves the database catalog rows in `MJ: ML Algorithms` unchanged.

  Quantile regression supports conformal calibration, pinball loss, CRPS and a P10–P90 coverage check that accounts for holdout size. The dashboard shows quantile levels and preserves them when editing a unit. Seasonal forecasts support conformal intervals by horizon. The sidecar can also find the smallest joint driver shock that breaches a weekly cash floor.

  `ArtifactEmbedFrameComponent` now forwards `QueryParameters` as `ComponentProps` (`{ Parameters, Input }`) when mounting `<mj-react-component>` for `InteractiveComponent` live blocks in MJ Docs and MJ Slides, and `utilities.ops.Execute` routes server-registered remote operations via `IRemoteOperationProvider.RouteOperation` when no local `BaseRemotableOperation` is registered in the browser bundle.

- Updated dependencies [06ac398]
  - @memberjunction/predictive-studio-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- 5c6de41: Security: the Predictive Studio sidecar now installs `lightgbm` 4.6.0 instead of 4.3.0, which fixes CVE-2024-43598.
  - @memberjunction/predictive-studio-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- eed908a: Predictive Studio PR 5: the agent as a drafter, and Feature Pipelines as a Predictive Studio input.
- 4ba07bc: Predictive Studio ship-readiness (PR 6): the plan card can be approved in Chat (the approve answer is matched to the card it answers, guarded so only the person's own save can approve, claimed once, and resumed without a second run); readiness checks for storage and the ML sidecar with setup guidance; the landing page lists trained models that are not yet published; the approval card renders every hashed plan slice; orchestrator time caps; guard-removal tests; the agent eval suite with its oracles and pass^k verdict; Model Development Agent prompt and metadata fixes; documentation of setup and known issues.

### Patch Changes

- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
  - @memberjunction/predictive-studio-core@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.3.0-edge.3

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

- Updated dependencies [9471265]
  - @memberjunction/predictive-studio-core@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [2b4969f]
  - @memberjunction/predictive-studio-core@6.3.0-edge.1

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

- Updated dependencies [6fd9fb7]
  - @memberjunction/predictive-studio-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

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

- Updated dependencies [80905a1]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ff73341]
  - @memberjunction/predictive-studio-core@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- ff73341: Add the Predictive Studio planted-truth test suite (`packages/AI/PredictiveStudio/TruthSuite`: the datasets and the harness that loads and scores them) and Phase-0 containment safeguards. The containment gates are MJ Tests run with `mj test suite "Predictive Studio Gates — Containment"`. Containment fixes: uncapped default row reads for training and filter-scoped scoring, lifecycle status gates and dry-run isolation for model scoring, typed refusal codes the gates assert on, a feature-importance kind that decides which model drivers may be shown, polarity-aware risk bands and non-causal driver copy across UI and prompt templates, seeded, reproducible training (a fixed random state; the truth-suite sidecar also pins one thread for its determinism gate) and honest out-of-sample validation metrics (`kfold`/`holdout`), refusal of no-effect `AsOfStrategy` configurations, withholding of non-origin-split time-series forecasts, majority-class baseline enforcement on imbalanced classifiers, disabling the Run Experiment Session action, and keeping the maintenance job disabled, since nothing runs either yet.

  Note: Pre-existing models trained with locked holdout explicitly disabled (`LockedHoldoutFraction = 0`) or graded on accuracy alone (without `AUC` or a recorded `BaselineAccuracy`) will display as unmeasured until retrained. Existing models' global driver lists stay hidden until retrained, because a model with no stored feature-importance kind has its drivers hidden.

### Patch Changes

- Updated dependencies [ff73341]
  - @memberjunction/predictive-studio-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.2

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

- Updated dependencies [80905a1]
  - @memberjunction/predictive-studio-core@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
  - @memberjunction/predictive-studio-core@6.2.0-edge.0

## 6.1.0

### Patch Changes

- aba12ff: Predictive Studio sidecar: model artifacts are deserialized through a restricted unpickler.

  joblib is pickle underneath, and pickle resolves and calls importable callables while loading, so a crafted artifact submitted to `/predict` (or written to wherever artifacts are stored) could execute code in the sidecar process (CWE-502, CodeQL py/unsafe-deserialization). The loader now resolves only an exact list of the globals the sidecar's own estimators need (scikit-learn, NumPy, XGBoost and LightGBM classes plus a few reconstructors; nothing that takes a path, URL or code string), routes the element pickle of object-dtype arrays through the same restricted loader (joblib's array wrapper otherwise used a bare `pickle.load` that bypassed the guard), and reports every refusal or malformed payload as a client error (400) instead of a 500. Existing stored artifacts, including compressed ones, load unchanged.
  - @memberjunction/predictive-studio-core@6.1.0

## 6.1.0-edge.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- aba12ff: Predictive Studio sidecar: model artifacts are deserialized through a restricted unpickler.

  joblib is pickle underneath, and pickle resolves and calls importable callables while loading, so a crafted artifact submitted to `/predict` (or written to wherever artifacts are stored) could execute code in the sidecar process (CWE-502, CodeQL py/unsafe-deserialization). The loader now resolves only an exact list of the globals the sidecar's own estimators need (scikit-learn, NumPy, XGBoost and LightGBM classes plus a few reconstructors; nothing that takes a path, URL or code string), routes the element pickle of object-dtype arrays through the same restricted loader (joblib's array wrapper otherwise used a bare `pickle.load` that bypassed the guard), and reports every refusal or malformed payload as a client error (400) instead of a 500. Existing stored artifacts, including compressed ones, load unchanged.
  - @memberjunction/predictive-studio-core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/predictive-studio-core@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [dd04a24]
  - @memberjunction/predictive-studio-core@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [b52ffa8]
  - @memberjunction/predictive-studio-core@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.48.0

## 5.47.0

### Minor Changes

- 46a06ac: Predictive Studio phase 2: per-record prediction contributions, as-of scoring fix, Studio UX overhaul.
  - **Per-record prediction contributions (P1-5)**: sidecar `/predict` returns the signed top feature drivers behind each row's prediction for linear models (`coef_ · transformed value` — exact and cheap; tree/ensemble models return none and callers fall back to global feature importance). Typed end-to-end via the new `PredictionContribution` in the shared sidecar contract.
  - **Fix — as-of column now covered by the anti-skew hydration guard**: `AsOfStrategy` `column` mode reads its cutoff date off each record, but the required-columns set only tracked feature columns + target, so a scoring scope's narrow projection that dropped the date column failed every record at `resolveAsOfDate` (live repro: 0/6747, circuit breaker). The as-of column is now hydrated and hard-asserted exactly like a feature column; two regression tests added.
  - **Studio UX**: purged all `//` comments from PS SCSS (this package embeds raw SCSS, so `//` comments reach the browser as invalid CSS and silently eat the next rule — root cause of the pipeline-pill layout breakage); Training Pipelines and Model Registry columns now scroll independently via fill-mode content hosts; Models door gains the missing `[Flex]` page body; hero card flattened to standard surface tokens; Predictions door gains business-predictions/at-risk view-models, agent context, and copilot view-models.
  - **Docs**: `plans/predictive-studio-guardrails.md` records 8 field-tested guardrail gaps (G1–G8) with proposed fixes; G8 (the as-of hydration gap) ships fixed here.

### Patch Changes

- Updated dependencies [46a06ac]
  - @memberjunction/predictive-studio-core@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/predictive-studio-core@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [18b5bf0]
  - @memberjunction/predictive-studio-core@5.44.0
