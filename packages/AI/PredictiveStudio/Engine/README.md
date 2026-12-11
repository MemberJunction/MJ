# @memberjunction/predictive-studio

> The **server-side engine** of **MemberJunction Predictive Studio** — assemble features, train models, score records, run experiment searches, keep models honest over time, and expose all of it through Actions + Remote Operations.

**What** — the engine that turns a client's own data into a trained, scored predictive model. Its core is four service classes — `FeatureAssemblyExecutor`, `TrainingEngine`, `MLModelInferenceProcessor`, `ExperimentOrchestrator` — surrounded by feature-pipeline discovery, outcome monitoring, and two thin invocation surfaces (Actions and Remote Operations) so agents, UI, and workflows can drive it.

**Why** — predictive modeling needs feature assembly, anti-skew correctness, honest validation, batch scoring, and a budgeted search. Each of those already has a home in MJ's substrate; this engine **composes onto** them (Record Set Processing, entities/`RunView`, Remote Operations, Agents, vectors) plus the Python ML sidecar — rather than re-implementing batching, audit, or inference. The cardinal correctness rule: **one feature-assembly code path per generation of model, used identically for training and scoring**, so there is no train/serve skew by construction.

**How it fits** — in the four-layer architecture (data → feature → model → inference) this package owns the **feature, model, and inference** layers in TypeScript, sitting above the [type contracts](../Core/README.md) and the [`MLSidecar` client](../Sidecar/README.md), and is consumed by the Studio dashboard, the **Model Development Agent**, and any agent/workflow via its Actions + Remote Operations. See [How it fits the whole](#how-it-fits-the-whole).

For the full architecture, read the **[Predictive Studio Guide](../../../../guides/PREDICTIVE_STUDIO_GUIDE.md)** (§4–§12 cover this package); for the design record, [`plans/predictive-studio.md`](../../../../plans/predictive-studio.md).

## Install

```bash
pnpm add @memberjunction/predictive-studio
```

Depends on `@memberjunction/predictive-studio-core` (type contracts), `@memberjunction/predictive-studio-sidecar` (the `MLSidecar` client), `@memberjunction/record-set-processor-base` (the scoring work-type seam), and the MJ core/global/core-entities packages.

## The four core engines

| Component | Where | What it does |
|---|---|---|
| **`FeatureAssemblyExecutor`** | `src/feature-assembly/feature-assembly-executor.ts` | `(record set, frozen FeatureSteps) → raw matrix + preprocessing recipe`. The score-time assembly path (`'on-demand'`) of models trained before Prediction Units; training and the scoring of models trained under a Prediction Unit use `AsOfFeatureAssembler` (`src/feature-assembly/as-of/`), which reads every feature as of each unit row's decision date. It refuses `windowed-aggregate` and `series` steps, which need a Prediction Unit pipeline. Splits the graph into data-assembly steps (built as raw columns in TS) vs. preprocessing steps (emitted as a `PreprocessingOp[]` recipe for the sidecar to fit/apply). Enforces the **as-of** point-in-time cutoff (`as-of.ts`) and the **leakage** deny-list (`leakage-guard.ts`). |
| **`TrainingEngine`** | `src/training/training-engine.ts` | `trainModel(input, deps)` — refuse a pipeline without a Prediction Unit (`unit-required`) → read the unit rows → assemble as of each decision date → freeze a Training Snapshot → train through the sidecar trainer (`/trainer`) under the bound Evaluation Protocol → decide the gate in TypeScript → store the shipped artifact and create an **immutable, versioned `MJ: ML Models`** row + the `MJ: ML Training Runs` row. Built on injectable seams (`IEntityFactory` / `IRecordLoader` / `ITrainerEvaluator` / `IArtifactStore`). |
| **`MLModelInferenceProcessor`** | `src/scoring/ml-model-inference-processor.ts` | A **Record Set Processing work type** (`@RegisterClass(MLModelInferenceProcessor, 'ML Model')`, alias `'MLModelInference'`) for batch + single-record scoring. Warm-loads the model once per run, assembles features transform-only (frozen — never re-fits), calls the sidecar `/predict`, returns an `MLInferenceResultPayload`. Ephemeral by default; the substrate's `WriteBackProcessor` applies an `OutputMapping` when present. An untrained, lost or not-Published model refuses the run in `Preflight` (or, with the opt-in `autoTrain`, the pipeline's Published model is served first: reused, a transiently refused attempt of the newest Draft, Validated or KeepBaseline model resumed, or trained single-flight and published through `AutomatedPublisher` (`src/scoring/auto-train.ts`) — never in a dry run, which reports `MODEL_NEEDS_TRAINING` instead). Registers *without* forking the substrate (`src/scoring/register.ts`). |
| **`ExperimentOrchestrator`** | `src/experiment/experiment-orchestrator.ts` | `runSession(plan, deps, options)` — deterministic execution of an *approved* `ModelingPlanSpec` in an in-process pool (production experiment sessions are switched off by `ExperimentSessions.Enabled` in `@memberjunction/predictive-studio-core`, and the Run Experiment Session action and Start Experiment Session operation refuse with `ExperimentSessionsUnavailableError`; see Guide §7): generate wave (`IWaveStrategist`) → train (bounded concurrency) → evaluate → leaderboard → prune → budget-gate → next wave. Wires the generic `MJ: Experiments` / `Experiment Sessions` / `Experiment Session Iterations` primitives. |

> The **`MLSidecar`** client (the self-managing Python sidecar) lives in its own package, [`@memberjunction/predictive-studio-sidecar`](../Sidecar/README.md) — import it directly from there; it is intentionally not re-exported here.

## The supporting modules

Beyond the four core engines, the package's `src/` is organized into focused folders, each its own barrel export:

| Folder | Exports | Role | Plan ref |
|---|---|---|---|
| `feature-assembly/` | `FeatureAssemblyExecutor` + `as-of` / `leakage-guard` / `vision-llm` / `data-access` seams | The single skew-free assembly path and its correctness primitives (point-in-time cutoff, deny-list, vision-LLM-as-feature) | §5 / §6 / §11 |
| `training/` | `TrainingEngine` + seams (`IEntityFactory` / `IRecordLoader` / `ITrainerEvaluator` / `IArtifactStore`) + `artifact-store`, `evaluation-protocol-store`, `trainer-request` / `trainer-result` | Train under the bound Prediction Unit and Evaluation Protocol → decide the gate → persist an immutable, versioned `MJ: ML Models` row with full lineage when the gate ships one | §3 / §4.3 |
| `prediction-unit/` | `PredictionUnitRowReader`, `UnitTargetValidator`, `RunViewPredictionUnitStore`, `DecisionDateAdvance` | Read a unit's rows (censored and label-known rows excluded and counted), validate its target, store unit versions, and advance a fixed decision date to the run's day | §4.3 / §5 |
| `snapshot/` | `TrainingSnapshotBuilder`, `HoldoutCarvers`, `ISnapshotFileStore`, `SnapshotHash`, `RunViewTrainingSnapshotStore` | Freeze the assembled rows into an immutable, hashed Training Snapshot (matrix, row manifest, provenance files) with the protocol's locked holdout carved out | §5 |
| `protocol/` | `ProtocolSearchGuard` | The checks that bind a protocol to a unit and a pipeline: the candidate budget, a time index under a time-respecting holdout, protocol-versus-unit fit | §5.1 |
| `migration/` | `PipelineMigration` | The dry-run-first migration of existing pipelines to version-1 units and protocols (run by the Migrate Pipelines Action) | §10.2 |
| `registry/` | `LifecycleGate` (`lifecycle-gate.ts`), `AutomatedPublisher` (`automated-publisher.ts`), `PublishNotifications` (`publish-notifications.ts`), `RecordNotificationLinks` (`record-notification-links.ts`), `PublishRecords`, the PreSave status and evidence guards | The only writer of a model's `Status`: Evaluate, Publish (the initiator checked first — `CanUpdate` on `MJ: ML Models`, no agent or system rollback, a human initiator is the context user) and Archive, each recorded; the one unattended publish path (`EvaluateAndPublish`: Evaluate as the attempt's first step, then Publish; every stop is recorded, a model-level Evaluate refusal as the attempt's `refusal` with `Purpose 'publish'` (D4-143), while a bare Evaluate records none); one `MJ: User Notifications` row per automatic outcome to the user behind the initiator (Process Run, agent run or scheduled job owner), de-duplicated per model or pipeline, kind and UTC day | §5.1 / §5.2 / §5.7 |
| `scoring/` | `MLModelInferenceProcessor`, `LoadMLModelInferenceProcessor`, the `'ML Model'` work-type `register`, `artifact-loader`, `scoring-binding` | Batch + single-record inference as a Record Set Processing **work type**, registered without forking the substrate | §10 |
| `experiment/` | `ExperimentOrchestrator` + `leaderboard` / `concurrency` / `wave-strategist` / `seams` | Deterministic, wave-based execution of an approved `ModelingPlanSpec` with leaderboard, pruning, and a budget gate | §8 / §9 |
| `feature-pipelines/` | `FeaturePipelineEngine` (a `BaseEngine` cache) + projection types | Discover/monitor Feature Pipelines (categorized `MJ: Record Processes` rows) — "what pipelines exist, what each writes to, when each last ran" | §5.4 / SP6 |
| `monitoring/` | `PredictiveStudioModelMonitoringJobDriver` (the one monitoring job per Published model), `PredictiveStudioRegistryCheckJobDriver` (the hourly registry check), `OutcomeJoin`, `PeriodEvaluation`, `ChallengerStep`, `RollbackStep`, their production seams | Outcome monitoring on realised labels (the period's primary score and tracked metrics with intervals, drift by procedure M through the sidecar, retrain triggers that start a challenger through `AutomatedPublisher`, the evidence-based rollback through the lifecycle gate, the live mirror's divergence, parity), one `MJ: ML Monitoring Results` row per period; registry findings remediated through the gate | §5.7 / C7 |
| `scheduling/` | `CreateScheduledModelScoring` (the Phase 2 north-star helper) | One call binds a model to write its prediction into a target column on a recurring cron (auto-creates the owned Scheduled Job) | §15 / PS2-6 |
| `actions/` | `PredictiveStudio{TrainModel,ScoreRecordSet,RunExperiment,PromoteModel,ScheduleModelScoring,MigratePipelines}Action` + `LoadPredictiveStudioActions` | **Invocation surface A** — thin MJ Actions over the engines (see below) | §12 |
| `operations/` | `PredictiveStudio{TrainModel,ScoreRecordSet,RunFeaturePipeline,StartExperimentSession,ControlExperimentSession,PromoteModel,CreateScoringProcess,RunModelMonitoring}ServerOperation` + `LoadPredictiveStudioOperations` | **Invocation surface B** — typed Remote Operations over the engines (see below) | §12 |

## Phase 2 reach — one scorer, many surfaces

Phase 2 extends the model's *reach* without new ML: the **same** scorer (`MLModelInferenceProcessor`) and the **same** entry point (`ScoreRecordSet`) plumbed into every MJ surface where a prediction is useful, each through a registry / ClassFactory seam so no base/types package depends on Predictive Studio. Full write-up: **[Predictive Studio Guide §15](../../../../guides/PREDICTIVE_STUDIO_GUIDE.md#15-phase-2--model-as-a-first-class-primitive-reach)**.

| Item | Module | What it adds |
|---|---|---|
| **PS2-1** scoring as a saved/scheduled Record Process | `scoring/startup-register.ts` (`PredictiveStudioScoringStartup`), `scoring/register.ts` (`registerMLScoringProcessor`) | Registers the `'ML Model'` work type into `RecordProcessorRegistry` at MJAPI boot so a saved `MJ: Record Processes` row routes to the scorer. (Migration `V202606280215…` drops the closed `WorkType` CHECK so the registry governs work types.) |
| **PS2-2** per-model Action on Publish | `actions/model-scoring-action-generator.ts` (`ModelScoringActionGenerator`), called by `registry/lifecycle-gate.ts` (`LifecycleGate.SyncScoringAction`) after a transition into or out of `Published` commits | Generates an idempotent child Action `Score with <pipeline> v<n>` (Type=Custom, parent's `DriverClass`, `ParentID` set, `ModelID` `DefaultValue` baked), found again by that `ModelID` param (so a renamed pipeline still finds it) and disabled when the model leaves `Published` — so every published model is a discoverable Action. |
| **PS2-3** scored-query enrichment | `scoring/ml-model-score-enricher.ts` (`MLModelScoreEnricher`, `@RegisterClass(QueryResultEnricherBase, 'ML Model Score')`) | Appends a model prediction column to a `RunQuery` result via the decoupled `RunQueryParams.Enrichment` seam in `@memberjunction/core`. |
| **PS2-6** scheduled model scoring (north-star) | `scheduling/scheduled-model-scoring.ts` (`CreateScheduledModelScoring`), `actions/schedule-model-scoring.action.ts` | One call creates an Active `'ML Model'` Record Process with `ScheduleEnabled` + monthly cron + `OutputMapping`; saving it auto-creates the owned Scheduled Job. |

> PS2-4 (the Interactive Components `utilities.ml` capability) lives **outside** this package — `SimpleMLTools` in `@memberjunction/interactive-component-types`, built by `RuntimeUtilities.CreateSimpleMLTools()` in `@memberjunction/ng-react`, marshaling `ScoreRecordSet` over GraphQL to this engine.

Each item ships with an MJServer integration script (`ps-live-recordprocess-scoring`, `ps-live-modelaction-generation`, `ps-inproc-scored-query`, `ps-inproc-scheduled-scoring`).

### Business-experience layer

The **business-user experience** phase (the conversational north-star made real) builds on this engine without new ML: `CreateScheduledModelScoring` now, after saving the scheduled Record Process, also **records an `MJ: ML Model Scoring Binding`** (via `ScoringBindings.Upsert` — `MLTrainingPipelineID` / `FeatureName` / `RecordProcessID` / `TargetEntityID` / `TargetColumn` / `Mode='Scheduled'`). That binding is the lineage seam the Angular surfaces key off — the generic, binding-driven risk-card form panel and the "Models in Production" Studio section both light up from it. On the agent side, the Model Development Agent runs a setup readiness preflight (`PredictiveStudioReadiness.Check`), drafts plans, accepts approvals from either Chat (`ChatPlanAnswer`, `PlanAnswerAuthorshipGuard`) or the Agent Requests inbox (`BuildApprovalResolver`), builds via the deterministic Pipeline Builder, and points users to **Models → Model Registry** to publish and **Models in Production → Operate** to set up scoring (it holds no publish or scheduling Action). Full plan + commit lineage: [`plans/complete/predictive-studio-business-experience.md`](../../../../plans/complete/predictive-studio-business-experience.md); architecture write-up: [Predictive Studio Guide §16](../../../../guides/PREDICTIVE_STUDIO_GUIDE.md#16-the-business-user-experience).

## Two invocation surfaces: Actions vs. Remote Operations

The engine service classes are the *real* logic; both surfaces are thin and **share one delegation path** (`operations/delegation.ts`), so they train / score / experiment / promote through the same code — never duplicating it. Concretely: the Train action and the TrainModel operation build their dependencies with `TrainingDelegation.BuildTrainingDeps`, refuse the retired inputs by name (the operation: `asOf`, `labelEventDates`, `maxRows` and `primaryKeyField`; the action: `MaxRows`), and return the run's stored gate decision (outcome, branch, reason, shipped member, snapshot and protocol) through the one `TrainModelMapping`; the Score Record Set action and the ScoreRecordSet operation both score with `BuildScoreRecordSetRunner()` (the production model loader, sidecar and `StorageProviderArtifactLoader`); the Promote action and the PromoteModel operation both apply one `transition` (`evaluate`, `publish`, `archive`, `rollback`) through `LifecycleGate` with `ModelTransitionDelegation`; and the Run Experiment Session action and the StartExperimentSession operation both refuse first with `EXPERIMENT_SESSIONS_UNAVAILABLE`, before reading any input. A refusal reaches a caller as a `ResultCode` plus `ErrorMessage`, the code always one of Core's `REFUSAL_CODES` (`PredictiveStudioRefusalCodes.IsRefusal` is true for it): the TrainModel, ScoreRecordSet and StartExperimentSession operations (and the Train and Score actions) map their refusal errors to codes through `PredictiveStudioRefusals.ExecuteServer`/`CodeOf`; the PromoteModel and SignOffModel operations throw `PredictiveStudioRefusals.Refusal`/`InvalidInput` (`INVALID_INPUT` naming the field for an input outside the wire contract; SignOffModel also `NOT_HUMAN`, `OVERRIDES_WITHOUT_REASON`, `MODEL_ARCHIVED`), which the base `ExecuteServer` returns as `Success: false`. A lifecycle gate refusal is not an error: PromoteModel returns it in its output as `{ applied: false, status, refusal }`.

The Score Record Set scope reads are complete or refused: view and list scopes read every row; a `filter` scope with no `maxRows` (or `null`, or `<= 0`) reads every matching row, and an explicit `maxRows` that the scope exceeds is refused with `READ_CAP_EXCEEDED` instead of scoring a sample. A `single` scope must name every primary-key field of the entity, and a `listId` must be a UUID.

- **Actions** (`actions/`) — discoverable, metadata-driven boundaries for **agents, low-code workflows, and the visual designer**. Nine driver-class keys (`PredictiveStudioTrainModelAction`, `…ScoreRecordSetAction`, `…RunExperimentAction`, `…PromoteModelAction`, `…ScheduleModelScoringAction`, `…MigratePipelinesAction` — which has no Remote Operation — plus `PredictiveStudioDraftPredictionUnitAction`, `PredictiveStudioDraftEvaluationProtocolAction`, and `PredictiveStudioProfilePredictionTargetAction`) matching the `metadata/actions/predictive-studio/` rows. Call `LoadPredictiveStudioActions()` from a server bootstrap to keep the `@RegisterClass` registrations from being tree-shaken.
- **Remote Operations** (`operations/`) — the typed peers, invoked by **stable key** from client or server with framework-applied scope/permission gates. Twelve keys: `PredictiveStudio.TrainModel`, `.ScoreRecordSet`, `.RunFeaturePipeline`, `.StartExperimentSession`, `.ControlExperimentSession`, `.PromoteModel`, `.CreateScoringProcess`, `.GetModelEvidence` (read-only: a model's evidence from stored rows and its hash), `.SignOffModel` (a person's recorded sign-off; it has no Action, so an agent cannot sign off), `.WithdrawScoringBinding`, `.RunModelMonitoring`, and `.MigratePreGateModels`. These are the Manual-mode server bodies for the CodeGen-emitted operation bases in `@memberjunction/core-entities`. Call `LoadPredictiveStudioOperations()` from a server bootstrap to anchor them.

Which to reach for: **Actions** when an agent/workflow needs to *discover and chain* capabilities; **Remote Operations** when client or server code needs a *typed, gated call by key*. (Internal engine-to-engine calls use neither — they import the service class directly. See the Transport-Layer and Remote Operations guides.)

## Usage

```typescript
import { TrainingEngine, FeatureAssemblyExecutor } from '@memberjunction/predictive-studio';
import { MLModelInferenceProcessor, LoadMLModelInferenceProcessor } from '@memberjunction/predictive-studio';

// 1. Ensure the scoring work-type registration survives bundling (call from a server bootstrap)
LoadMLModelInferenceProcessor();

// 2. Train under the pipeline's Prediction Unit + Evaluation Protocol — produces a new immutable MJ: ML Models row when the gate ships one
const engine = new TrainingEngine();
const result = await engine.trainModel({ pipelineId: retentionPipelineId }, productionDeps);
//    result.model is null when the stored gate decision ships no artifact (no-signal)

// 3. Score — runs as the 'ML Model' Record Set Processing work type (on-demand or scheduled)
//    See the Record Set Processing Guide for RunNow / scope-override mechanics.
```

## How it fits the whole

```
predictive-studio-core (types)            ─┐
predictive-studio-sidecar (MLSidecar)     ─┤
record-set-processor / -base (substrate)  ─┤
@memberjunction/actions + core-entities   ─┤
                                            ▼
                 @memberjunction/predictive-studio  (this package)
   feature-assembly · prediction-unit · snapshot · protocol · training · migration · scoring ·
          experiment · feature-pipelines · monitoring · actions · operations
                                            │ exposed to / consumed by
        ┌───────────────────────┬───────────┴───────────┬────────────────────┐
   Actions (agents/         Remote Operations      Studio dashboard      Model Development
   workflows/low-code)      (typed, by key)        (ng-dashboards)       Agent (shipped)
```

## Build & test

For one-time setup on a fresh clone (building the workspace and the Python environment), see [Setting up the bundled Python environment](../Sidecar/README.md#setting-up-the-bundled-python-environment).

```bash
pnpm run build              # tsc && tsc-alias -f (after the workspace dependencies are built)
pnpm test                   # vitest run — unit tests (all seams mocked; no DB, no live sidecar)
pnpm run test:integration   # opt-in end-to-end live test (PS_INTEGRATION=1) — spawns the real
                            # managed Python sidecar; skips gracefully if the venv is missing.
                            # Prereq: pnpm --filter @memberjunction/predictive-studio-sidecar run setup:python
```
