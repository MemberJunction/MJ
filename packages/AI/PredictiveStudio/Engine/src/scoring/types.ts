/**
 * @module scoring/types
 *
 * Dependency-injection seams and input/output shapes for the
 * {@link MLModelInferenceProcessor} — Predictive Studio's **scoring** work type
 * (plan §10). Every external dependency the scorer touches — loading the
 * `MJ: ML Models` row, fetching the serialized artifact, and the Python sidecar
 * `/predict` call — is expressed as a narrow interface here so the processor is
 * unit-testable with no live database and no live sidecar.
 *
 * The production implementations of these seams (`RunViewMLModelLoader`,
 * `MJFilesArtifactLoader`, `MJSidecarPredictor`) are thin adapters around
 * `RunView`, `MJ: Files` / MJStorage, and {@link MLSidecar}; the tests inject
 * in-memory fakes implementing the same contracts.
 *
 * ## The anti-skew guarantee (§6.2)
 *
 * Scoring assembles features through the SAME {@link FeatureAssemblyExecutor} as
 * training, in the **transform-only / on-demand** context, using the MODEL's
 * frozen `FeatureSchema` + `FittedPreprocessing` — it NEVER re-fits. The fitted
 * preprocessing travels with the model and is passed straight through to the
 * sidecar's `/predict`, which only *applies* it. This is what keeps train-time
 * and score-time features identical.
 *
 * A model trained on a Prediction Unit goes further: its Lineage stores the unit, the typed feature columns and the
 * kept categorical levels, and scoring assembles the scoped rows as of their decision dates through the same
 * `AsOfFeatureAssembler` training used ({@link LoadedModel.unit}).
 */

import type { ScoringServiceSeams } from './scoring-seams';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';
import type { UUIDSet } from '@memberjunction/global';
import type { MJMLModelEntity } from '@memberjunction/core-entities';
import type {
  PredictRequest,
  PredictResponse,
  FeatureSchemaEntry,
  FittedPreprocessing,
  SourceBinding,
  AsOfStrategy,
  LeakageGuard,
  ProblemType,
  FeatureStepGraph,
  OutcomeConfig,
  FeatureColumnSpec,
  PredictionUnitSpec,
} from '@memberjunction/predictive-studio-core';
import type { ICountingDataAccess } from '../feature-assembly/data-access';
import type { IAssemblyMetadata } from '../feature-assembly/assembly-metadata';
import type { IRecordHistoryReader } from '../feature-assembly/as-of/record-history';
import type { IPredictionUnitStore } from '../prediction-unit/unit-store';

import type { DatedSourceSpec } from '../feature-assembly';
import type { ScoringBindingMode } from './scoring-binding';

/**
 * Read seam for loading the immutable `MJ: ML Models` row to score against.
 * Wraps `RunView` in production; tests inject a canned entity. Returns `null`
 * when the model is not found (mirrors `RunView`'s non-throwing contract).
 */
export interface IMLModelLoader {
  /**
   * Load a single `MJ: ML Models` row by id, fully typed for mutation-free reads.
   *
   * @param modelId model primary-key value
   * @param contextUser request user — required server-side for isolation/audit
   * @param provider the provider the read goes through (required: no fallback to the global provider)
   */
  loadModel(modelId: string, contextUser: UserInfo | undefined, provider: IMetadataProvider): Promise<MJMLModelEntity | null>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * One read of a stored artifact's bytes: the bytes, or the file id whose `MJ: Files` row or stored object is gone. The
 * read never verifies anything; the artifact registry (`ArtifactRegistry.Load`) turns it into a verified `ArtifactLoad`.
 */
export type ArtifactBytesRead =
  | { readonly Kind: 'read'; readonly Bytes: Uint8Array }
  | { readonly Kind: 'absent'; readonly FileID: string };

/**
 * Read seam for fetching the serialized model artifact bytes by file id (the
 * read-side counterpart to the training `IArtifactStore.save`). Reads through the
 * storage provider the file's `MJ: Files` row names in production
 * (`StorageProviderArtifactLoader`); tests inject an in-memory map. Callers load through
 * the artifact registry (`ArtifactRegistry.Load`), which verifies the bytes against the
 * model's registered SHA-256.
 */
export interface IArtifactLoader {
  /**
   * Fetch the serialized artifact bytes previously stored under `fileId`.
   *
   * @param fileId the `MLModel.ArtifactFileID` value
   * @param contextUser the acting user the file row is read as (required: a call site without one is a compile error)
   * @param provider the provider the file row is read through (required: no fallback to the global provider)
   * @returns the bytes, or `absent` naming the file when its row or stored object is gone (never a quiet null)
   */
  load(fileId: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<ArtifactBytesRead>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Sidecar seam — the `/predict` call. Wraps {@link MLSidecar} from
 * `@memberjunction/predictive-studio-sidecar` in production; tests inject a fake
 * that returns canned predictions and captures the request so the test can
 * assert the rows / fitted-preprocessing / feature-schema sent to the sidecar.
 */
export interface ISidecarPredictor {
  /**
   * Score 1..N rows. The implementation owns sidecar lifecycle (start/connect);
   * the processor only calls this method.
   *
   * @param req the predict request (artifact + frozen preprocessing + schema + rows)
   */
  predict(req: PredictRequest, signal?: AbortSignal): Promise<PredictResponse>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Which Prediction Unit a model's pipeline points at. Scoring asks before reading a model's Lineage, so a unit model
 * whose Lineage is missing or malformed fails loudly instead of being scored as a legacy model.
 */
export interface IPipelineUnitLookup {
  /** The pipeline's `PredictionUnitID`, or null for a pipeline without a unit. */
  PredictionUnitIDOf(pipelineId: string, contextUser: UserInfo | undefined, provider: IMetadataProvider): Promise<string | null>;
}

/**
 * Which records a model was trained on. Scoring asks once per loaded model, so each result can say whether its record
 * contributed a development row to the model's Training Snapshot.
 */
export interface ITrainingRowsLookup {
  /** The row ids of the model's snapshot manifest whose role is `development`; empty for a model without a snapshot. */
  TrainingRowIDsOf(modelId: string, contextUser: UserInfo | undefined, provider: IMetadataProvider): Promise<ReadonlySet<string>>;
}

/**
 * The frozen inference contract resolved off a loaded `MJ: ML Models` row — the
 * artifact bytes plus everything the sidecar needs to *apply* (never re-fit) the
 * model. Cached warm per processor run and reused across every record in a batch.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LoadedModel {
  /** The model primary-key id (cache key + lineage). */
  modelId: string;
  /** Target entity whose records this model scores (training-unit entity). */
  targetEntityName: string;
  /** Base64 of the serialized artifact, ready for the sidecar `PredictRequest`. */
  artifactB64: string;
  /** Frozen fitted-preprocessing params — passed through to `/predict` unchanged (§6.2). */
  fittedPreprocessing: FittedPreprocessing;
  /** The model's frozen, ordered feature schema (the inference input contract). */
  featureSchema: FeatureSchemaEntry[];
  /** What the model predicts (classification / regression). */
  problemType: ProblemType;
  /** The label/target column name (diagnostics + lineage; never a feature). */
  targetVariable: string;
  /** Ordered source bindings the model's features draw from (assembly input). */
  sourceBindings: SourceBinding[];
  /** The frozen FeatureStep DAG (assembly input). */
  featureSteps: FeatureStepGraph;
  /** Point-in-time strategy frozen on the model's pipeline (assembly input). */
  asOf: AsOfStrategy;
  /** Leakage guard frozen on the model's pipeline (assembly input). */
  leakageGuard: LeakageGuard;
  /** Metadata-driven outcome and band configuration frozen on the model or resolved from defaults. */
  outcomeConfig: OutcomeConfig;
  /**
   * For a model trained on a Prediction Unit: the unit version, the typed feature columns and the kept categorical
   * levels its Lineage stored, and the unit's row entity. Null for a model trained without a unit (the legacy path).
   */
  unit: LoadedUnitModel | null;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /**
   * The records that contributed a development row to the model's Training Snapshot (its manifest's development row
   * ids, compared as UUIDs); empty for a model trained without a snapshot.
   */
  trainingRowIds: UUIDSet;  // case-violation-ok-legacy-back-compat: matches the existing LoadedModel member casing
}

/** What scoring needs to assemble a unit model's features exactly as training did. */
export interface LoadedUnitModel {
  readonly Spec: PredictionUnitSpec;
  readonly Features: readonly FeatureColumnSpec[];
  /** The name of the entity whose records the unit rows are; a scoring scope must hold this entity's records. */
  readonly RowEntity: string;
  /** The kept levels of each categorical column, by column name, as training stored them. */
  readonly CategoryLevels: ReadonlyMap<string, readonly string[]>;
}

/**
 * The injected dependency bundle for {@link MLModelInferenceProcessor}. Bundling
 * the seams (rather than constructor-injecting each) keeps the processor
 * stateless across records and lets a caller vary implementations per run.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MLInferenceDeps {
  /** Loads the `MJ: ML Models` row. */
  modelLoader: IMLModelLoader;
  /** Loads the serialized artifact bytes. */
  artifactLoader: IArtifactLoader;
  /** Sidecar `/predict` seam. */
  sidecar: ISidecarPredictor;
  /** Which unit a model's pipeline points at; defaults to a `RunViewPipelineUnitLookup` on the run's provider. */
  pipelineUnits?: IPipelineUnitLookup;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** Which records a model was trained on; defaults to a `RunViewTrainingRowsLookup` (the snapshot manifest) on the run's provider. */
  trainingRows?: ITrainingRowsLookup;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** Prediction Unit store a unit model's unit is loaded from; defaults to a `RunViewPredictionUnitStore` on the run's provider. */
  predictionUnits?: IPredictionUnitStore;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** Entity metadata a unit model's assembly resolves against; defaults to a `ProviderAssemblyMetadata` on the run's provider. */
  assemblyMetadata?: IAssemblyMetadata;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** The counting data access a unit model's rows are read through; defaults to a `RunViewDataAccess` on the run's provider. */
  dataAccess?: ICountingDataAccess;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
  /** The Record Changes history a unit model's assembly replays; defaults to a complete-read `RunViewRecordHistoryReader` over `dataAccess`. */
  history?: IRecordHistoryReader;  // case-violation-ok-legacy-back-compat: matches the existing interface member casing
}

/**
 * Construction options for {@link MLModelInferenceProcessor}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MLModelInferenceProcessorOptions {
  /** The `MJ: ML Models` id this processor scores with. */
  modelId: string;
  /** The injected seam bundle (model loader, artifact loader, sidecar). */
  deps: MLInferenceDeps;
  /** Primary-key field on the target entity (defaults to `ID`). */
  primaryKeyField?: string;
  /**
   * Optional dated sources supplying point-in-time ("as-of") features, when the
   * model's pipeline uses them. Carried through to the FeatureAssembly executor.
   */
  datedSources?: DatedSourceSpec[];
  /**
   * Opt-in **train-if-untrained** behavior (see {@link MLAutoTrainConfig}). When set
   * together with {@link autoTrainer}, a run whose model needs training trains the
   * declared pipeline, publishes the result, repoints the run's Record Process and
   * bindings at it, and then scores — instead of refusing the run. When absent, a
   * model that needs training refuses the run with a clear message.
   */
  autoTrain?: MLAutoTrainConfig;
  /** The trainer that fulfils {@link autoTrain}. Required for auto-train to take effect. */
  autoTrainer?: IModelAutoTrainer;
  /** Optional RecordProcessID associated with this scoring processor instance. */
  recordProcessId?: string;
  /** Replacements for the scoring service's production collaborators on a bound run (tests). */
  scoringSeams?: Partial<ScoringServiceSeams>;
}

/**
 * Opt-in **train-if-untrained** declaration carried in an `'ML Model'` Record
 * Process's `Configuration` (`{ "modelId": "...", "autoTrain": { ... } }`).
 *
 * Why it exists: a trained model artifact is per-host (its bytes live on the server
 * that trained it) and training always creates a NEW immutable model row. So an app
 * that ships a scoring process can't ship a usable model — on a fresh install the
 * model has to be trained there. Declaring `autoTrain` lets the scoring run itself do
 * that, once, with no hand steps. Processes that don't declare it are unaffected.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MLAutoTrainConfig {
  /** The `MJ: ML Training Pipelines` id to train when the configured model needs training. */
  pipelineId: string;
  /**
   * Optional scoring binding of the pipeline to ensure on the process's entity: created when the pipeline does not bind
   * `featureName` there yet, else updated. A binding names the pipeline, not a model, so an app declares its prediction
   * feature without shipping a binding row that would reference a model id that does not exist on a fresh install.
   */
  binding?: {
    /** The prediction's feature name on the process's entity. */
    featureName: string;
    /** The `MJ: Authorizations` id a user must hold to see the predictions; defaults to "View Model Predictions". */
    viewAuthorizationId?: string;
    /** Optional target-entity column the newest value is copied into (shown by the prediction panel). */
    targetColumn?: string;
    /** The scored value the column receives (`$.AdverseProbability`, `$.Value`, …); required with `targetColumn`. */
    targetColumnSource?: string;
    /** Binding mode; defaults to `Scheduled` when the process is scheduled, else `OnDemand`. */
    mode?: ScoringBindingMode;
  };
  /**
   * Hours auto-train waits after a non-transient refusal of the pipeline's last attempt (a withheld publish, or a run
   * stopped at Evaluate) before it trains the pipeline again (§5.7 R1). Default 24; 0 retrains on the next run.
   */
  retryAfterHours?: number;  // case-violation-ok-legacy-back-compat: a stored Record Process Configuration JSON key, cased like its siblings (pipelineId, binding)
  /**
   * Whether a withheld automatic publish (or a run stopped at Evaluate) sends the D4-18 notification (§5.7 R4 (d)).
   * Default `true`; `false` suppresses only the withheld notices of this process, never the published ones.
   */
  notifyOnWithheld?: boolean;  // case-violation-ok-legacy-back-compat: a stored Record Process Configuration JSON key, cased like its siblings (pipelineId, binding)
}

/** Input to {@link IModelAutoTrainer.EnsureTrainedModel}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AutoTrainRequest {
  /** The pipeline to train. */
  pipelineId: string;
  /** The model the process currently points at (may be empty or missing). */
  currentModelId: string | null;
  /** The `MJ: Record Processes` row driving this run, to repoint at the trained model. */
  recordProcessId: string | null;
  /** Optional binding to ensure (see {@link MLAutoTrainConfig.binding}). */
  binding?: MLAutoTrainConfig['binding'];
  /** The `MJ: Process Runs` row of this run: the auto-train initiator's `processRunId` (its user is notified, D4-18). */
  processRunId?: string;  // case-violation-ok-legacy-back-compat: cased like the request's existing members (pipelineId, recordProcessId)
  /** See {@link MLAutoTrainConfig.retryAfterHours}. */
  retryAfterHours?: MLAutoTrainConfig['retryAfterHours'];  // case-violation-ok-legacy-back-compat: cased like the request's existing members (pipelineId, recordProcessId)
  /** See {@link MLAutoTrainConfig.notifyOnWithheld}. */
  notifyOnWithheld?: MLAutoTrainConfig['notifyOnWithheld'];  // case-violation-ok-legacy-back-compat: cased like the request's existing members (pipelineId, recordProcessId)
}

/**
 * Seam that turns "this model needs training" into a scoreable model.
 * Production: `PipelineAutoTrainer` (train via the real `TrainingEngine`, evaluate and publish through the automated
 * publisher, repoint the Record Process + bindings). Injected so the processor stays free of training dependencies and
 * is unit-testable.
 */
export interface IModelAutoTrainer {
  /**
   * Ensure a Published, artifact-backed model exists for the pipeline (a reusable Published one, a resumed publish, or a
   * newly trained one the lifecycle gate published) and that the Record Process + its bindings point at it. Returns that
   * model's id.
   * @throws when training fails, another training of the pipeline is in flight and no Published model exists, or the
   *   publish is withheld and no Published model is left to score with (the message names the recorded refusal)
   */
  EnsureTrainedModel(request: AutoTrainRequest, contextUser: UserInfo, provider: IMetadataProvider): Promise<string>;
}

/** Re-export for downstream scoring consumers without reaching into core. */
export type { ProblemType };
