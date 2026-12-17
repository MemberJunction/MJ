/**
 * @module agent/pipeline-builder
 *
 * The **deterministic builder** behind the Predictive Studio Agent — the Predictive Studio analogue
 * of Database Designer's schema builder and Agent Manager's `AgentSpecSync`. It takes an approved,
 * strongly-typed {@link ModelingPlanSpec} and, in pure code (NO LLM), crafts the actual metadata:
 * creates the `MJ: ML Training Pipelines` row, kicks off training, then takes the trained run through the lifecycle
 * gate. A build that publishes (auto-publish on) goes through the gate's automated publisher
 * (`AutomatedPublisher.EvaluateAndPublish`): the run's stored gate decision, PR 3's leakage audit, the calibration hold
 * and the protocol's publish rules decide, the gate records every attempt that does not publish (a `refusal` record
 * whose initiator is the agent run or the user), and the build reports "published" or "withheld: <the refusal in plain
 * words>" (§5.7 R4). A build that does not publish (auto-publish off) evaluates its model (`LifecycleGate.Evaluate({
 * trainingRunId })`: Draft → Validated or KeepBaseline) and stops there, ready for a person to publish (Promote ML
 * Model, `publish`). The builder itself never decides whether a model may be published.
 *
 * Every approved experiment is a candidate of ONE search on ONE pipeline. The saved pipeline is bound to version 1 of
 * a Prediction Unit mapped from the plan's target (the pipeline migration's mapping; a target the mapping would archive
 * or hold is refused) and to an Evaluation Protocol before it trains, and the trainer picks the finalist on inner-fold
 * scores (the simplest candidate within one standard error of the best), reading the held-back rows once, for the
 * finalist.
 *
 * Used by the agent's builder sub-agent AND directly callable from a headless script/test, so the
 * "build a new prediction" path is verifiable without the full LLM loop.
 */

import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { RunView, type IMetadataProvider, type UserInfo, type EntityInfo, LogError, LogStatus } from '@memberjunction/core';
import type { MJMLAlgorithmEntity, MJMLTrainingPipelineEntity, MJMLModelEntity, MJMLPredictionUnitEntity } from '@memberjunction/core-entities';
import {
  EvaluationProtocolRules,
  GUARD_FIELDS,
  InnerScoreSelection,
  JsonParse,
  UtcDay,
  PredictionUnit,
  TrainingRunResultsParser,
  TrustVerdicts,
  type CandidateSpec,
  type FeatureStep,
  type FeatureStepWarning,
  type GateOutcome,
  type HyperparameterValue,
  type Actor,
  type ModelingPlanSpec,
  type EvaluationProtocolDraft,
  type PredictionUnitSpec,
  type ProtocolDraftMembers,
  type PromotionRule,
  type TrustVerdict,
  type UnitDraft,
} from '@memberjunction/predictive-studio-core';

import { ModelingPlanToPipelineConfig, type PipelineConfig } from './modeling-plan-to-pipeline';
import { PlanMetadataValidator } from './plan-metadata-validator';
import { TrainingDelegation } from '../operations/delegation';
import { LifecycleGate } from '../registry/lifecycle-gate';
import { AutomatedPublisher } from '../registry/automated-publisher';
import { GateContexts } from '../registry/gate-seams';
import { GateRefusals } from '../registry/gate-refusals';
import type { EvaluateOutcome, PublishOutcome } from '../registry/gate-context';
import { TrainingEngine } from '../training/training-engine';
import type { ProposedExperiment } from '../experiment/types';
import type { TrainModelResult } from '../training/types';
import { MetadataEntityFactory } from '../training/seams';
import { EvaluationProtocolVersioning } from '../protocol/protocol-versioning';
import { ProtocolDefaults } from '../protocol/protocol-defaults';
import { RunViewDataAccess } from '../feature-assembly/data-access';
import { ProviderAssemblyMetadata } from '../feature-assembly/assembly-metadata';
import { PipelineMigration, type MigrationDeps } from '../migration/legacy-pipeline-migration';
import { PredictionUnitVersioning } from '../prediction-unit/unit-versioning';
import { RunViewPredictionUnitStore } from '../prediction-unit/unit-store';

/** Who the builder records as the author of the unit and protocol versions it creates. */
const BUILDER_ACTOR: Actor = { kind: 'system', component: 'pipeline-builder' };

/** Baseline member names a candidate may not take (with the `heuristic:` prefix); the sidecar refuses them too. */
export const RESERVED_CANDIDATE_NAMES: readonly string[] = ['dummy', 'oneFeature', 'glm', 'naive', 'seasonalNaive'];
/** The prefix of the incumbent-heuristic baseline members' names, reserved like {@link RESERVED_CANDIDATE_NAMES}. */
export const RESERVED_CANDIDATE_PREFIX = 'heuristic:';

/** Common short names an LLM writes for an algorithm, read as the normalized name of the algorithm they mean. */
const ALGORITHM_ALIASES: Readonly<Record<string, string>> = {
  linearregression: 'ridgeregression',
  linear: 'ridgeregression',
  ols: 'ridgeregression',
  ridge: 'ridgeregression',
  logistic: 'logisticregression',
  rf: 'randomforest',
  lgb: 'lightgbm',
  lgbm: 'lightgbm',
  xgb: 'xgboost',
  mlp: 'multilayerperceptron',
  neuralnet: 'multilayerperceptron',
  neuralnetwork: 'multilayerperceptron',
};

/** An `MJ: ML Algorithms` row an experiment's algorithm name resolved to. */
export type ResolvedAlgorithm = Pick<MJMLAlgorithmEntity, 'ID' | 'DriverClass'>;
/** The `MJ: ML Algorithms` columns an algorithm name is matched on. */
export type AlgorithmRow = Pick<MJMLAlgorithmEntity, 'ID' | 'Name' | 'DriverClass' | 'ProblemTypes'>;

/** Inputs for {@link PredictiveStudioPipelineBuilder.Build}. */
export interface BuildPredictionInput {
  /** The approved modeling plan the agent accumulated. */
  spec: ModelingPlanSpec;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The owning provider (multi-provider correctness). */
  provider: IMetadataProvider;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The acting user (isolation/audit). */
  user: UserInfo;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /**
   * Publish the trained run through the gate's automated publisher (the gate's rules decide; a refusal is recorded and
   * reported as "withheld: <reason>"). Default true. The Model Development Agent's build turns it off: its model is
   * evaluated (Draft → Validated or KeepBaseline) and published only when the user asks.
   */
  autoPublish?: boolean;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** Who started the build, recorded by the lifecycle gate: the agent run when the agent builds; default the user. */
  initiator?: Actor;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** Sidecar version marker recorded in lineage. */
  sidecarVersion?: string;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /**
   * The promotion setting the caller supplies for the Evaluation Protocol the build creates (OF4-30): with
   * `autoPublishKeepBaseline: true` the protocol publishes a kept simple baseline automatically (D-031). Absent, the
   * protocol is the default one (null too). Ignored when the pipeline is already bound to a protocol.
   */
  protocolPromotion?: ProtocolPromotionSetting | null;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
}

/** The protocol promotion members a build's caller may supply (see {@link BuildPredictionInput.protocolPromotion}). */
export type ProtocolPromotionSetting = Pick<PromotionRule, 'autoPublishKeepBaseline'>;

/**
 * Leaderboard entry matching MLExperimentResultsSpec (its keys are the artifact's JSON keys). For a search, a row is a
 * candidate's inner-fold mean with its interval, labelled optimistic, and the trainer's finalist is the winner even
 * when it is not rank 1. For a pipeline trained without a search, the one row is the stored comparison with the flat
 * guess its trust verdict quotes, or null when the run stores none (not evaluated) — never a stand-in number.
 */
export interface MLLeaderboardEntryPayload {
  /** The experiment iteration (or training run) the row came from. */
  IterationID: string;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The row's score, as `score`; null when not measured. */
  Metric: number | null;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The model trained for the row: the one model of a build without a search, or a search's finalist (other candidates have none). */
  ModelID?: string;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** 1 for the best row. */
  rank?: number;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The algorithm's display name. */
  algorithm?: string;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The experiment's feature-set label. */
  featureSet?: string;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The score in `metricName`; null when not measured. */
  score?: number | null;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** Which metric `score` is (an inner-fold score such as `log-loss`, or the gain over the flat guess in a metric); null when not measured. */
  metricName?: string | null;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The lower bound of the inner-fold mean's interval; null when the row is not an inner-fold score. */
  innerLower?: number | null;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The upper bound of the inner-fold mean's interval; null when the row is not an inner-fold score. */
  innerUpper?: number | null;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** True for an inner-fold score: the search chose among these numbers, so they are optimistic. */
  optimistic?: boolean;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** The older lowercase spelling of `ModelID`. */
  modelId?: string;  // case-violation-ok-legacy-back-compat: artifact JSON key
  /** True only for the selected candidate, and only when it was measured. */
  isWinner?: boolean;  // case-violation-ok-legacy-back-compat: artifact JSON key
}

/** The training run's stored gate decision: what shipped (a trained model, a simple baseline, or nothing) and why. */
export interface BuildGateDecision {
  readonly Outcome: GateOutcome;
  /** The stored reason, in words. */
  readonly Reason: string;
}

/** The outcome of building a prediction from a plan. */
export interface BuildPredictionResult {
  /** Whether the build (pipeline create + train) succeeded. */
  success: boolean;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The created `MJ: ML Training Pipelines` id (present once the pipeline is created). */
  pipelineId?: string;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The trained `MJ: ML Models` id (present once training completes); null when the training run shipped no model. */
  modelId?: string | null;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The plain-language trust verdict: the training run's stored gate decision rendered as copy. */
  trust?: TrustVerdict;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** Whether the model was published into the business catalog. */
  published: boolean;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /**
   * True when the model was not published only because auto-publish was off: the lifecycle gate evaluated it to
   * Validated or KeepBaseline, so a person may ask the gate to publish it.
   */
  readyToPublish: boolean;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /**
   * When not published, the plain reason: "withheld: <the gate's recorded refusal>" for a build that publishes (§5.7
   * R4); for one that does not, the evaluated status, the gate's refusal of the evaluation, or the run's stored reason
   * when it shipped no model; else null.
   */
  heldReason: string | null;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** A clean error message when the build failed; else null. */
  errorMessage: string | null;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The trained model entity (present on successful build). */
  model?: MJMLModelEntity;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The created pipeline entity (present once pipeline is created). */
  pipeline?: MJMLTrainingPipelineEntity;  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The leaderboard of the build's one training run. */
  leaderboard?: MLLeaderboardEntryPayload[];  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The build's one training run (its ID and stored results), present once it trained: what the experiment report reads. */
  run?: { readonly ID: string; readonly ValidationResults: string | null };  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
  /** The training run's stored gate decision; absent when the build failed before a run stored one. */
  Gate?: BuildGateDecision;
  /** Structured warnings emitted during plan translation or training (e.g. dropped candidate features). */
  warnings?: FeatureStepWarning[];  // case-violation-ok-legacy-back-compat: existing camelCase build interface; its callers build object literals against it
}

/** One training of the build's pipeline: the engine's result, the leaderboard it produced and its stored gate decision. */
export interface BuildTraining {
  readonly Train: TrainModelResult;
  readonly Leaderboard: MLLeaderboardEntryPayload[];
  /** Null when the completed run stores no gate record. */
  readonly Gate: BuildGateDecision | null;
}

/** What the publish step of a build acts on. */
interface PublishInputs {
  /** The run's trained model, read back once the gate changed it. */
  readonly Model: MJMLModelEntity;
  /** The build's training run: what the lifecycle gate evaluates and the automated publisher publishes. */
  readonly TrainingRunID: string;
  /** Publish through the automated publisher (true) or evaluate only (false). */
  readonly AutoPublish: boolean;
  /** Who started the build — the agent run (`{ kind: 'agent', agentRunId }`) or the user: what the gate records. */
  readonly Initiator: Actor;
  readonly Provider: IMetadataProvider;
  readonly User: UserInfo;
}

/** Whether the build published its model and, when not, why. */
interface PublishResult {
  readonly published: boolean;  // case-violation-ok-legacy-back-compat: spread into BuildPredictionResult, whose members are camelCase
  readonly heldReason: string | null;  // case-violation-ok-legacy-back-compat: spread into BuildPredictionResult, whose members are camelCase
  readonly readyToPublish: boolean;  // case-violation-ok-legacy-back-compat: spread into BuildPredictionResult, whose members are camelCase
}

/** Deterministic builder: approved {@link ModelingPlanSpec} → pipeline + trained (+ maybe published) model. */
export class PredictiveStudioPipelineBuilder {
  /**
   * Build a prediction from an approved plan: create one pipeline, bind its Prediction Unit, train it — one search
   * over every approved experiment — and publish it through the gate's automated publisher when auto-publish is on
   * (else evaluate it). Every experiment's name and algorithm are checked before any row is written.
   * Never throws — returns a typed result with `success`/`errorMessage`.
   */
  public async Build(input: BuildPredictionInput): Promise<BuildPredictionResult> {
    const warnings: FeatureStepWarning[] = [];
    try {
      return await this.runBuild(input, warnings);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      LogError(`PredictiveStudioPipelineBuilder.build failed: ${errorMessage}`);
      return {
        success: false,
        published: false,
        readyToPublish: false,
        heldReason: null,
        errorMessage,
        warnings: warnings.length > 0 ? warnings : undefined,
      };
    }
  }

  /**
   * The build's steps — resolve the plan, save and bind the pipeline, train one search, then publish through the gate's
   * automated publisher (auto-publish on) or evaluate (off). Throws on any failure; the plan's feature-step warnings go into `warnings` first, so the failure
   * result {@link Build} returns still carries them.
   */
  protected async runBuild(input: BuildPredictionInput, warnings: FeatureStepWarning[]): Promise<BuildPredictionResult> {
    const { spec, provider, user, autoPublish = true, sidecarVersion = 'predictive-studio-agent', protocolPromotion = null } = input;
    const initiator: Actor = input.initiator || { kind: 'human', userId: user.ID };
    const config = ModelingPlanToPipelineConfig(spec);
    warnings.push(...PredictiveStudioPipelineBuilder.DistinctWarnings(config.warnings));
    const { Pipeline: pipeline, Candidates: candidates } = await this.createBoundPipeline(spec, config, provider, user);
    const training = await this.trainSearch(pipeline, candidates, sidecarVersion, { Draft: spec.ProtocolDraft, Promotion: protocolPromotion }, provider, user);
    const winnerWarning = await this.RecordSearchWinner(pipeline.ID, training, candidates, provider, user);
    if (winnerWarning !== null) {
      warnings.push({ FeatureName: 'Pipeline', Kind: 'search-winner', Reason: winnerWarning });
    }
    const model = training.Train.model;
    if (model === null) {
      const runOutcome = autoPublish ? await this.publishRun(training.Train.run.ID, initiator, provider, user) : null;
      return PredictiveStudioPipelineBuilder.heldWithoutModel(pipeline, training, warnings, runOutcome);
    }
    const { published, heldReason, readyToPublish } = await this.maybePublish({ Model: model, TrainingRunID: training.Train.run.ID, AutoPublish: autoPublish, Initiator: initiator, Provider: provider, User: user });
    const trust = TrustVerdicts.DeriveTrustVerdict({ ValidationResults: training.Train.run.ValidationResults, Lineage: model.Lineage });
    return {
      success: true, pipelineId: pipeline.ID, modelId: model.ID, model, pipeline, trust, published, readyToPublish, heldReason,
      errorMessage: null, leaderboard: training.Leaderboard, Gate: training.Gate || undefined,
      run: PredictiveStudioPipelineBuilder.runOf(training),
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  /** The warnings with one entry per feature and kind, first occurrence kept. */
  public static DistinctWarnings(warnings: readonly FeatureStepWarning[]): FeatureStepWarning[] {
    const seen = new Set<string>();
    return warnings.filter((w) => {
      const key = `${w.FeatureName}:${w.Kind}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * Checks every approved experiment's name and algorithm, then saves the pipeline and binds its Prediction Unit; no
   * row is written before the checks pass. Returns the saved pipeline and the search's candidates.
   */
  protected async createBoundPipeline(
    spec: ModelingPlanSpec, config: PipelineConfig, provider: IMetadataProvider, user: UserInfo,
  ): Promise<{ readonly Pipeline: MJMLTrainingPipelineEntity; readonly Candidates: readonly CandidateSpec[] }> {
    const entity = this.preparePipelineConfig(config, provider);
    const approved = PredictiveStudioPipelineBuilder.ApprovedExperiments(spec);
    const algorithms = await this.resolveAlgorithms([config.algorithmName, ...approved.map((e) => e.AlgorithmName)], config.problemType, provider, user);
    const candidates = PredictiveStudioPipelineBuilder.BuildCandidateSpecs(approved, algorithms);
    if (approved.some((e) => (e.FeatureSet || []).length > 0)) {
      LogStatus('PredictiveStudioPipelineBuilder: per-experiment feature sets are not candidates of one search; every candidate uses the pipeline feature schema.');
    }
    const pipeline = await this.savePipeline(config, entity, PredictiveStudioPipelineBuilder.algorithmOf(algorithms, config.algorithmName).ID, provider, user);
    await this.BindUnit(spec, pipeline, provider, user);
    return { Pipeline: pipeline, Candidates: candidates };
  }

  /**
   * The result of a build whose training run shipped no model (the gate decided `no-signal`, or kept the unit's existing
   * rule): built, not published, no model and no trust verdict (there is no model to judge). `runOutcome` is the
   * automated publisher's answer when the build published (auto-publish on): the held reason is its recorded refusal,
   * "withheld: <reason>" (the run-level record holds the run's stored reason, §5.7 R4); with auto-publish off nothing was
   * asked of the gate and the held reason is the run's stored reason.
   */
  private static heldWithoutModel(
    pipeline: MJMLTrainingPipelineEntity, training: BuildTraining, warnings: FeatureStepWarning[], runOutcome: PublishOutcome | EvaluateOutcome | null,
  ): BuildPredictionResult {
    const heldReason = runOutcome === null
      ? `Not published — the training run shipped no model: ${TrainingEngine.NoModelReason(training.Train)}`
      : PredictiveStudioPipelineBuilder.publishResultOf(runOutcome).heldReason;
    return {
      success: true, pipelineId: pipeline.ID, modelId: null, pipeline, published: false, readyToPublish: false,
      heldReason,
      errorMessage: null, leaderboard: training.Leaderboard, Gate: training.Gate || undefined,
      run: PredictiveStudioPipelineBuilder.runOf(training),
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  /** The build's training run as the experiment report reads it: its ID and its stored results. */
  private static runOf(training: BuildTraining): NonNullable<BuildPredictionResult['run']> {
    return { ID: training.Train.run.ID, ValidationResults: training.Train.run.ValidationResults };
  }

  /** A name as the tolerant matchers compare it: lower-case letters and digits only (`Random Forest` → `randomforest`). */
  private static normalizeName(s: string | null | undefined): string {
    return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  /** The plan's proposed experiments, highest priority (lowest `Priority`) first; ties keep plan order. */
  public static ApprovedExperiments(spec: ModelingPlanSpec): ProposedExperiment[] {
    return [...(spec.ProposedExperiments || [])]
      .sort((a, b) => (a.Priority || 0) - (b.Priority || 0))
      .map((e) => ({ ...e, AlgorithmName: e.AlgorithmName.trim() }));
  }

  /**
   * Every approved experiment becomes one candidate of the single search, in plan-priority order. A label a baseline
   * member uses (or one with the heuristic prefix) and a label used twice are refused, as is an algorithm name that
   * was not resolved. Hyperparameters keep their scalar values; nested objects are dropped.
   *
   * @throws Error naming the experiment
   */
  public static BuildCandidateSpecs(experiments: readonly ProposedExperiment[], algorithms: ReadonlyMap<string, ResolvedAlgorithm>): readonly CandidateSpec[] {
    const seen = new Set<string>();
    return experiments.map((e) => {
      if (RESERVED_CANDIDATE_NAMES.includes(e.Label) || e.Label.startsWith(RESERVED_CANDIDATE_PREFIX)) {
        throw new Error(`Experiment label '${e.Label}' is reserved for a baseline member; rename the experiment.`);
      }
      if (seen.has(e.Label)) throw new Error(`Experiment label '${e.Label}' is used by two experiments; every candidate of a search needs its own name.`);
      seen.add(e.Label);
      const algorithm = PredictiveStudioPipelineBuilder.algorithmOf(algorithms, e.AlgorithmName);
      return { name: e.Label, algorithmId: algorithm.ID, driverKey: algorithm.DriverClass, hyperparameters: PredictiveStudioPipelineBuilder.scalarHyperparameters(e.Hyperparameters) };
    });
  }

  /**
   * The `MJ: ML Algorithms` row an algorithm name means. Tolerant of LLM naming variation: the display `Name` or the
   * `DriverClass` matches case- and separator-insensitively, common short names (`rf`, `xgb`, `linear`, …) are read as
   * the algorithm they name, and sklearn-style suffixes (`Regressor`, `Classifier`) are stripped only when the full
   * normalized name has no match. When `problemType` is provided, rows whose comma-separated `ProblemTypes` lacks it
   * are excluded before matching. Two different rows that both match are refused rather than one being picked.
   *
   * @throws Error listing the available algorithms when nothing matches, or naming both rows when two match
   */
  public static MatchAlgorithm(algorithmName: string, rows: readonly AlgorithmRow[], problemType?: string): ResolvedAlgorithm {
    const normalizedProblemType = problemType?.trim().toLowerCase();
    const eligible = normalizedProblemType
      ? rows.filter((a) =>
          (a.ProblemTypes || '')
            .split(',')
            .map((p) => p.trim().toLowerCase())
            .includes(normalizedProblemType),
        )
      : rows;
    const normalized = PredictiveStudioPipelineBuilder.normalizeName(algorithmName);
    const want = ALGORITHM_ALIASES[normalized] || normalized;
    let matches = PredictiveStudioPipelineBuilder.findMatchingAlgorithms(want, eligible);
    if (matches.length === 0) {
      const stripped = normalized.replace(/(regressor|classifier)$/, '');
      if (stripped.length > 0 && stripped !== normalized) {
        matches = PredictiveStudioPipelineBuilder.findMatchingAlgorithms(ALGORITHM_ALIASES[stripped] || stripped, eligible);
      }
    }
    if (matches.length === 0) {
      const available = eligible.map((a) => a.Name).join(', ');
      const scope = normalizedProblemType ? ` for problem type '${problemType}'` : '';
      throw new Error(`Algorithm '${algorithmName}' was not found in MJ: ML Algorithms${scope}. Available: ${available || '(none)'}.`);
    }
    if (matches.length > 1) {
      const named = matches.map((a) => `'${a.Name}' (${a.DriverClass}, ${NormalizeUUID(a.ID)})`).join(' and ');
      throw new Error(`Algorithm '${algorithmName}' matches more than one MJ: ML Algorithms row: ${named}; name the algorithm by one of them.`);
    }
    return { ID: matches[0].ID, DriverClass: matches[0].DriverClass };
  }

  /** Rows whose normalized `Name` or `DriverClass` equals `want`. */
  private static findMatchingAlgorithms(want: string, rows: readonly AlgorithmRow[]): AlgorithmRow[] {
    return rows.filter(
      (a) =>
        PredictiveStudioPipelineBuilder.normalizeName(a.Name) === want ||
        PredictiveStudioPipelineBuilder.normalizeName(a.DriverClass) === want,
    );
  }

  /** The resolved algorithm of a name, which {@link resolveAlgorithms} resolved before any row was written. */
  private static algorithmOf(algorithms: ReadonlyMap<string, ResolvedAlgorithm>, name: string): ResolvedAlgorithm {
    const algorithm = algorithms.get(name);
    if (algorithm === undefined) throw new Error(`Algorithm '${name}' was not resolved.`);
    return algorithm;
  }

  /** A plan experiment's hyperparameters as candidate values: scalars and null kept, nested objects and arrays dropped. */
  private static scalarHyperparameters(raw: Record<string, unknown> | undefined): Record<string, HyperparameterValue> {
    const hyperparameters: Record<string, HyperparameterValue> = {};
    for (const [key, value] of Object.entries(raw || {})) {
      if (PredictiveStudioPipelineBuilder.isHyperparameterValue(value)) hyperparameters[key] = value;
    }
    return hyperparameters;
  }

  /** A scalar or null: the values a candidate's hyperparameter can hold. */
  private static isHyperparameterValue(value: unknown): value is HyperparameterValue {
    return value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
  }

  /**
   * Bind version 1 of the pipeline's Prediction Unit right after the pipeline is saved; its search protocol is bound
   * later, for every candidate. An approved plan's `UnitDraft` (validated by the Draft Prediction Unit Action, D5-25) is
   * saved as unit version 1 and bound ({@link bindDraftUnit}); a plan without one gets the unit the pipeline migration
   * maps from the columns the plan wrote ({@link bindMigratedUnit}), exactly as before drafts existed. Either way a
   * pipeline that gets no unit is deleted: no pipeline trains without a unit, and the build leaves no unit-less Draft.
   *
   * @throws Error naming why the pipeline gets no unit (and the pipeline's ID when deleting it failed)
   */
  protected async BindUnit(spec: ModelingPlanSpec, pipeline: MJMLTrainingPipelineEntity, provider: IMetadataProvider, user: UserInfo): Promise<void> {
    const reason = spec.UnitDraft ? await PredictiveStudioPipelineBuilder.bindDraftUnit(spec.UnitDraft, pipeline, provider, user) : await PredictiveStudioPipelineBuilder.bindMigratedUnit(pipeline, provider, user);
    if (reason === null) return;
    const id = pipeline.ID;
    if (await pipeline.Delete()) throw new Error(`The pipeline gets no Prediction Unit, so it cannot train and was not kept: ${reason}`);
    throw new Error(`The pipeline gets no Prediction Unit, so it cannot train (${reason}); deleting pipeline ${id} failed: ${pipeline.LatestResult?.CompleteMessage || 'Delete() returned false'}`);
  }

  /** The migration's mapping of the plan's columns to unit version 1, bound; null when bound, else the mapping's reason. */
  private static async bindMigratedUnit(pipeline: MJMLTrainingPipelineEntity, provider: IMetadataProvider, user: UserInfo): Promise<string | null> {
    const deps: MigrationDeps = { Provider: provider, User: user, EntityFactory: new MetadataEntityFactory(provider), Today: UtcDay.UtcDayIso(new Date()) };
    const bound = await PipelineMigration.BindMigratedUnit(pipeline, deps);
    return bound.Ok === true ? null : bound.Reason;
  }

  /**
   * Saves the approved draft as unit version 1 (`PredictionUnitVersioning.CreatePredictionUnitV1`) and binds it
   * (`RunViewPredictionUnitStore.ApplyUnitToPipeline`); a unit decided on a column carries the as-of the plan's
   * `AsOfStrategy` would have, so the pipeline's is reset to none. Null when bound; else the reason, with the unit
   * deleted again so nothing points at a unit no pipeline uses.
   */
  private static async bindDraftUnit(draft: UnitDraft, pipeline: MJMLTrainingPipelineEntity, provider: IMetadataProvider, user: UserInfo): Promise<string | null> {
    const row = await PredictionUnitVersioning.CreatePredictionUnitV1(draft, BUILDER_ACTOR, new MetadataEntityFactory(provider), user);
    const parsed = PredictionUnit.ParsePredictionUnitRow(row);
    if (parsed.Ok === false) return PredictiveStudioPipelineBuilder.undoUnit(row, `the drafted unit does not parse: ${parsed.Errors.join('; ')}`);
    RunViewPredictionUnitStore.ApplyUnitToPipeline(pipeline, row.ID, parsed.Value, new ProviderAssemblyMetadata(provider));
    if (draft.UnitRows.kind === 'grain' && draft.UnitRows.decisionDate.kind !== 'fixed') pipeline.AsOfStrategy = JSON.stringify({ Mode: 'none' });
    if (await pipeline.Save()) return null;
    return PredictiveStudioPipelineBuilder.undoUnit(row, `binding the drafted unit: ${pipeline.LatestResult?.CompleteMessage || 'save failed'}`);
  }

  /** Deletes a unit the build just saved after a later step failed; the reason names both failures when the delete fails too. */
  private static async undoUnit(row: MJMLPredictionUnitEntity, reason: string): Promise<string> {
    if (await row.Delete()) return reason;
    return `${reason}; deleting the unbound Prediction Unit ${row.ID} also failed: ${row.LatestResult?.CompleteMessage || 'delete failed'}`;
  }

  /**
   * Train a pipeline with a Prediction Unit: bind its Evaluation Protocol (before the run row: the template with the
   * approved draft's non-guard members and the caller's promotion setting over it), run ONE search over every
   * candidate, and read the leaderboard from the stored inner-fold scores and the gate decision from the stored record.
   */
  private async trainSearch(
    pipeline: MJMLTrainingPipelineEntity, candidates: readonly CandidateSpec[], sidecarVersion: string, protocol: { readonly Draft: ProtocolDraftMembers | undefined; readonly Promotion: ProtocolPromotionSetting | null },
    provider: IMetadataProvider, user: UserInfo,
  ): Promise<BuildTraining> {
    await this.ensureProtocol(pipeline, candidates.length, protocol.Draft, protocol.Promotion, provider, user);
    const train = await TrainingDelegation.TrainModelViaEngine({ pipelineId: pipeline.ID, candidates, sidecarVersion }, provider, user);
    return { Train: train, ...PredictiveStudioPipelineBuilder.searchResults(train) };
  }

  /**
   * A search's leaderboard from the run's stored trainer result: every candidate best-first by inner-fold mean with its
   * interval, each optimistic, the trainer's finalist the winner. The finalist's row links the model only when the gate
   * shipped the finalist; a kept baseline member's model, or no model, links no candidate row. With it, the stored
   * gate decision (outcome and reason), so a reader of the leaderboard knows whether the finalist shipped.
   *
   * @throws Error when the completed run stores no trainer result
   */
  private static searchResults(train: TrainModelResult): Pick<BuildTraining, 'Leaderboard' | 'Gate'> {
    const results = TrainingRunResultsParser.ParseTrainingRunResults(train.run.ValidationResults);
    if (!results.Ok || results.Value.status !== 'completed' || results.Value.trainer === null) {
      throw new Error(`Training run ${train.run.ID} completed without a stored trainer result; its search has no leaderboard.`);
    }
    const trainer = results.Value.trainer;
    const gate = results.Value.gate;
    const finalistModelId = train.model !== null && gate !== null && gate.decision.outcome === 'model' ? train.model.ID : undefined;
    const leaderboard = InnerScoreSelection.LeaderboardFromInnerScores(trainer.innerScores, trainer.finalist).map((row) => ({
      IterationID: train.run.ID, Metric: row.Mean, ModelID: row.IsFinalist ? finalistModelId : undefined, rank: row.Rank, algorithm: row.Candidate,
      featureSet: 'Pipeline feature set', score: row.Mean, metricName: row.Metric, innerLower: row.Lower, innerUpper: row.Upper,
      optimistic: row.Optimistic, modelId: row.IsFinalist ? finalistModelId : undefined, isWinner: row.IsFinalist,
    }));
    return { Leaderboard: leaderboard, Gate: gate === null ? null : { Outcome: gate.decision.outcome, Reason: gate.reason.text } };
  }

  /**
   * Records the search winner (`AlgorithmID` and `Hyperparameters`) onto a freshly loaded pipeline row so future
   * retrains run the winning candidate rather than the plan's primary algorithm. Writes only when the gate decision
   * outcome is `model` and the finalist matches a candidate by `name`; skips `Save()` when both already match.
   *
   * @returns a warning message if the pipeline could not be loaded or saved, otherwise `null`
   */
  protected async RecordSearchWinner(
    pipelineId: string,
    training: BuildTraining,
    candidates: readonly CandidateSpec[],
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<string | null> {
    const results = TrainingRunResultsParser.ParseTrainingRunResults(training.Train.run.ValidationResults);
    if (!results.Ok || results.Value.status !== 'completed' || results.Value.trainer === null || results.Value.gate === null) {
      return null;
    }
    if (results.Value.gate.decision.outcome !== 'model') {
      return null;
    }
    const finalist = results.Value.trainer.finalist;
    const winner = candidates.find((c) => c.name === finalist);
    if (!winner) {
      return null;
    }
    const pipeline = await provider.GetEntityObject<MJMLTrainingPipelineEntity>('MJ: ML Training Pipelines', user);
    if (!(await pipeline.Load(pipelineId))) {
      return pipeline.LatestResult?.CompleteMessage || `Failed to load pipeline ${pipelineId} to record search winner.`;
    }
    if (UUIDsEqual(pipeline.AlgorithmID, winner.algorithmId) && PredictiveStudioPipelineBuilder.hyperparametersEqual(pipeline.Hyperparameters, winner.hyperparameters)) {
      return null;
    }
    pipeline.AlgorithmID = winner.algorithmId;
    pipeline.Hyperparameters = JSON.stringify(winner.hyperparameters);
    if (await pipeline.Save()) {
      return null;
    }
    return pipeline.LatestResult?.CompleteMessage || `Failed to save search winner on pipeline ${pipelineId}.`;
  }

  /** True when the pipeline's stored Hyperparameters JSON represents the exact same key-value entries as `target`. */
  private static hyperparametersEqual(storedJson: string | null, target: Readonly<Record<string, HyperparameterValue>>): boolean {
    const raw = storedJson && storedJson.trim().length > 0 ? storedJson : '{}';
    const parsed = JsonParse.ParseJsonText(raw, 'Hyperparameters');
    if (!parsed.Ok || !JsonParse.IsJsonObject(parsed.Value)) return false;
    const stored = parsed.Value;
    const targetKeys = Object.keys(target);
    if (Object.keys(stored).length !== targetKeys.length) return false;
    return targetKeys.every((key) => Object.prototype.hasOwnProperty.call(stored, key) && stored[key] === target[key]);
  }

  /**
   * Resolve each distinct algorithm name once over one read of `MJ: ML Algorithms` (keys are the names as written in
   * the plan), filtered to `problemType`, so a bad or incompatible name fails before any row is written.
   */
  private async resolveAlgorithms(names: readonly string[], problemType: string, provider: IMetadataProvider, user: UserInfo): Promise<ReadonlyMap<string, ResolvedAlgorithm>> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<AlgorithmRow>({ EntityName: 'MJ: ML Algorithms', Fields: ['ID', 'Name', 'DriverClass', 'ProblemTypes'], ResultType: 'simple' }, user);
    if (!res.Success) throw new Error(`Loading MJ: ML Algorithms failed: ${res.ErrorMessage}`);
    return new Map([...new Set(names)].map((name) => [name, PredictiveStudioPipelineBuilder.MatchAlgorithm(name, res.Results, problemType)] as const));
  }

  /**
   * Bind version 1 of an Evaluation Protocol when the pipeline has none — always before the first candidate trains, so
   * the protocol row precedes the run row ({@link BindProtocol}).
   */
  private async ensureProtocol(
    pipeline: MJMLTrainingPipelineEntity, candidates: number, draft: ProtocolDraftMembers | undefined, promotion: ProtocolPromotionSetting | null, provider: IMetadataProvider, user: UserInfo,
  ): Promise<void> {
    if (pipeline.EvaluationProtocolID) return;
    const unitRow = await provider.GetEntityObject<MJMLPredictionUnitEntity>('MJ: ML Prediction Units', user);
    if (!pipeline.PredictionUnitID || !(await unitRow.Load(pipeline.PredictionUnitID))) throw new Error(`Prediction Unit ${pipeline.PredictionUnitID || '(none)'} not found.`);
    const parsed = PredictionUnit.ParsePredictionUnitRow(unitRow);
    if (parsed.Ok === false) throw new Error(`Prediction Unit cannot be read: ${parsed.Errors.join('; ')}`);
    await this.BindProtocol(pipeline, parsed.Value, draft, candidates, promotion, provider, user);
  }

  /**
   * Saves and binds protocol version 1 for `unit`: the default protocol (the unit's default holdout,
   * {@link ProtocolDefaults}) with the approved draft's non-guard members over it and the caller's promotion setting
   * over that ({@link ProtocolDraftFor}), before the version is saved (versions are immutable).
   */
  protected async BindProtocol(
    pipeline: MJMLTrainingPipelineEntity, unit: PredictionUnitSpec, draft: ProtocolDraftMembers | undefined, candidates: number, promotion: ProtocolPromotionSetting | null,
    provider: IMetadataProvider, user: UserInfo,
  ): Promise<void> {
    const holdout = await ProtocolDefaults.DefaultHoldoutFor(unit, { DataAccess: new RunViewDataAccess(user, provider), Metadata: new ProviderAssemblyMetadata(provider), Now: new Date() });
    const defaults = EvaluationProtocolRules.DefaultEvaluationProtocolDraft({ Unit: unit, Holdout: holdout, Candidates: candidates, Seed: ProtocolDefaults.DEFAULT_SEED, Name: `${pipeline.Name} — protocol` });
    const row = await EvaluationProtocolVersioning.CreateEvaluationProtocolV1(PredictiveStudioPipelineBuilder.ProtocolDraftFor(defaults, draft, promotion), BUILDER_ACTOR, new MetadataEntityFactory(provider), user);
    pipeline.EvaluationProtocolID = row.ID;
    if (!(await pipeline.Save())) throw new Error(`Binding the Evaluation Protocol failed: ${pipeline.LatestResult?.CompleteMessage || 'unknown error'}`);
  }

  /**
   * The protocol a build binds: the template (`defaults`), the approved draft's non-guard members over it, then the
   * caller's promotion setting. Guard members always come from the template: a guard member in `draft` (a hand-edited
   * payload) is ignored, never applied (D5-25, PR 3's `'non-agent'` rule).
   */
  public static ProtocolDraftFor(defaults: EvaluationProtocolDraft, draft: ProtocolDraftMembers | undefined, promotion: ProtocolPromotionSetting | null): EvaluationProtocolDraft {
    const members: ProtocolDraftMembers = {};
    for (const [key, value] of Object.entries(draft || {})) {
      if (value !== undefined && !(GUARD_FIELDS as readonly string[]).includes(key) && key in defaults) Object.assign(members, { [key]: value });
    }
    const merged: EvaluationProtocolDraft = { ...defaults, ...members };
    return promotion === null ? merged : { ...merged, promotion: { ...defaults.promotion, ...promotion } };
  }

  /**
   * Validate the whole plan against real metadata BEFORE any row is written or anything trains — so an invalid plan
   * (bad entity / target / feature) fails fast with an actionable message and leaves no orphan pipeline or run rows
   * behind — and canonicalize its names (and fill `KeyField` on one-hop selects). Returns the target entity.
   */
  protected preparePipelineConfig(config: PipelineConfig, provider: IMetadataProvider): EntityInfo {
    const entity = PredictiveStudioPipelineBuilder.ResolveEntity(config.targetEntityName, provider);
    if (!entity) {
      throw new Error(`Target entity '${config.targetEntityName}' was not found in metadata. The plan must reference a real entity.`);
    }
    // Canonicalize target entity name so all downstream steps (FeatureAssembly, TrainingEngine, RunView) find it
    config.targetEntityName = entity.Name;

    // Canonicalize any source bindings referencing target entity view or aliases
    for (const sb of config.sourceBindings || []) {
      if (UUIDsEqual(PredictiveStudioPipelineBuilder.ResolveEntity(sb.Ref, provider)?.ID, entity.ID)) {
        sb.Ref = entity.Name;
      }
    }

    // Resolve off-target select steps: drop Entity/KeyField on target aliases, or fill canonical Entity and KeyField for one-hop selects.
    for (const s of config.featureSteps?.Steps || []) {
      if (s.Kind !== 'select' || !s.Entity) continue;
      const related = PredictiveStudioPipelineBuilder.ResolveEntity(s.Entity, provider);
      if (!related) continue;
      if (UUIDsEqual(related.ID, entity.ID)) {
        delete s.Entity;
        delete s.KeyField;
      } else {
        s.Entity = related.Name;
        if (!s.KeyField) {
          const keyField = PlanMetadataValidator.OneHopKeyField(entity, related);
          if (keyField) s.KeyField = keyField;
        }
      }
    }

    // Sanitize leakage guard deny fields against real entity schema
    this.sanitizeLeakageGuard(config, entity, provider);
    this.validatePlanFields(config, entity, provider);
    return entity;
  }

  /** Create + save the `MJ: ML Training Pipelines` row from the validated config. */
  private async savePipeline(config: PipelineConfig, entity: EntityInfo, algorithmId: string, provider: IMetadataProvider, user: UserInfo): Promise<MJMLTrainingPipelineEntity> {
    const pipeline = await provider.GetEntityObject<MJMLTrainingPipelineEntity>('MJ: ML Training Pipelines', user);
    pipeline.NewRecord();
    pipeline.Name = config.name;
    pipeline.Description = config.description;
    pipeline.Version = 1;
    pipeline.Status = 'Draft';
    pipeline.TargetEntityID = entity.ID;
    pipeline.TargetVariable = config.targetVariable;
    pipeline.ProblemType = config.problemType;
    pipeline.AlgorithmID = algorithmId;
    pipeline.SourceBindings = JSON.stringify(config.sourceBindings);
    pipeline.FeatureSteps = JSON.stringify(config.featureSteps);
    pipeline.AsOfStrategy = JSON.stringify(config.asOf);
    pipeline.LeakageGuard = JSON.stringify(config.leakageGuard);
    pipeline.ValidationStrategy = JSON.stringify(config.validation);
    if (!(await pipeline.Save())) {
      throw new Error(`Failed to create training pipeline: ${pipeline.LatestResult?.CompleteMessage || 'unknown error'}`);
    }
    return pipeline;
  }

  /**
   * Ensure LeakageGuard.DenyFields entries exist as real columns on the target entity or bound sources,
   * mapping common synonyms (e.g. EndTime -> CompletedAt) and omitting non-existent column names that
   * would fail server validation with a false-alarm typo error.
   */
  private sanitizeLeakageGuard(config: PipelineConfig, entity: EntityInfo, provider: IMetadataProvider): void {
    if (!config.leakageGuard?.DenyFields || !Array.isArray(config.leakageGuard.DenyFields)) {
      return;
    }

    const fieldMap = new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f.Name]));
    const aliases: Record<string, string> = {
      endtime: 'completedat',
      enddate: 'completedat',
      finishedat: 'completedat',
    };

    const validDenyFields: string[] = [];
    for (const entry of config.leakageGuard.DenyFields) {
      const lower = entry.trim().toLowerCase();
      const canonical = fieldMap.get(lower) || fieldMap.get(aliases[lower] || '');
      if (canonical !== undefined) {
        validDenyFields.push(canonical);
      } else {
        // Check if field exists on any other bound source entity
        let foundOnBoundSource = false;
        for (const sb of config.sourceBindings || []) {
          if (sb.Kind === 'Entity') {
            const srcEntity = PredictiveStudioPipelineBuilder.ResolveEntity(sb.Ref, provider);
            if (srcEntity?.Fields.some((f) => f.Name.toLowerCase() === lower)) {
              foundOnBoundSource = true;
              break;
            }
          }
        }
        if (foundOnBoundSource) {
          validDenyFields.push(entry);
        }
      }
    }
    config.leakageGuard.DenyFields = validDenyFields;
  }

  /**
   * Validate that the plan's target variable, `select` steps (target and one-hop keyed), and `onehot` columns
   * actually exist against real metadata — throwing a single actionable error (with a sample of the real field names)
   * when they don't. Also canonicalizes casing to match the real field names on each entity.
   */
  protected validatePlanFields(config: PipelineConfig, entity: EntityInfo, provider: IMetadataProvider): void {
    const fieldMap = new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f.Name]));
    const missing: string[] = [];
    if (config.targetVariable) {
      const canonicalTarget = fieldMap.get(config.targetVariable.toLowerCase());
      if (canonicalTarget) {
        config.targetVariable = canonicalTarget;
      } else {
        missing.push(`target field '${config.targetVariable}'`);
      }
    }
    const selectedColumns = new Map<string, string>();
    const selectedBy = new Map<string, string>();
    const steps = config.featureSteps?.Steps || [];
    for (const s of steps) {
      if (s.Kind !== 'select') continue;
      for (const col of PredictiveStudioPipelineBuilder.validateSelectStep(s, entity, fieldMap, provider, missing)) {
        PredictiveStudioPipelineBuilder.recordSelectedColumn(col, s, selectedColumns, selectedBy, missing);
      }
    }
    for (const s of steps) {
      if (s.Kind === 'onehot' && typeof s.Column === 'string') {
        const canonical = selectedColumns.get(s.Column.toLowerCase());
        if (canonical) {
          s.Column = canonical;
        } else {
          missing.push(`feature '${s.Column}'`);
        }
      }
    }
    if (missing.length > 0) {
      const available = entity.Fields.map((f) => f.Name).slice(0, 25).join(', ');
      throw new Error(
        `The plan references field(s) that don't exist on '${entity.Name}': ${missing.join(', ')}. Available fields include: ${available}.`,
      );
    }
  }

  /**
   * Records one selected column. Feature columns are named by column alone, so the same name selected through two
   * different selects (two keys to one entity, or a related column named like a target column) would collapse into one
   * feature column; that is refused, naming both, rather than silently reading one of them (F-026).
   */
  private static recordSelectedColumn(
    col: string,
    step: Extract<FeatureStep, { Kind: 'select' }>,
    selectedColumns: Map<string, string>,
    selectedBy: Map<string, string>,
    missing: string[],
  ): void {
    const key = col.toLowerCase();
    const origin = step.Entity && step.KeyField ? `${step.Entity} through ${step.KeyField}` : 'the target';
    const earlier = selectedBy.get(key);
    if (earlier !== undefined && earlier.toLowerCase() !== origin.toLowerCase()) {
      missing.push(`a distinct name for '${col}' (selected from ${earlier} and from ${origin})`);
      return;
    }
    selectedColumns.set(key, col);
    selectedBy.set(key, origin);
  }

  /** Validate one `select` step against the target (or its one-hop related entity and `KeyField`), returning canonicalized valid columns. */
  private static validateSelectStep(
    step: Extract<FeatureStep, { Kind: 'select' }>,
    target: EntityInfo,
    targetFieldMap: ReadonlyMap<string, string>,
    provider: IMetadataProvider,
    missing: string[],
  ): string[] {
    if (!step.Entity) {
      return PredictiveStudioPipelineBuilder.resolveSelectColumns(step, targetFieldMap, null, missing);
    }
    const related = PredictiveStudioPipelineBuilder.ResolveEntity(step.Entity, provider);
    if (!related) {
      missing.push(`entity '${step.Entity}'`);
      return [];
    }
    if (UUIDsEqual(related.ID, target.ID)) {
      return PredictiveStudioPipelineBuilder.resolveSelectColumns(step, targetFieldMap, null, missing);
    }
    if (!step.KeyField) {
      missing.push(`key field for '${related.Name}'`);
    } else {
      // The key must be a target foreign key to this entity, or the join reads another entity's rows (F-026).
      const canonicalKey = PlanMetadataValidator.NamedKeyField(target, related, step.KeyField);
      if (canonicalKey) {
        step.KeyField = canonicalKey;
      } else {
        missing.push(targetFieldMap.has(step.KeyField.toLowerCase())
          ? `key field '${step.KeyField}' (not a foreign key to '${related.Name}')`
          : `key field '${step.KeyField}'`);
      }
    }
    const relatedFieldMap = new Map(related.Fields.map((f) => [f.Name.toLowerCase(), f.Name]));
    return PredictiveStudioPipelineBuilder.resolveSelectColumns(step, relatedFieldMap, related.Name, missing);
  }

  /** Canonicalize `step.Columns` against `fieldMap`, recording missing columns and returning valid canonical names. */
  private static resolveSelectColumns(
    step: Extract<FeatureStep, { Kind: 'select' }>,
    fieldMap: ReadonlyMap<string, string>,
    entityLabel: string | null,
    missing: string[],
  ): string[] {
    if (!Array.isArray(step.Columns)) return [];
    const valid: string[] = [];
    step.Columns = step.Columns.map((c) => {
      const canonical = fieldMap.get(c.toLowerCase());
      if (canonical) {
        valid.push(canonical);
        return canonical;
      }
      missing.push(entityLabel ? `feature '${c}' on '${entityLabel}'` : `feature '${c}'`);
      return c;
    });
    return valid;
  }

  /**
   * Take the trained model as far as the build may. With auto-publish on, the run goes through the gate's automated
   * publisher ({@link publishRun}): the gate's stored decision, the leakage audit, the calibration hold and the
   * protocol's publish rules decide, and the result is "published" or "withheld: <the recorded refusal>"
   * ({@link publishResultOf}). With auto-publish off the model is evaluated only ({@link evaluateThroughGate}). The model
   * is read back afterwards, so the build reports the status and `StatusReason` the gate wrote.
   */
  private async maybePublish(p: PublishInputs): Promise<PublishResult> {
    if (!p.AutoPublish) return this.evaluateThroughGate(p);
    const outcome = await this.publishRun(p.TrainingRunID, p.Initiator, p.Provider, p.User);
    await PredictiveStudioPipelineBuilder.reloadModel(p.Model);
    return PredictiveStudioPipelineBuilder.publishResultOf(outcome);
  }

  /**
   * The build's one automated publish (`AutomatedPublisher.EvaluateAndPublish`) over the build's lifecycle gate, as the
   * build's user and provider, with the build's initiator recorded. For a run that shipped no model, Evaluate writes the
   * run's one run-level refusal record with the stored reason and the publisher notifies the initiator's user. A thrown
   * gate error is not caught here: it fails the build.
   */
  private async publishRun(trainingRunId: string, initiator: Actor, provider: IMetadataProvider, user: UserInfo): Promise<PublishOutcome | EvaluateOutcome> {
    const ctx = GateContexts.ForRequest({ ContextUser: user, Provider: provider });
    return this.CreateAutomatedPublisher(this.CreateLifecycleGate()).EvaluateAndPublish(trainingRunId, initiator, ctx);
  }

  /**
   * The build's publish result from the automated publisher's outcome (§5.7 R4 (c)): `published` and
   * `already-published` (a retried build) are published; every other outcome is withheld, "withheld: " followed by the
   * gate's refusal in plain words (`GateRefusals.Describe`) — a withheld publish, a model-level Evaluate refusal, or a
   * run-level outcome of a run with no model. Never ready to publish: the automated attempt was the publish. Pure.
   */
  private static publishResultOf(outcome: PublishOutcome | EvaluateOutcome): PublishResult {
    switch (outcome.Kind) {
      case 'published':
      case 'already-published':
        return { published: true, heldReason: null, readyToPublish: false };
      case 'withheld':
      case 'refused':
        return { published: false, heldReason: `withheld: ${GateRefusals.Describe(outcome.Refusal)}`, readyToPublish: false };
      case 'run-recorded':
        return { published: false, heldReason: `withheld: the training run has no model to publish. ${GateRefusals.Describe(outcome.Refusal)}`, readyToPublish: false };
      case 'evaluated':
        return { published: false, heldReason: `withheld: the model was evaluated to ${outcome.To} and not published.`, readyToPublish: false };
      default:
        return PredictiveStudioPipelineBuilder.unhandledOutcome(outcome);
    }
  }

  /**
   * The compile-time exhaustiveness guard of {@link publishResultOf}: Engine compiles without `strictNullChecks`, so a
   * switch that misses a new outcome kind would otherwise return `undefined` silently. Unreachable at run time; a call
   * that type-checks names a kind the build does not handle, which is a programming error, so it throws.
   */
  private static unhandledOutcome(outcome: never): never {
    throw new Error(`Predictive Studio pipeline builder: the automated publisher returned an outcome this build does not handle`);
  }

  /**
   * The held reason of a model the build evaluated to Validated without publishing it (auto-publish off): it clears the
   * bar to publish and waits for a person. (The name is the earlier one, when such a model stayed in Draft.)
   */
  public static readonly KeptInDraftReason = 'Evaluated to Validated through the lifecycle gate — it clears the bar to publish. Open Models → Model Registry and click Publish.';

  /**
   * The held reason of a model the build evaluated, naming the status the lifecycle gate moved it to (nothing publishes
   * it): `Validated` clears the bar to publish ({@link KeptInDraftReason}); `KeepBaseline` means the gate kept the simple
   * baseline, with the stored decision's reason (the `StatusReason` the gate wrote).
   */
  public static EvaluatedReason(to: Extract<MJMLModelEntity['Status'], 'Validated' | 'KeepBaseline'>, storedReason: string | null): string {
    if (to === 'Validated') return PredictiveStudioPipelineBuilder.KeptInDraftReason;
    const why = storedReason && storedReason.trim().length > 0 ? ` ${storedReason.trim()}` : '';
    return `Evaluated to KeepBaseline through the lifecycle gate — the gate kept the simple baseline.${why} Open Models → Model Registry and click Publish to publish it anyway.`;
  }

  /**
   * Evaluate the build's training run through the lifecycle gate (`Evaluate({ trainingRunId })`), auto-publish off:
   * Draft → Validated or KeepBaseline as the run's stored gate decision says, the build's initiator recorded, and ready
   * for a person to publish. A refusal (a calibration hold, a decision that ships nothing) holds the model at Draft with
   * the gate's reason. The gate saves its own copy of the row, so the returned model is reloaded once it moved.
   */
  private async evaluateThroughGate(p: PublishInputs): Promise<PublishResult> {
    const ctx = GateContexts.ForRequest({ ContextUser: p.User, Provider: p.Provider });
    const outcome = await this.CreateLifecycleGate().Evaluate({ trainingRunId: p.TrainingRunID }, p.Initiator, ctx);
    if (outcome.Kind !== 'evaluated') {
      return { published: false, heldReason: `Not evaluated — the lifecycle gate refused: ${GateRefusals.Describe(outcome.Refusal)}`, readyToPublish: false };
    }
    await PredictiveStudioPipelineBuilder.reloadModel(p.Model);
    return { published: false, heldReason: PredictiveStudioPipelineBuilder.EvaluatedReason(outcome.To, p.Model.StatusReason), readyToPublish: true };
  }

  /** Read the model row back after the gate changed it; a failed read is logged (the gate's change itself succeeded). */
  private static async reloadModel(model: MJMLModelEntity): Promise<void> {
    if (!(await model.Load(model.ID))) {
      LogError(`PredictiveStudioPipelineBuilder: model ${model.ID} was changed by the lifecycle gate but could not be read back: ${model.LatestResult?.CompleteMessage || 'unknown error'}`);
    }
  }

  /** The lifecycle gate the build evaluates and publishes through (production: {@link LifecycleGate}). Overridable so tests inject one. */
  protected CreateLifecycleGate(): LifecycleGate {
    return new LifecycleGate();
  }

  /**
   * The automated publisher a build that publishes goes through, over the build's gate (production:
   * {@link AutomatedPublisher} with its production notifications). Overridable so tests inject one.
   */
  protected CreateAutomatedPublisher(gate: LifecycleGate): AutomatedPublisher {
    return new AutomatedPublisher(gate);
  }

  /**
   * Resolve an entity identifier to an `EntityInfo`. Tolerant of LLM variations:
   * matches entity Name (e.g. 'MJ: AI Prompt Runs'), BaseView ('vwAIPromptRuns'),
   * BaseTable ('AIPromptRun'), schema prefixes ('__mj.vwAIPromptRuns'), and name without
   * app prefix ('AI Prompt Runs'). Reads only the provider's entity lookup and entity list.
   */
  public static ResolveEntity(nameOrView: string, provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>): EntityInfo | undefined {
    if (!nameOrView) return undefined;
    const direct = provider.EntityByName(nameOrView);
    if (direct) return direct;

    const trimmed = nameOrView.trim().toLowerCase();
    const normalizedTarget = PredictiveStudioPipelineBuilder.normalizeName(nameOrView);

    for (const e of provider.Entities) {
      if (e.Name.trim().toLowerCase() === trimmed) return e;
      if (e.BaseView && e.BaseView.trim().toLowerCase() === trimmed) return e;
      if (e.BaseTable && e.BaseTable.trim().toLowerCase() === trimmed) return e;

      if (e.SchemaName && e.BaseView && `${e.SchemaName}.${e.BaseView}`.trim().toLowerCase() === trimmed) return e;
      if (e.SchemaName && e.BaseTable && `${e.SchemaName}.${e.BaseTable}`.trim().toLowerCase() === trimmed) return e;

      if (PredictiveStudioPipelineBuilder.normalizeName(e.Name) === normalizedTarget) return e;
      if (e.BaseView && PredictiveStudioPipelineBuilder.normalizeName(e.BaseView) === normalizedTarget) return e;
      if (e.BaseTable && PredictiveStudioPipelineBuilder.normalizeName(e.BaseTable) === normalizedTarget) return e;

      const strippedPrefix = e.Name.replace(/^[^:]+:\s*/, '').trim().toLowerCase();
      if (strippedPrefix === trimmed || PredictiveStudioPipelineBuilder.normalizeName(strippedPrefix) === normalizedTarget) return e;
    }
    return undefined;
  }
}
