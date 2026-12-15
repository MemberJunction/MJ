/**
 * @module training/types
 *
 * Dependency-injection seams and input/output shapes for the
 * {@link TrainingEngine} (plan §3 / §4.3 / §4.4 / §8.2 / §11). Every external
 * dependency the engine touches — entity creation, record loading, the trainer
 * (the Python sidecar's trainer/evaluator), and artifact storage — is expressed as a narrow interface here so the
 * orchestrator is unit-testable with no live database and no live sidecar.
 *
 * The production implementations of these seams (`MetadataEntityFactory`,
 * `RunViewRecordLoader`, `MJSidecarTrainer`, `StorageProviderArtifactStore`) are thin
 * adapters around `Metadata.GetEntityObject`, `RunView`, `MLSidecar`, and
 * `MJ: Files` over an MJ storage provider; the tests inject in-memory fakes implementing the same contracts.
 */

import type { IArtifactLoader } from '../scoring/types';
import type { BaseEntity, UserInfo, IMetadataProvider } from '@memberjunction/core';
import type {
  ProblemType,
  SourceBinding,
  FeatureStepGraph,
  AsOfStrategy,
  OutcomeConfig,
  EvaluationRecord,
  TrainerRequest,
  TrainerResult,
  CandidateSpec,
  PREDICTOR_ARTIFACT_FORMAT,
  StoredFile,
} from '@memberjunction/predictive-studio-core';
import type {
  MJMLTrainingPipelineEntity,
  MJMLModelEntity,
  MJMLTrainingRunEntity,
} from '@memberjunction/core-entities';
import type { ICountingDataAccess } from '../feature-assembly/data-access';
import type { IAssemblyMetadata } from '../feature-assembly/assembly-metadata';
import type { IPredictionUnitStore } from '../prediction-unit/unit-store';
import type { IRecordHistoryReader } from '../feature-assembly/as-of/record-history';
import type { ISnapshotFileStore } from '../snapshot/snapshot-file-store';
import type { ITrainingSnapshotStore } from '../snapshot/training-snapshot-store';
import type { IEvaluationProtocolStore } from './evaluation-protocol-store';

/**
 * Factory seam for creating strongly-typed entity objects. Wraps
 * `Metadata.GetEntityObject` in production; tests inject a fake returning
 * in-memory entity stand-ins.
 */
export interface IEntityFactory {
  /**
   * Create a new, unsaved entity object for the named entity. Mirrors
   * `Metadata.GetEntityObject<T>(entityName, contextUser)`.
   *
   * @param entityName MJ entity name (e.g. `MJ: ML Models`)
   * @param contextUser request user — required on the server for isolation/audit
   */
  getEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Read seam for loading existing records (the training pipeline definition and
 * the next-version lookup). Wraps `RunView` in production; tests inject canned
 * rows. Never throws for logical read failures (mirrors `RunView`).
 */
export interface IRecordLoader {
  /**
   * Load a single ML Training Pipeline by id, fully typed for mutation-free
   * reads. Returns `null` when not found.
   *
   * @param pipelineId pipeline primary-key value
   * @param contextUser request user
   * @param provider the provider the read runs on (no global fallback)
   */
  loadPipeline(pipelineId: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<MJMLTrainingPipelineEntity | null>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Resolve the sidecar **driver key** for an algorithm from its
   * `MJ: ML Algorithms.DriverClass` (e.g. `xgboost`, `logistic_regression`).
   *
   * The pipeline view exposes `Algorithm` as the algorithm's display *Name*
   * (`XGBoost`, `Multilayer Perceptron`), which is NOT what the sidecar registry
   * keys on — it requires the lowercase `DriverClass`. The engine therefore
   * resolves the driver key by id rather than trusting the display name.
   *
   * Optional so in-memory test fakes (which set `pipeline.Algorithm` directly to
   * the driver key) need not implement it — the engine falls back to
   * `pipeline.Algorithm` when this is absent or returns `null`.
   *
   * @param algorithmId `MJ: ML Algorithms` primary-key value
   * @param contextUser request user
   * @param provider the provider the read runs on (no global fallback)
   * @returns the `DriverClass` driver key, or `null` when not found
   */
  resolveAlgorithmDriverKey?(algorithmId: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * The `MJ: ML Algorithms` row whose `DriverClass` is `driverKey`: the algorithm a shipped baseline member's model row
   * names. Null when the catalog has no row for the driver (the baseline-only GLMs and the forecast baselines have none).
   *
   * @param driverKey the sidecar driver key (e.g. `logistic_regression`)
   * @param contextUser request user
   * @param provider the provider the read runs on (no global fallback)
   * @throws Error naming both rows when two catalog rows share the driver key
   */
  resolveAlgorithmIDForDriver(driverKey: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null>;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
}

/**
 * The protocol-driven training seam: one Training Run over one immutable Training Snapshot per call, answered with a
 * {@link TrainerResult}. Every pipeline trains through it.
 */
export interface ITrainerEvaluator {
  /**
   * Run one training. Transport failures and sidecar faults are retried up to `req.maxRetries` times; a refused request
   * or a malformed answer throws. Every other outcome, including exhausted retries, is a {@link TrainerResult}.
   *
   * @param req the request the first attempt sends
   * @param reissue builds the same request with freshly pre-authorised snapshot downloads; every retry sends its result,
   *   since a download URL expires (ten minutes on the cloud storage providers) and a retry can start long after the first
   */
  RunTrainer(req: TrainerRequest, reissue: TrainerRequestReissue): Promise<TrainerResult>;
}

/** Builds a trainer request again with freshly pre-authorised snapshot downloads (the rest of the request is unchanged). */
export type TrainerRequestReissue = () => Promise<TrainerRequest>;

/** A save refused because its storage key already holds an object: model artifacts are write-once. */
export class ArtifactAlreadyStoredError extends Error {
  /** @param ProviderKey the storage key that already holds an object */
  constructor(public readonly ProviderKey: string) {
    super(`Predictive Studio model artifacts: ${ProviderKey} already holds an object, and model artifacts are write-once`);
    this.name = 'ArtifactAlreadyStoredError';
  }
}

/**
 * Artifact-storage seam (plan §11). The serialized model artifact is persisted
 * out-of-row and referenced by file id on the `MJ: ML Models` row
 * (`ArtifactFileID`). Storage is write-once: no save replaces bytes already stored under a key. The production
 * implementation writes a `MJ: Files` record; tests use an in-memory map.
 */
export interface IArtifactStore {
  /**
   * Persist the serialized artifact bytes under a name, write-once, and return the stored file. The store writes as
   * the user it was built for.
   *
   * @param bytes the serialized model artifact
   * @param name a human-readable artifact name (e.g. `model-<pipeline>-v<version>.bin`)
   * @returns the stored file: its `fileId` (to store in `MLModel.ArtifactFileID`), provider and key, and the SHA-256
   *   and size of the stored bytes
   * @throws ArtifactAlreadyStoredError when the key the bytes would be written to already holds an object (nothing is
   *   written)
   */
  save(bytes: Uint8Array, name: string): Promise<StoredFile>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Remove an artifact this store saved: its file record and its bytes. Used to roll back the artifacts of a run that
   * failed after storing them, so none is left unreferenced.
   *
   * @param fileId the id `save` returned
   * @throws Error when the artifact cannot be removed
   */
  delete(fileId: string): Promise<void>;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing

  /**
   * Refuse when this store cannot write here (for a storage provider: no provider by the configured name, its driver
   * is not configured on this server, or a probe object cannot be written under the store's key prefix). The training
   * engine calls it before anything of a run is written and before the trainer runs, so a run never spends its compute
   * and then fails to store its artifacts.
   *
   * @throws Error naming what is missing
   */
  AssertWritable(): Promise<void>;
}

/**
 * Input to {@link TrainingEngine.trainModel}. A standalone/manual train is the
 * default; pass `experimentSessionIterationId` to hang the run off a generic
 * Experiment Session Iteration (plan §4.4) during an agent-driven search.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TrainModelInput {
  /** Id of the `MJ: ML Training Pipelines` row to train. */
  pipelineId: string;
  /**
   * Optional `MJ: Experiment Session Iterations` id this run belongs to. NULL /
   * omitted for a one-off standalone train outside a session.
   */
  experimentSessionIterationId?: string;
  /** Sidecar version string recorded in model lineage (provenance). */
  sidecarVersion?: string;
  /**
   * The candidates of this search; absent means the pipeline's own algorithm as the single candidate. More candidates
   * than the bound protocol's budget allows refuse the search before a run row is written (`too-many-candidates`).
   */
  candidates?: readonly CandidateSpec[];  // case-violation-ok-legacy-back-compat: matches the existing TrainModelInput member casing
  /**
   * Seconds left in an enclosing budget (an experiment session). The trainer's timeout is the smaller of this and the
   * protocol's compute budget; absent or null means no enclosing budget.
   */
  timeoutSeconds?: number | null;  // case-violation-ok-legacy-back-compat: matches the existing TrainModelInput member casing
  /**
   * Single-flight per pipeline (D4-12): the run row is created by `TrainingClaims.SaveClaimedRun`, under the pipeline
   * lock, only when no other run of the pipeline is `Running` (younger than the stale threshold); otherwise the train
   * throws `TrainingInFlightError` naming that run and writes nothing more. Auto-train sets it. Absent: the run row is
   * saved as before, with no claim.
   */
  SingleFlight?: true;
}

/**
 * The injected dependency bundle passed to {@link TrainingEngine.trainModel}.
 * Bundling the seams (rather than constructor-injecting them) keeps the engine
 * stateless and lets a caller vary implementations per call (e.g. a different
 * artifact store per tenant).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TrainingDeps {
  /** Entity-creation seam. */
  entityFactory: IEntityFactory;
  /** Record-loading seam (pipeline + next-version). */
  recordLoader: IRecordLoader;
  /** Artifact-storage seam. */
  artifactStore: IArtifactStore;
  /** Request user — threaded through every entity op for isolation/audit. */
  contextUser: UserInfo;
  /** The provider every training read runs on; required because the training reads have no global fallback. */
  provider: IMetadataProvider;
  /** Prediction Unit store for a pipeline that points at a unit; defaults to a `RunViewPredictionUnitStore` on `provider`. */
  predictionUnits?: IPredictionUnitStore;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Entity metadata the unit row reader resolves against; defaults to a `ProviderAssemblyMetadata` on `provider`. */
  assemblyMetadata?: IAssemblyMetadata;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The counting data access the unit rows are read through; defaults to a `RunViewDataAccess` on `provider`. */
  dataAccess?: ICountingDataAccess;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The clock for a unit whose censoring cutoff is `now`; defaults to the current time. */
  now?: () => Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The Record Changes history the as-of assembly replays; defaults to a `RunViewRecordHistoryReader` (complete reads) over `dataAccess`. */
  history?: IRecordHistoryReader;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /**
   * Where a Prediction Unit run writes its Training Snapshot's files. Required on the unit path: a unit run trains only
   * from a snapshot, so a unit run without a file store fails with an error (incomplete deps; the run is recorded
   * `Failed`, not as a `refused` envelope) rather than training from rows nothing recorded.
   */
  snapshotFiles?: ISnapshotFileStore;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** Reads snapshots by content hash and ID, and training runs by ID; defaults to a `RunViewTrainingSnapshotStore` on `provider`. */
  snapshots?: ITrainingSnapshotStore;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /**
   * The trainer every Prediction Unit pipeline trains through. Required on that path: a unit run without one fails
   * before anything is read. Production wiring passes an `MJSidecarTrainer` over the process-shared sidecar.
   */
  trainer?: ITrainerEvaluator;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** Reads the Evaluation Protocol a pipeline is bound to; defaults to a `RunViewEvaluationProtocolStore` on `provider`. */
  protocols?: IEvaluationProtocolStore;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /**
   * How the incumbent's stored artifact is read and verified before a run is compared with it (D4-93); default the
   * storage-provider loader. Tests pass an in-memory one.
   */
  artifactLoader?: IArtifactLoader;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
}

/**
 * Result of a successful (or recorded-failed) training orchestration — the
 * produced model and the run that produced it.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TrainModelResult {
  /**
   * The immutable `MJ: ML Models` row produced (Draft status), or null when the run's gate decision ships no artifact
   * (`no-signal`, or the unit's existing heuristic rule kept); the run's stored gate record says why.
   */
  model: MJMLModelEntity | null;
  /** The `MJ: ML Training Runs` row recording this attempt. */
  run: MJMLTrainingRunEntity;
}

/**
 * The provenance blob training writes to `MJ: ML Models.Lineage` (§4.3). Self-contained enough for the scoring path to
 * re-assemble features when the pipeline row is not loaded.
 */
// case-violation-ok-legacy-back-compat: the members are the stored Lineage JSON keys that scoring, the UI and the truth-suite judges read; renaming them breaks every stored model
export interface ModelTrainingLineage {
  pipelineId: string;
  pipelineVersion: number;
  targetEntityName: string;
  sourceBindings: SourceBinding[];
  featureSteps: FeatureStepGraph;
  asOfStrategy: AsOfStrategy;
  outcomeConfig: OutcomeConfig;
  sidecarVersion: string | null;
  /** Rows in the locked holdout scored once into `HoldoutMetrics`. */
  lockedHoldoutRowCount: number;
  /**
   * Locked-holdout rows per label (label as text → row count) for a classification model; `{}` for regression. Lets a
   * reader compute the holdout's majority-class rate without re-reading the rows.
   */
  lockedHoldoutClassCounts: Record<string, number>;
  /** Rows sent to the sidecar for training (holdout excluded). */
  trainingRowCount: number;
  /** ISO timestamp the matrix was assembled. */
  assembledAt: string;
  /** How the stored metrics were measured (`EvaluationLineage.Key`). */
  evaluation: EvaluationRecord;
}

/**
 * What the Lineage of a model trained under an Evaluation Protocol adds: the protocol it was judged under and the
 * format of its artifact (the trainer's envelope, which carries its own in-fold encoding).
 */
export interface TrainerModelLineage {
  evaluationProtocolId: string;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
  artifactFormat: typeof PREDICTOR_ARTIFACT_FORMAT;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
  /** What the gate shipped as this model: the finalist's name, or the simple baseline member kept (`glm`, `oneFeature`, `naive`, `seasonalNaive`). */
  shippedMember: string;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
  /**
   * The driver key of the shipped artifact. It can differ from the driver of the model row's `AlgorithmID`: a shipped
   * count or non-negative GLM (`poisson_glm`, `tweedie_glm`) or forecast baseline (`naive`, `seasonal-naive`) has no
   * `MJ: ML Algorithms` row, so the row names the pipeline's algorithm and this key holds the truth.
   */
  shippedDriver: string;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
  /**
   * The run's leakage audit: the top feature of the finalist's held-out importance and its share, whatever shipped.
   * A kept simple baseline stores no importance of its own (`FeatureImportance` is `{}`), so the lifecycle gate reads
   * this audit to judge it against the pipeline's current dominance threshold. Null when the trainer measured no
   * importance (a forecast reports none).
   */
  trainingLeakageAudit: TrainingLeakageAudit | null;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
  /**
   * Set when the shipped finalist's family is hidden for its holdout calibration (a probability task whose slope is
   * outside 0.8–1.2, or could not be measured): the model stays `Draft` and the lifecycle gate never moves it to
   * Validated or Published, with or without a sign-off. Null when nothing is held (a kept baseline member is not
   * judged by the finalist's calibration report).
   */
  calibrationHold: CalibrationHold | null;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the ModelTrainingLineage keys
}

/** The finalist importance's top feature and its share of the total, as a trainer run's model Lineage records it. */
export interface TrainingLeakageAudit {
  topFeature: string;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the TrainerModelLineage keys
  /** The top feature's share of the total importance (0..1). */
  topShare: number;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the TrainerModelLineage keys
}

/** Why a model's family is hidden for its calibration, as its Lineage records it. */
export interface CalibrationHold {
  /** The finalist's holdout calibration slope; null when the slope could not be measured. */
  slope: number | null;  // case-violation-ok-legacy-back-compat: a stored Lineage JSON key, beside the TrainerModelLineage keys
}

/** Re-export for downstream training consumers without reaching into core. */
export type { ProblemType };
